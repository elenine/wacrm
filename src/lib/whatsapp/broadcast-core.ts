import { and, count, eq } from 'drizzle-orm';
import type { Db } from '@/db';
import { broadcastRecipients, broadcasts } from '@/db/schema';
import { createBroadcastWithRecipients } from '@/db/services/broadcasts';
import { sendTemplateMessage } from '@/lib/whatsapp/meta-api';
import { decrypt } from '@/lib/whatsapp/encryption';
import { resolveWhatsAppConfig } from '@/lib/whatsapp/config-lookup';
import {
  parseInternationalPhone,
  phoneVariants,
  isRecipientNotAllowedError,
} from '@/lib/whatsapp/phone-utils';
import { resolveTemplateRow } from '@/lib/whatsapp/template-body';
import { findOrCreateContactByPhone } from '@/lib/whatsapp/resolve-conversation';
import type { MessageTemplate } from '@/types';

/** Thrown by createBroadcast on a caller-visible failure; route maps it. */
export class BroadcastError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status: number) {
    super(message);
    this.name = 'BroadcastError';
    this.code = code;
    this.status = status;
  }
}

export interface BroadcastRecipientInput {
  /** E.164 phone. */
  to: string;
  /** Positional body params for the template ({{1}}, {{2}}…). */
  params?: string[];
}

export interface CreateBroadcastParams {
  name?: string | null;
  templateName: string;
  templateLanguage?: string | null;
  whatsappConfigId?: string | null;
  recipients: BroadcastRecipientInput[];
}

interface PlannedRecipient {
  recipientRowId: string;
  phone: string;
  params: string[];
}

export interface BroadcastPlan {
  broadcastId: string;
  templateName: string;
  templateLanguage: string;
  phoneNumberId: string;
  accessToken: string;
  templateRow: MessageTemplate | null;
  planned: PlannedRecipient[];
  /** Phones rejected up front (invalid E.164) — counted as failed. */
  rejected: number;
}

export interface CreatedBroadcastPlan extends BroadcastPlan {
  duplicates: number;
}

const MAX_RECIPIENTS = 1000;

export async function createBroadcast(
  db: Db,
  accountId: string,
  auditUserId: string,
  params: CreateBroadcastParams,
): Promise<CreatedBroadcastPlan> {
  const { name, templateName, recipients } = params;

  if (!templateName) {
    throw new BroadcastError('bad_request', "'template_name' is required", 400);
  }
  if (!Array.isArray(recipients) || recipients.length === 0) {
    throw new BroadcastError(
      'bad_request',
      "'recipients' must be a non-empty array of { to, params? }",
      400,
    );
  }
  if (recipients.length > MAX_RECIPIENTS) {
    throw new BroadcastError(
      'bad_request',
      `A broadcast is capped at ${MAX_RECIPIENTS} recipients per request; split larger sends`,
      400,
    );
  }

  const { config, error: configError } = await resolveWhatsAppConfig(db, accountId, {
    configId: params.whatsappConfigId,
    strict: Boolean(params.whatsappConfigId),
  });
  if (configError || !config) {
    throw new BroadcastError(
      'whatsapp_not_configured',
      'WhatsApp not configured. Please set up your WhatsApp integration first.',
      400,
    );
  }
  const accessToken = decrypt(config.access_token);

  const resolvedTemplate = await resolveTemplateRow(
    db,
    accountId,
    templateName,
    params.templateLanguage,
    config.waba_id ?? null,
  );
  if (resolvedTemplate.malformed) {
    throw new BroadcastError(
      'template_malformed',
      'Template row is malformed locally — run "Sync from Meta" in Settings to repair it before broadcasting.',
      500,
    );
  }
  const templateRow = resolvedTemplate.row;

  const resolved: { contactId: string; phone: string; params: string[] }[] = [];
  let rejected = 0;
  for (const r of recipients) {
    const to = typeof r.to === 'string' ? r.to : '';
    const sanitized = parseInternationalPhone(to);
    if (!sanitized) {
      rejected++;
      continue;
    }
    const { id } = await findOrCreateContactByPhone(db, accountId, auditUserId, {
      phone: to,
    });
    resolved.push({
      contactId: id,
      phone: sanitized,
      params: Array.isArray(r.params)
        ? r.params.filter((p): p is string => typeof p === 'string')
        : [],
    });
  }

  const seenContact = new Set<string>();
  const deduped = resolved.filter((r) => {
    if (seenContact.has(r.contactId)) return false;
    seenContact.add(r.contactId);
    return true;
  });

  if (deduped.length === 0) {
    throw new BroadcastError(
      'bad_request',
      'No recipients had a valid international phone number (leading + and country code, e.g. +14155550123)',
      400,
    );
  }

  let created: {
    broadcastId: string;
    recipients: { recipientId: string; contactId: string }[];
  };
  try {
    created = await createBroadcastWithRecipients(db, {
      accountId,
      userId: auditUserId,
      whatsappConfigId: config.id ?? null,
      name: name || `API broadcast (${templateName})`,
      templateName,
      templateLanguage: resolvedTemplate.language,
      recipients: deduped.map((r) => ({
        contactId: r.contactId,
        params: r.params,
      })),
    });
  } catch (createErr) {
    console.error('[broadcast-core] create broadcast error:', createErr);
    throw new BroadcastError('internal', 'Failed to create broadcast', 500);
  }

  const byContact = new Map(deduped.map((r) => [r.contactId, r]));
  const planned: PlannedRecipient[] = created.recipients.map((row) => {
    const r = byContact.get(row.contactId)!;
    return { recipientRowId: row.recipientId, phone: r.phone, params: r.params };
  });

  return {
    broadcastId: created.broadcastId,
    templateName,
    templateLanguage: resolvedTemplate.language,
    phoneNumberId: config.phone_number_id,
    accessToken,
    templateRow,
    planned,
    rejected,
    duplicates: resolved.length - deduped.length,
  };
}

export async function deliverBroadcast(
  db: Db,
  plan: BroadcastPlan,
): Promise<void> {
  for (const recipient of plan.planned) {
    const variants = phoneVariants(recipient.phone);
    let sentMessageId: string | null = null;
    let lastError: string | null = null;

    for (const variant of variants) {
      try {
        const result = await sendTemplateMessage({
          phoneNumberId: plan.phoneNumberId,
          accessToken: plan.accessToken,
          to: variant,
          templateName: plan.templateName,
          language: plan.templateLanguage,
          template: plan.templateRow ?? undefined,
          params: recipient.params,
        });
        sentMessageId = result.messageId;
        lastError = null;
        break;
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error';
        lastError = message;
        if (!isRecipientNotAllowedError(message)) break;
      }
    }

    if (sentMessageId) {
      await db
        .update(broadcastRecipients)
        .set({
          status: 'sent',
          sentAt: new Date(),
          whatsappMessageId: sentMessageId,
          errorMessage: null,
        })
        .where(eq(broadcastRecipients.id, recipient.recipientRowId));
    } else {
      await db
        .update(broadcastRecipients)
        .set({
          status: 'failed',
          errorMessage: lastError || 'Unknown error',
        })
        .where(eq(broadcastRecipients.id, recipient.recipientRowId));
    }
  }

  await finalizeBroadcastStatus(db, plan.broadcastId);
}

export async function finalizeBroadcastStatus(
  db: Db,
  broadcastId: string,
): Promise<void> {
  const countWhere = async (status?: string): Promise<number> => {
    const whereExpr = status
      ? and(
          eq(broadcastRecipients.broadcastId, broadcastId),
          eq(broadcastRecipients.status, status),
        )
      : eq(broadcastRecipients.broadcastId, broadcastId);
    const [row] = await db
      .select({ value: count() })
      .from(broadcastRecipients)
      .where(whereExpr);
    return Number(row?.value ?? 0);
  };

  if ((await countWhere('pending')) > 0) return;

  const failed = await countWhere('failed');
  const total = await countWhere();

  await db
    .update(broadcasts)
    .set({
      status: failed > 0 && failed === total ? 'failed' : 'sent',
      updatedAt: new Date(),
    })
    .where(eq(broadcasts.id, broadcastId));
}
