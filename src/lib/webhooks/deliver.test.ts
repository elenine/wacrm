import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Db } from '@/db';

vi.mock('@/lib/whatsapp/encryption', () => ({
  decrypt: (s: string) => s,
  encrypt: (s: string) => s,
}));

// Control the SSRF guard per-test.
vi.mock('@/lib/webhooks/ssrf', () => ({
  isDeliverableUrl: vi.fn(async () => true),
}));

const recordWebhookFailureMock = vi.fn(
  async (_db: unknown, _id: unknown, _max: unknown) => undefined
);
vi.mock('@/db/services/webhooks', () => ({
  recordWebhookFailure: (db: unknown, id: unknown, max: unknown) =>
    recordWebhookFailureMock(db, id, max),
}));

import { dispatchWebhookEvent, MAX_CONSECUTIVE_FAILURES } from './deliver';
import { isDeliverableUrl } from './ssrf';

interface Row {
  id: string;
  url: string;
  secret: string;
}
interface Calls {
  updates: { payload: Record<string, unknown> }[];
}

function makeDb(rows: Row[], calls: Calls): Db {
  return {
    select: () => ({
      from: () => ({
        where: () => Promise.resolve(rows),
      }),
    }),
    update: () => ({
      set: (payload: Record<string, unknown>) => ({
        where: () => {
          calls.updates.push({ payload });
          return Promise.resolve([]);
        },
      }),
    }),
  } as unknown as Db;
}

const emptyCalls = (): Calls => ({ updates: [] });

beforeEach(() => {
  vi.mocked(isDeliverableUrl).mockResolvedValue(true);
  recordWebhookFailureMock.mockClear();
  vi.stubGlobal('fetch', vi.fn());
});
afterEach(() => vi.unstubAllGlobals());

describe('dispatchWebhookEvent', () => {
  it('signs + POSTs (no redirect follow) and resets failureCount on success', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 } as Response);
    vi.stubGlobal('fetch', fetchMock);
    const calls = emptyCalls();

    await dispatchWebhookEvent(
      makeDb([{ id: 'a', url: 'https://a.test/hook', secret: 's1' }], calls),
      'acct-1',
      'message.received',
      { x: 1 }
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, opts] = fetchMock.mock.calls[0];
    expect(url).toBe('https://a.test/hook');
    expect(opts.redirect).toBe('manual');
    expect(opts.headers['X-Wacrm-Event']).toBe('message.received');
    expect(opts.headers['X-Wacrm-Signature']).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);
    // Payload carries a dedupe id.
    expect(JSON.parse(opts.body).id).toMatch(/[0-9a-f-]{36}/);
    expect(calls.updates[0].payload).toMatchObject({ failureCount: 0 });
    expect(recordWebhookFailureMock).not.toHaveBeenCalled();
  });

  it('records an atomic failure when the endpoint errors', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 } as Response));
    const calls = emptyCalls();
    const db = makeDb([{ id: 'b', url: 'https://b.test/hook', secret: 's2' }], calls);

    await dispatchWebhookEvent(
      db,
      'acct-1',
      'message.received',
      {}
    );

    expect(recordWebhookFailureMock).toHaveBeenCalledWith(db, 'b', MAX_CONSECUTIVE_FAILURES);
    expect(calls.updates).toHaveLength(0);
  });

  it('blocks a non-public target (SSRF guard) without fetching', async () => {
    vi.mocked(isDeliverableUrl).mockResolvedValue(false);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const calls = emptyCalls();
    const db = makeDb([{ id: 'c', url: 'https://127.0.0.1/hook', secret: 's3' }], calls);

    await dispatchWebhookEvent(
      db,
      'acct-1',
      'message.received',
      {}
    );

    expect(fetchMock).not.toHaveBeenCalled();
    expect(recordWebhookFailureMock).toHaveBeenCalledWith(db, 'c', MAX_CONSECUTIVE_FAILURES);
  });

  it('does nothing when no endpoints are subscribed', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const calls = emptyCalls();
    await dispatchWebhookEvent(makeDb([], calls), 'acct-1', 'message.received', {});
    expect(fetchMock).not.toHaveBeenCalled();
    expect(recordWebhookFailureMock).not.toHaveBeenCalled();
    expect(calls.updates).toHaveLength(0);
  });
});
