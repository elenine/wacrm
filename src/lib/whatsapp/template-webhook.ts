import { eq } from 'drizzle-orm';
import type { Db } from '@/db';
import { messageTemplates, whatsappConfig } from '@/db/schema';
import { isUniqueViolation } from '@/lib/contacts/dedupe';
import {
  clearsRejectionReason,
  templateStatusFromWebhookEvent,
} from './template-status-normalize';

const TEMPLATE_WEBHOOK_FIELDS = new Set([
  'message_template_status_update',
  'message_template_quality_update',
  'message_template_components_update',
]);

export function isTemplateWebhookField(field: string): boolean {
  return TEMPLATE_WEBHOOK_FIELDS.has(field);
}

interface TemplateStatusUpdateValue {
  event?: string;
  message_template_id?: string | number;
  message_template_name?: string;
  message_template_language?: string;
  reason?: string;
}

interface TemplateQualityUpdateValue {
  message_template_id?: string | number;
  message_template_name?: string;
  message_template_language?: string;
  previous_quality_score?: string;
  new_quality_score?: string;
}

interface TemplateComponentsUpdateValue {
  message_template_id?: string | number;
  message_template_name?: string;
  message_template_language?: string;
}

export interface TemplateWebhookChange {
  field: string;
  value: unknown;
  wabaId?: string;
}

const STUB_BODY_TEXT = '';
const DEFAULT_TEMPLATE_LANGUAGE = 'en_US';

export async function handleTemplateWebhookChange(
  change: TemplateWebhookChange,
  db: Db,
): Promise<void> {
  switch (change.field) {
    case 'message_template_status_update':
      await handleStatusUpdate(
        change.value as TemplateStatusUpdateValue,
        db,
        change.wabaId,
      );
      return;
    case 'message_template_quality_update':
      await handleQualityUpdate(
        change.value as TemplateQualityUpdateValue,
        db,
        change.wabaId,
      );
      return;
    case 'message_template_components_update':
      handleComponentsUpdate(
        change.value as TemplateComponentsUpdateValue,
      );
      return;
  }
}

async function handleStatusUpdate(
  value: TemplateStatusUpdateValue,
  db: Db,
  wabaId: string | undefined,
): Promise<void> {
  const metaTemplateId =
    value.message_template_id !== undefined
      ? String(value.message_template_id)
      : null;
  if (!metaTemplateId || !value.event) {
    console.warn(
      '[template-webhook] status update missing message_template_id or event:',
      value,
    );
    return;
  }

  const status = templateStatusFromWebhookEvent(value.event);
  if (!status) {
    console.info(
      `[template-webhook] event ${value.event} for meta_template_id ${metaTemplateId} is not a status change; status left as is`,
    );
    return;
  }

  const update: Partial<typeof messageTemplates.$inferInsert> = { status };
  if (status === 'REJECTED') {
    update.rejectionReason = value.reason ?? 'Rejected by Meta';
    update.submissionError = null;
  } else if (clearsRejectionReason(status)) {
    update.rejectionReason = null;
    update.submissionError = null;
  }

  const runUpdate = () =>
    db
      .update(messageTemplates)
      .set(update)
      .where(eq(messageTemplates.metaTemplateId, metaTemplateId))
      .returning({ id: messageTemplates.id });

  let data: { id: string }[];
  try {
    data = await runUpdate();
  } catch (error) {
    console.error(
      '[template-webhook] status update failed for meta_template_id',
      metaTemplateId,
      error instanceof Error ? error.message : error,
    );
    return;
  }

  if (data.length === 0) {
    await createStubForUnknownTemplate({
      kind: 'status update',
      metaTemplateId,
      name: value.message_template_name,
      language: value.message_template_language,
      wabaId,
      fields: update,
      retryUpdate: runUpdate,
      db,
    });
    return;
  }

  if (data.length > 1) {
    console.warn(
      `[template-webhook] status update matched ${data.length} rows for meta_template_id ${metaTemplateId} — investigate.`,
    );
  }
}

async function handleQualityUpdate(
  value: TemplateQualityUpdateValue,
  db: Db,
  wabaId: string | undefined,
): Promise<void> {
  const metaTemplateId =
    value.message_template_id !== undefined
      ? String(value.message_template_id)
      : null;
  if (!metaTemplateId) {
    console.warn(
      '[template-webhook] quality update missing message_template_id:',
      value,
    );
    return;
  }

  const raw = value.new_quality_score;
  const score =
    raw && ['GREEN', 'YELLOW', 'RED'].includes(raw.toUpperCase())
      ? (raw.toUpperCase() as 'GREEN' | 'YELLOW' | 'RED')
      : null;

  const update: Partial<typeof messageTemplates.$inferInsert> = {
    qualityScore: score,
  };
  const runUpdate = () =>
    db
      .update(messageTemplates)
      .set(update)
      .where(eq(messageTemplates.metaTemplateId, metaTemplateId))
      .returning({ id: messageTemplates.id });

  let data: { id: string }[];
  try {
    data = await runUpdate();
  } catch (error) {
    console.error(
      '[template-webhook] quality update failed for meta_template_id',
      metaTemplateId,
      error instanceof Error ? error.message : error,
    );
    return;
  }

  if (data.length === 0) {
    await createStubForUnknownTemplate({
      kind: 'quality update',
      metaTemplateId,
      name: value.message_template_name,
      language: value.message_template_language,
      wabaId,
      fields: update,
      retryUpdate: runUpdate,
      db,
    });
  }
}

interface StubParams {
  kind: string;
  metaTemplateId: string;
  name: string | undefined;
  language: string | undefined;
  wabaId: string | undefined;
  fields: Partial<typeof messageTemplates.$inferInsert>;
  retryUpdate: () => Promise<{ id: string }[]>;
  db: Db;
}

async function createStubForUnknownTemplate(p: StubParams): Promise<void> {
  const { kind, metaTemplateId, name, wabaId, db } = p;
  const where = `meta_template_id ${metaTemplateId} (${name ?? 'unnamed'}), WABA ${wabaId ?? 'unknown'}`;

  if (!wabaId) {
    console.warn(
      `[template-webhook] ${kind} for unknown template ${where} — no WABA id on the webhook entry, cannot resolve the account; run "Sync from Meta".`,
    );
    return;
  }
  if (!name) {
    console.warn(
      `[template-webhook] ${kind} for unknown template ${where} — event has no message_template_name, cannot create a stub row; run "Sync from Meta".`,
    );
    return;
  }

  let rows: {
    accountId: string;
    userId: string;
    isDefault: boolean;
    createdAt: Date | null;
  }[];
  try {
    rows = await db
      .select({
        accountId: whatsappConfig.accountId,
        userId: whatsappConfig.userId,
        isDefault: whatsappConfig.isDefault,
        createdAt: whatsappConfig.createdAt,
      })
      .from(whatsappConfig)
      .where(eq(whatsappConfig.wabaId, wabaId));
  } catch (error) {
    console.error(
      `[template-webhook] ${kind} for unknown template ${where} — whatsapp_config lookup failed:`,
      error instanceof Error ? error.message : error,
    );
    return;
  }

  const distinctAccountIds = new Set(rows.map((r) => r.accountId));
  if (rows.length === 0 || distinctAccountIds.size > 1) {
    console.warn(
      `[template-webhook] ${kind} for unknown template ${where} — ${rows.length === 0 ? 'no' : rows.length} whatsapp_config rows match that WABA id; not creating a stub. Run "Sync from Meta" for the owning account.`,
    );
    return;
  }

  const sortedRows = rows.slice().sort((a, b) => {
    const aDef = a.isDefault ? 1 : 0;
    const bDef = b.isDefault ? 1 : 0;
    if (aDef !== bDef) return bDef - aDef;
    const aTime = a.createdAt?.toISOString() ?? '';
    const bTime = b.createdAt?.toISOString() ?? '';
    return aTime.localeCompare(bTime);
  });
  const config = sortedRows[0];

  try {
    await db.insert(messageTemplates).values({
      accountId: config.accountId,
      userId: config.userId,
      wabaId,
      metaTemplateId,
      name,
      language: p.language || DEFAULT_TEMPLATE_LANGUAGE,
      bodyText: STUB_BODY_TEXT,
      ...p.fields,
    });
    console.info(
      `[template-webhook] ${kind} for unknown template ${where} — created stub row for account ${config.accountId}; run "Sync from Meta" to backfill components.`,
    );
    return;
  } catch (insertError) {
    if (!isUniqueViolation(insertError)) {
      console.error(
        `[template-webhook] ${kind} for unknown template ${where} — stub insert failed:`,
        insertError instanceof Error ? insertError.message : insertError,
      );
      return;
    }
  }

  try {
    const data = await p.retryUpdate();
    if (data.length === 0) {
      console.warn(
        `[template-webhook] ${kind} for unknown template ${where} — a local row with the same name/language exists but is not linked to this meta_template_id; run "Sync from Meta" to link it.`,
      );
    }
  } catch (error) {
    console.error(
      `[template-webhook] ${kind} for unknown template ${where} — retry after unique violation failed:`,
      error instanceof Error ? error.message : error,
    );
  }
}

function handleComponentsUpdate(value: TemplateComponentsUpdateValue): void {
  console.info(
    '[template-webhook] components updated by Meta for template',
    value.message_template_id,
    value.message_template_name,
    '— run "Sync from Meta" in Settings to pull the new components.',
  );
}
