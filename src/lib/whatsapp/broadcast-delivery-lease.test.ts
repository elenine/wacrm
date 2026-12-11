import { describe, expect, it, vi } from 'vitest';
import {
  LEASE_RPC_ATTEMPTS,
  acquireWizardDeliveryLease,
  isBroadcastDeliveryInFlight,
  renewWizardDeliveryLease,
} from './broadcast-delivery-lease';

const SERVER_LEASE = '2026-08-11T12:05:00.123456+00:00';

type MockResponse =
  | { ok: boolean; status?: number; body: unknown }
  | Error;

function makeFetcher(...responses: MockResponse[]) {
  const fetcher = vi.fn(async () => {
    const next = responses.shift();
    if (!next) throw new Error('unexpected fetch call');
    if (next instanceof Error) throw next;
    return new Response(JSON.stringify(next.body), {
      status: next.status ?? (next.ok ? 200 : 500),
      headers: { 'Content-Type': 'application/json' },
    });
  });
  return fetcher as unknown as typeof fetch & ReturnType<typeof vi.fn>;
}

const noSleep = vi.fn<(ms: number) => Promise<void>>(async () => undefined);

describe('acquireWizardDeliveryLease', () => {
  it('takes the lease timestamp the server computed', async () => {
    const fetcher = makeFetcher({
      ok: true,
      body: { status: 'held', lease: SERVER_LEASE },
    });
    expect(
      await acquireWizardDeliveryLease('bc-1', noSleep, fetcher),
    ).toEqual({
      status: 'held',
      lease: SERVER_LEASE,
    });
    expect(fetcher).toHaveBeenCalledWith(
      '/api/broadcasts/bc-1/lease',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ action: 'acquire' }),
      }),
    );
  });

  it('reports the lease as lost when a resume already holds the broadcast', async () => {
    const fetcher = makeFetcher({ ok: true, body: { status: 'lost' } });
    expect(
      await acquireWizardDeliveryLease('bc-1', noSleep, fetcher),
    ).toEqual({ status: 'lost' });
  });
});

describe('renewWizardDeliveryLease', () => {
  it('renews against the lease the wizard holds', async () => {
    const fetcher = makeFetcher({
      ok: true,
      body: { status: 'held', lease: SERVER_LEASE },
    });
    expect(
      await renewWizardDeliveryLease('bc-1', 'held-lease', noSleep, fetcher),
    ).toEqual({
      status: 'held',
      lease: SERVER_LEASE,
    });
    expect(fetcher).toHaveBeenCalledWith(
      '/api/broadcasts/bc-1/lease',
      expect.objectContaining({
        body: JSON.stringify({ action: 'renew', heldLease: 'held-lease' }),
      }),
    );
  });

  it('reports the lease as lost once a resume has taken it over', async () => {
    const fetcher = makeFetcher({ ok: true, body: { status: 'lost' } });
    expect(
      await renewWizardDeliveryLease('bc-1', 'held-lease', noSleep, fetcher),
    ).toEqual({ status: 'lost' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('retries a transient failure with backoff instead of giving the lease up', async () => {
    const sleep = vi.fn<(ms: number) => Promise<void>>(async () => undefined);
    const fetcher = makeFetcher(new Error('Failed to fetch'), {
      ok: true,
      body: { status: 'held', lease: SERVER_LEASE },
    });
    expect(
      await renewWizardDeliveryLease('bc-1', 'held-lease', sleep, fetcher),
    ).toEqual({
      status: 'held',
      lease: SERVER_LEASE,
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it('reports an error, not a lost lease, when every attempt fails', async () => {
    const sleep = vi.fn<(ms: number) => Promise<void>>(async () => undefined);
    const failures = Array.from({ length: LEASE_RPC_ATTEMPTS }, () => ({
      ok: false,
      status: 504,
      body: { error: 'upstream timeout' },
    }));
    const fetcher = makeFetcher(...failures);
    expect(
      await renewWizardDeliveryLease('bc-1', 'held-lease', sleep, fetcher),
    ).toEqual({
      status: 'error',
      message: 'upstream timeout',
    });
    expect(fetcher).toHaveBeenCalledTimes(LEASE_RPC_ATTEMPTS);
    expect(sleep.mock.calls.map((call) => call[0])).toEqual([1000, 2000]);
  });
});

describe('isBroadcastDeliveryInFlight', () => {
  it('trusts the server status endpoint', async () => {
    const fetcher = makeFetcher({ ok: true, body: { inFlight: true } });
    expect(await isBroadcastDeliveryInFlight('bc-1', fetcher)).toBe(true);
    expect(fetcher).toHaveBeenCalledWith(
      '/api/broadcasts/bc-1/lease',
      expect.objectContaining({
        body: JSON.stringify({ action: 'status' }),
      }),
    );
  });

  it('falls back to showing Resume when the check fails', async () => {
    const fetcher = makeFetcher({
      ok: false,
      status: 500,
      body: { error: 'boom' },
    });
    expect(await isBroadcastDeliveryInFlight('bc-1', fetcher)).toBe(false);
  });
});
