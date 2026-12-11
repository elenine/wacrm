export const DELIVERY_LOCK_STALE_MS = 30 * 60 * 1000;

export const LEASE_RPC_ATTEMPTS = 3;
export const LEASE_RPC_BACKOFF_MS = 1000;

export type DeliveryLeaseResult =
  | { status: 'held'; lease: string }
  | { status: 'lost' }
  | { status: 'error'; message: string };

type Sleep = (ms: number) => Promise<unknown>;

const defaultSleep: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function callLeaseEndpoint(
  broadcastId: string,
  body: { action: 'acquire' } | { action: 'renew'; heldLease: string },
  sleep: Sleep,
  fetcher: typeof fetch = fetch,
): Promise<DeliveryLeaseResult> {
  let lastError = '';
  for (let attempt = 1; attempt <= LEASE_RPC_ATTEMPTS; attempt++) {
    try {
      const res = await fetcher(
        `/api/broadcasts/${encodeURIComponent(broadcastId)}/lease`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify(body),
        },
      );
      const data = (await res.json().catch(() => ({}))) as {
        status?: string;
        lease?: string;
        error?: string;
      };
      if (res.ok) {
        if (data.status === 'held' && typeof data.lease === 'string' && data.lease) {
          return { status: 'held', lease: data.lease };
        }
        return { status: 'lost' };
      }
      lastError = data.error || `HTTP ${res.status}`;
      if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) {
        return { status: 'error', message: lastError };
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
    if (attempt < LEASE_RPC_ATTEMPTS) {
      await sleep(LEASE_RPC_BACKOFF_MS * 2 ** (attempt - 1));
    }
  }
  return { status: 'error', message: lastError };
}

export function acquireWizardDeliveryLease(
  broadcastId: string,
  sleep: Sleep = defaultSleep,
  fetcher: typeof fetch = fetch,
): Promise<DeliveryLeaseResult> {
  return callLeaseEndpoint(broadcastId, { action: 'acquire' }, sleep, fetcher);
}

export function renewWizardDeliveryLease(
  broadcastId: string,
  heldLease: string,
  sleep: Sleep = defaultSleep,
  fetcher: typeof fetch = fetch,
): Promise<DeliveryLeaseResult> {
  return callLeaseEndpoint(
    broadcastId,
    { action: 'renew', heldLease },
    sleep,
    fetcher,
  );
}

export async function isBroadcastDeliveryInFlight(
  broadcastId: string,
  fetcher: typeof fetch = fetch,
): Promise<boolean> {
  try {
    const res = await fetcher(
      `/api/broadcasts/${encodeURIComponent(broadcastId)}/lease`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ action: 'status' }),
      },
    );
    if (!res.ok) return false;
    const data = (await res.json().catch(() => ({}))) as { inFlight?: boolean };
    return data.inFlight === true;
  } catch {
    return false;
  }
}
