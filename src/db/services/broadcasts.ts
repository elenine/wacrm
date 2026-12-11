import { and, eq, sql } from "drizzle-orm";
import type { Db } from "@/db";
import { broadcastRecipients, broadcasts } from "@/db/schema";

export async function createBroadcastWithRecipients(
  db: Db,
  args: {
    accountId: string;
    userId: string;
    whatsappConfigId?: string | null;
    name: string;
    templateName: string;
    templateLanguage: string;
    recipients: { contactId: string; params: string[] }[];
  },
): Promise<{
  broadcastId: string;
  recipients: { recipientId: string; contactId: string }[];
}> {
  return db.transaction(async (tx) => {
    const [broadcast] = await tx
      .insert(broadcasts)
      .values({
        accountId: args.accountId,
        userId: args.userId,
        whatsappConfigId: args.whatsappConfigId ?? null,
        name: args.name,
        templateName: args.templateName,
        templateLanguage: args.templateLanguage,
        status: "sending",
        totalRecipients: args.recipients.length,
      })
      .returning({ id: broadcasts.id });

    const insertedRecipients = await tx
      .insert(broadcastRecipients)
      .values(
        args.recipients.map((r) => ({
          broadcastId: broadcast.id,
          contactId: r.contactId,
          status: "pending",
          templateParams: r.params,
        })),
      )
      .returning({
        recipientId: broadcastRecipients.id,
        contactId: broadcastRecipients.contactId,
      });

    return {
      broadcastId: broadcast.id,
      recipients: insertedRecipients.map((r) => ({
        recipientId: r.recipientId,
        contactId: r.contactId!,
      })),
    };
  });
}

export async function acquireBroadcastDeliveryLease(
  db: Db,
  accountId: string,
  broadcastId: string,
): Promise<string | null> {
  const rows = await db
    .update(broadcasts)
    .set({
      deliveryLeaseUntil: sql`NOW() + INTERVAL '5 minutes'`,
    })
    .where(
      and(
        eq(broadcasts.id, broadcastId),
        eq(broadcasts.accountId, accountId),
        sql`(${broadcasts.deliveryLeaseUntil} IS NULL OR ${broadcasts.deliveryLeaseUntil} < NOW())`,
        sql`(${broadcasts.deliveryLockedAt} IS NULL OR ${broadcasts.deliveryLockedAt} < NOW() - INTERVAL '30 minutes')`,
      ),
    )
    .returning({
      deliveryLeaseUntil: broadcasts.deliveryLeaseUntil,
    });

  return rows[0]?.deliveryLeaseUntil?.toISOString() ?? null;
}

export async function renewBroadcastDeliveryLease(
  db: Db,
  accountId: string,
  broadcastId: string,
  heldLeaseIso: string,
): Promise<string | null> {
  const rows = await db
    .update(broadcasts)
    .set({
      deliveryLeaseUntil: sql`NOW() + INTERVAL '5 minutes'`,
    })
    .where(
      and(
        eq(broadcasts.id, broadcastId),
        eq(broadcasts.accountId, accountId),
        eq(broadcasts.deliveryLeaseUntil, new Date(heldLeaseIso)),
      ),
    )
    .returning({
      deliveryLeaseUntil: broadcasts.deliveryLeaseUntil,
    });

  return rows[0]?.deliveryLeaseUntil?.toISOString() ?? null;
}

export async function broadcastDeliveryInFlight(
  db: Db,
  accountId: string,
  broadcastId: string,
): Promise<boolean> {
  const [row] = await db
    .select({
      inFlight: sql<boolean>`COALESCE(${broadcasts.deliveryLockedAt} > NOW() - INTERVAL '30 minutes' OR ${broadcasts.deliveryLeaseUntil} > NOW(), FALSE)`,
    })
    .from(broadcasts)
    .where(
      and(
        eq(broadcasts.id, broadcastId),
        eq(broadcasts.accountId, accountId),
      ),
    )
    .limit(1);

  return Boolean(row?.inFlight);
}
