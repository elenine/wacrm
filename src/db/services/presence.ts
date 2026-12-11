import { sql } from "drizzle-orm";
import type { Db } from "@/db";
import { memberPresence } from "@/db/schema";
import { publishRealtimeEvent } from "@/lib/realtime/publish";

export async function touchPresence(
  db: Db,
  args: {
    userId: string;
    accountId: string;
    status: "online" | "away";
  },
): Promise<{ user_id: string; account_id: string; status: "online" | "away"; last_seen_at: string }> {
  const [row] = await db
    .insert(memberPresence)
    .values({
      userId: args.userId,
      accountId: args.accountId,
      status: args.status,
      lastSeenAt: sql`NOW()`,
    })
    .onConflictDoUpdate({
      target: memberPresence.userId,
      set: {
        accountId: args.accountId,
        status: args.status,
        lastSeenAt: sql`NOW()`,
      },
    })
    .returning();

  const serialized = {
    user_id: row.userId,
    account_id: row.accountId,
    status: row.status as "online" | "away",
    last_seen_at: row.lastSeenAt.toISOString(),
  };

  publishRealtimeEvent(args.accountId, {
    table: "member_presence",
    eventType: "UPDATE",
    new: serialized,
    old: { user_id: row.userId },
  });

  return serialized;
}
