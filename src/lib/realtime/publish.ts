import { and, eq } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { conversations, messages, whatsappConfig } from "@/db/schema";
import { getRealtimeHubNamespace } from "@/lib/env";
import { runInBackground } from "@/lib/runtime-context";
import type { RealtimeBroadcastEvent, RealtimeTable } from "./types";

interface RealtimeHubStub {
  publish(event: RealtimeBroadcastEvent): Promise<number>;
}

const NUMBER_SCOPED_TABLES = new Set<RealtimeTable>([
  "conversations",
  "messages",
  "message_reactions",
  "flow_runs",
]);

function str(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

async function lookupDefaultConfigId(
  db: Db,
  accountId: string,
): Promise<string | null> {
  const [row] = await db
    .select({ id: whatsappConfig.id })
    .from(whatsappConfig)
    .where(
      and(
        eq(whatsappConfig.accountId, accountId),
        eq(whatsappConfig.isDefault, true),
      ),
    )
    .limit(1);
  return row?.id ?? null;
}

async function lookupConversationConfigId(
  db: Db,
  accountId: string,
  conversationId: string,
): Promise<string | null> {
  const [row] = await db
    .select({ whatsappConfigId: conversations.whatsappConfigId })
    .from(conversations)
    .where(
      and(
        eq(conversations.id, conversationId),
        eq(conversations.accountId, accountId),
      ),
    )
    .limit(1);
  if (!row) return null;
  return row.whatsappConfigId ?? (await lookupDefaultConfigId(db, accountId));
}

/**
 * Resolve the number an event belongs to:
 *  - `undefined`: table is not number-scoped (broadcast to account)
 *  - `string`:    config uuid (delivered to sockets with access)
 *  - `null`:      scoped table whose number could not be resolved (admins only)
 */
export async function resolveRealtimeConfigId(
  db: Db,
  accountId: string,
  event: RealtimeBroadcastEvent,
): Promise<string | null | undefined> {
  if (!NUMBER_SCOPED_TABLES.has(event.table)) return undefined;
  if (event.whatsappConfigId !== undefined) return event.whatsappConfigId;

  const inlineId =
    str(event.new.whatsapp_config_id) ?? str(event.old.whatsapp_config_id);
  if (inlineId) return inlineId;

  try {
    if (event.table === "conversations") {
      if (event.new.whatsapp_config_id === null) {
        return await lookupDefaultConfigId(db, accountId);
      }
      const convId = str(event.new.id) ?? str(event.old.id);
      if (!convId) return null;
      return await lookupConversationConfigId(db, accountId, convId);
    }

    const convId =
      str(event.new.conversation_id) ?? str(event.old.conversation_id);
    if (convId) {
      return await lookupConversationConfigId(db, accountId, convId);
    }

    if (event.table === "message_reactions") {
      const msgId = str(event.new.message_id) ?? str(event.old.message_id);
      if (!msgId) return null;
      const [row] = await db
        .select({ whatsappConfigId: conversations.whatsappConfigId })
        .from(messages)
        .innerJoin(conversations, eq(conversations.id, messages.conversationId))
        .where(
          and(eq(messages.id, msgId), eq(conversations.accountId, accountId)),
        )
        .limit(1);
      if (!row) return null;
      return (
        row.whatsappConfigId ?? (await lookupDefaultConfigId(db, accountId))
      );
    }

    return null;
  } catch (err) {
    console.warn("[realtime] resolveRealtimeConfigId failed:", err);
    return null;
  }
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
    const resolved = await resolveRealtimeConfigId(getDb(), accountId, event);
    const payload =
      resolved === undefined ? event : { ...event, whatsappConfigId: resolved };
    const stub = ns.getByName(accountId) as unknown as RealtimeHubStub;
    await stub.publish(payload);
  });
}
