import { getRealtimeHubNamespace } from "@/lib/env";
import { runInBackground } from "@/lib/runtime-context";
import type { RealtimeBroadcastEvent } from "./types";

interface RealtimeHubStub {
  publish(event: RealtimeBroadcastEvent): Promise<number>;
}

/**
 * Broadcast a realtime event to all connected tabs for `accountId` (or a
 * specific `event.targetUserId`) via the AccountRealtimeHub Durable Object.
 *
 * Scheduled via `runInBackground` so mutations never fail or block on WS
 * delivery; no-ops cleanly in CLI scripts and unit tests where `REALTIME_HUB`
 * is absent.
 */
export function publishRealtimeEvent<
  T extends Record<string, unknown> = Record<string, unknown>,
>(accountId: string, event: RealtimeBroadcastEvent<T>): void {
  const ns = getRealtimeHubNamespace();
  if (!ns || !accountId) return;

  runInBackground(async () => {
    const stub = ns.getByName(accountId) as unknown as RealtimeHubStub;
    await stub.publish(event);
  });
}
