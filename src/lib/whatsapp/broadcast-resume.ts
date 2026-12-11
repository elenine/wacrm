import { and, asc, count, eq, inArray, isNull, lt, or } from 'drizzle-orm';
import type { Db } from '@/db';
import { broadcastRecipients, broadcasts, contacts } from '@/db/schema';
import { BroadcastError, type BroadcastPlan } from '@/lib/whatsapp/broadcast-core';
import { DELIVERY_LOCK_STALE_MS } from '@/lib/whatsapp/broadcast-delivery-lease';
function chunk<T>(items: readonly T[], size = 200): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}
import { decrypt } from '@/lib/whatsapp/encryption';
import { resolveWhatsAppConfig } from '@/lib/whatsapp/config-lookup';
import { resolveTemplateRow } from '@/lib/whatsapp/template-body';
import { sanitizePhoneForMeta, isValidE164 } from '@/lib/whatsapp/phone-utils';

export type ResumeScope = 'pending' | 'failed' | 'all';

export const RESUME_SCOPES: readonly ResumeScope[] = [
  'pending',
  'failed',
  'all',
];

export const RESUME_MAX_PER_REQUEST = 1000;
export const RESUME_MAX_SCAN_PAGES = 25;

function scopeStatuses(scope: ResumeScope): string[] {
  if (scope === 'pending') return ['pending'];
  if (scope === 'failed') return ['failed'];
  return ['pending', 'failed'];
}

export async function claimBroadcastDelivery(
  db: Db,
  accountId: string,
  broadcastId: string,
  now: Date = new Date(),
): Promise<boolean> {
  const staleCutoff = new Date(now.getTime() - DELIVERY_LOCK_STALE_MS);

  try {
    const claimed = await db
      .update(broadcasts)
      .set({ deliveryLockedAt: now, deliveryLeaseUntil: null })
      .where(
        and(
          eq(broadcasts.id, broadcastId),
          eq(broadcasts.accountId, accountId),
          or(
            isNull(broadcasts.deliveryLockedAt),
            lt(broadcasts.deliveryLockedAt, staleCutoff),
          ),
          or(
            isNull(broadcasts.deliveryLeaseUntil),
            lt(broadcasts.deliveryLeaseUntil, now),
          ),
        ),
      )
      .returning({ id: broadcasts.id });

    return claimed.length > 0;
  } catch (error) {
    console.error(
      '[broadcast-resume] claim failed:',
      error instanceof Error ? error.message : error,
    );
    return false;
  }
}

export async function releaseBroadcastDelivery(
  db: Db,
  broadcastId: string,
): Promise<void> {
  try {
    await db
      .update(broadcasts)
      .set({ deliveryLockedAt: null })
      .where(eq(broadcasts.id, broadcastId));
  } catch (error) {
    console.error(
      '[broadcast-resume] release failed:',
      error instanceof Error ? error.message : error,
    );
  }
}

export interface ResumePlan {
  plan: BroadcastPlan;
  remaining: number;
  unsendable: number;
}

interface RecipientRow {
  id: string;
  templateParams: unknown;
  contactPhone: string | null;
}

export async function planBroadcastResume(
  db: Db,
  accountId: string,
  broadcastId: string,
  scope: ResumeScope,
): Promise<ResumePlan> {
  const [broadcast] = await db
    .select({
      id: broadcasts.id,
      templateName: broadcasts.templateName,
      templateLanguage: broadcasts.templateLanguage,
      whatsappConfigId: broadcasts.whatsappConfigId,
    })
    .from(broadcasts)
    .where(
      and(eq(broadcasts.id, broadcastId), eq(broadcasts.accountId, accountId)),
    )
    .limit(1);

  if (!broadcast) {
    throw new BroadcastError('not_found', 'Broadcast not found', 404);
  }

  const statuses = scopeStatuses(scope);
  const sendable: RecipientRow[] = [];
  const unsendable: string[] = [];
  let inScopeCount: number | null = null;
  let scanned = 0;

  try {
    const [countRow] = await db
      .select({ value: count() })
      .from(broadcastRecipients)
      .where(
        and(
          eq(broadcastRecipients.broadcastId, broadcastId),
          inArray(broadcastRecipients.status, statuses),
        ),
      );
    inScopeCount = Number(countRow?.value ?? 0);

    for (
      let page = 0;
      page < RESUME_MAX_SCAN_PAGES && sendable.length < RESUME_MAX_PER_REQUEST;
      page++
    ) {
      const rows = await db
        .select({
          id: broadcastRecipients.id,
          templateParams: broadcastRecipients.templateParams,
          contactPhone: contacts.phone,
        })
        .from(broadcastRecipients)
        .leftJoin(contacts, eq(broadcastRecipients.contactId, contacts.id))
        .where(
          and(
            eq(broadcastRecipients.broadcastId, broadcastId),
            inArray(broadcastRecipients.status, statuses),
          ),
        )
        .orderBy(asc(broadcastRecipients.createdAt), asc(broadcastRecipients.id))
        .limit(RESUME_MAX_PER_REQUEST)
        .offset(page * RESUME_MAX_PER_REQUEST);

      scanned += rows.length;

      for (const row of rows) {
        const sanitized = sanitizePhoneForMeta(row.contactPhone ?? '');
        if (isValidE164(sanitized)) sendable.push(row);
        else unsendable.push(row.id);
      }

      if (rows.length < RESUME_MAX_PER_REQUEST) break;
    }
  } catch (error) {
    console.error(
      '[broadcast-resume] recipient load failed:',
      error instanceof Error ? error.message : error,
    );
    throw new BroadcastError('internal', 'Failed to load recipients', 500);
  }

  for (const ids of chunk(unsendable)) {
    await db
      .update(broadcastRecipients)
      .set({
        status: 'failed',
        errorMessage: 'No valid phone number on contact',
      })
      .where(inArray(broadcastRecipients.id, ids));
  }

  const slice = sendable.slice(0, RESUME_MAX_PER_REQUEST);
  const unloaded = Math.max(0, (inScopeCount ?? scanned) - scanned);
  const remaining = sendable.length - slice.length + unloaded;

  if (slice.length === 0 && remaining === 0) {
    throw new BroadcastError(
      'nothing_to_resume',
      scope === 'failed'
        ? 'This broadcast has no failed recipients to retry'
        : 'This broadcast has no recipients left to send',
      400,
    );
  }

  const { config, error: configError } = await resolveWhatsAppConfig(db, accountId, {
    configId: broadcast.whatsappConfigId,
  });
  if (configError || !config) {
    throw new BroadcastError(
      'whatsapp_not_configured',
      'WhatsApp not configured. Please set up your WhatsApp integration first.',
      400,
    );
  }

  const resolvedTemplate = await resolveTemplateRow(
    db,
    accountId,
    broadcast.templateName,
    broadcast.templateLanguage,
    config.waba_id ?? null,
  );
  if (resolvedTemplate.malformed) {
    throw new BroadcastError(
      'template_malformed',
      'Template row is malformed locally — run "Sync from Meta" in Settings to repair it before resuming.',
      500,
    );
  }

  const plan: BroadcastPlan = {
    broadcastId,
    templateName: broadcast.templateName,
    templateLanguage: resolvedTemplate.language,
    phoneNumberId: config.phone_number_id,
    accessToken: decrypt(config.access_token),
    templateRow: resolvedTemplate.row,
    planned: slice.map((row) => ({
      recipientRowId: row.id,
      phone: sanitizePhoneForMeta(row.contactPhone ?? ''),
      params: Array.isArray(row.templateParams)
        ? row.templateParams.filter((p): p is string => typeof p === 'string')
        : [],
    })),
    rejected: 0,
  };

  return { plan, remaining, unsendable: unsendable.length };
}

export async function markBroadcastSending(
  db: Db,
  broadcastId: string,
): Promise<void> {
  await db
    .update(broadcasts)
    .set({ status: 'sending', updatedAt: new Date() })
    .where(eq(broadcasts.id, broadcastId));
}
