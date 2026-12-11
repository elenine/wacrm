import { and, asc, eq, isNull, ne, sql } from "drizzle-orm";
import type { Db } from "@/db";
import { conversations, whatsappConfig } from "@/db/schema";
import { DbServiceError } from "./errors";

export async function setDefaultWhatsappConfig(
  db: Db,
  accountId: string,
  configId: string,
): Promise<void> {
  await db.transaction(async (tx) => {
    const configs = await tx
      .select({ id: whatsappConfig.id })
      .from(whatsappConfig)
      .where(eq(whatsappConfig.accountId, accountId))
      .orderBy(asc(whatsappConfig.id))
      .for("update");

    if (!configs.some((c) => c.id === configId)) {
      throw new DbServiceError(
        404,
        "not_found",
        "WhatsApp configuration not found",
      );
    }

    await tx
      .update(whatsappConfig)
      .set({ isDefault: false, updatedAt: sql`NOW()` })
      .where(
        and(
          eq(whatsappConfig.accountId, accountId),
          eq(whatsappConfig.isDefault, true),
          ne(whatsappConfig.id, configId),
        ),
      );

    await tx
      .update(whatsappConfig)
      .set({ isDefault: true, updatedAt: sql`NOW()` })
      .where(
        and(
          eq(whatsappConfig.id, configId),
          eq(whatsappConfig.accountId, accountId),
        ),
      );
  });
}

export async function bumpConversationOnInbound(
  db: Db,
  conversationId: string,
  lastMessageText: string,
): Promise<void> {
  await db
    .update(conversations)
    .set({
      unreadCount: sql`COALESCE(${conversations.unreadCount}, 0) + 1`,
      lastMessageText,
      lastMessageAt: sql`NOW()`,
      updatedAt: sql`NOW()`,
    })
    .where(eq(conversations.id, conversationId));
}

export async function claimFirstInboundMessage(
  db: Db,
  conversation: { id: string; first_inbound_at?: string | null },
  receivedAt: Date | string,
): Promise<boolean> {
  if (conversation.first_inbound_at) return false;
  const ts =
    typeof receivedAt === "string" ? new Date(receivedAt) : receivedAt;

  const updated = await db
    .update(conversations)
    .set({ firstInboundAt: ts })
    .where(
      and(
        eq(conversations.id, conversation.id),
        isNull(conversations.firstInboundAt),
      ),
    )
    .returning({ id: conversations.id });

  return updated.length > 0;
}
