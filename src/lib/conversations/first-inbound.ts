import type { Db } from '@/db';
import { claimFirstInboundMessage as claimFirstInboundMessageDb } from '@/db/services/whatsapp';

export async function claimFirstInboundMessage(
  db: Db,
  conversation: { id: string; first_inbound_at?: string | null },
  receivedAt: Date | string,
): Promise<boolean> {
  try {
    return await claimFirstInboundMessageDb(db, conversation, receivedAt);
  } catch (error) {
    console.error('Error claiming first inbound message:', error);
    return false;
  }
}
