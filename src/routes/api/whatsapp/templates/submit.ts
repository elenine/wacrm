import { and, eq, isNull } from 'drizzle-orm';
import { createFileRoute } from '@tanstack/react-router';
import type { Db } from '@/db';
import { messageTemplates } from '@/db/schema';
import { serializeTemplate } from '@/db/serializers';
import {
  ForbiddenError,
  UnauthorizedError,
  requireRole,
  toErrorResponse,
} from '@/lib/auth/account';
import { getEnvValue } from '@/lib/env';
import { getT } from '@/lib/i18n/translate';
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit';
import type { WorkerEnvLike } from '@/lib/runtime-context';
import { resolveWhatsAppConfig } from '@/lib/whatsapp/config-lookup';
import { decrypt } from '@/lib/whatsapp/encryption';
import { submitMessageTemplate } from '@/lib/whatsapp/meta-api';
import { buildMetaTemplatePayload } from '@/lib/whatsapp/template-components';
import { ensureMediaHeaderHandle } from '@/lib/whatsapp/template-header-handle';
import { normalizeStatus } from '@/lib/whatsapp/template-status-normalize';
import {
  validateTemplatePayload,
  type TemplatePayload,
} from '@/lib/whatsapp/template-validators';

const t = getT('Api');

function buildTemplateValues(
  accountId: string,
  payload: TemplatePayload,
  extras: {
    wabaId?: string | null;
    status: string;
    metaTemplateId: string | null;
    submissionError: string | null;
  },
) {
  return {
    accountId,
    wabaId: extras.wabaId ?? null,
    name: payload.name,
    category: payload.category,
    language: payload.language,
    headerType: payload.header_type ?? null,
    headerContent: payload.header_content ?? null,
    headerMediaUrl: payload.header_media_url ?? null,
    headerHandle: payload.header_handle ?? null,
    bodyText: payload.body_text,
    footerText: payload.footer_text ?? null,
    buttons: payload.buttons ?? null,
    sampleValues: payload.sample_values ?? null,
    status: extras.status,
    metaTemplateId: extras.metaTemplateId,
    submissionError: extras.submissionError,
    rejectionReason: null,
    lastSubmittedAt: new Date(),
  };
}

type ExistingTemplate = {
  id: string;
  wabaId: string | null;
  status: string | null;
  metaTemplateId: string | null;
};

function isUnsubmittedDraft(existing: ExistingTemplate) {
  return (
    existing.metaTemplateId === null && (existing.status ?? 'DRAFT') === 'DRAFT'
  );
}

async function findExistingTemplate(
  db: Db,
  accountId: string,
  payload: TemplatePayload,
  wabaId: string | null,
): Promise<ExistingTemplate | null> {
  const rows = await db
    .select({
      id: messageTemplates.id,
      wabaId: messageTemplates.wabaId,
      status: messageTemplates.status,
      metaTemplateId: messageTemplates.metaTemplateId,
    })
    .from(messageTemplates)
    .where(
      and(
        eq(messageTemplates.accountId, accountId),
        eq(messageTemplates.name, payload.name),
        eq(messageTemplates.language, payload.language),
      ),
    );

  return wabaId
    ? rows.find((r) => r.wabaId === wabaId) ??
        rows.find((r) => !r.wabaId) ??
        null
    : rows.find((r) => !r.wabaId) ?? rows[0] ?? null;
}

async function saveTemplateRow(
  db: Db,
  existingDraftId: string | null,
  userId: string,
  row: ReturnType<typeof buildTemplateValues>,
) {
  if (existingDraftId) {
    const [updated] = await db
      .update(messageTemplates)
      .set(row)
      .where(
        and(
          eq(messageTemplates.id, existingDraftId),
          eq(messageTemplates.accountId, row.accountId),
          isNull(messageTemplates.metaTemplateId),
        ),
      )
      .returning();
    return updated ?? null;
  }

  const [inserted] = await db
    .insert(messageTemplates)
    .values({ ...row, userId })
    .returning();
  return inserted ?? null;
}

export const Route = createFileRoute('/api/whatsapp/templates/submit')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const ctx = await requireRole(request, 'admin');

          const limit = checkRateLimit(
            `whatsapp-admin:${ctx.userId}`,
            RATE_LIMITS.whatsappAdmin,
          );
          if (!limit.success) return rateLimitResponse(limit);

          let rawBody: TemplatePayload & {
            whatsapp_config_id?: string | null;
          };
          try {
            rawBody = (await request.json()) as TemplatePayload & {
              whatsapp_config_id?: string | null;
            };
          } catch {
            return Response.json(
              { error: t('templates.invalidJsonBody') },
              { status: 400 },
            );
          }

          const requestedConfigId =
            typeof rawBody.whatsapp_config_id === 'string' &&
            rawBody.whatsapp_config_id.trim()
              ? rawBody.whatsapp_config_id.trim()
              : null;
          const payload: TemplatePayload = rawBody;

          if (payload.category === 'Authentication') {
            return Response.json(
              { error: t('templates.authNotSupported') },
              { status: 400 },
            );
          }

          try {
            validateTemplatePayload(payload);
          } catch (e) {
            return Response.json(
              {
                error:
                  e instanceof Error
                    ? e.message
                    : t('templates.validationFailed'),
              },
              { status: 400 },
            );
          }

          const { config, error: configError } = await resolveWhatsAppConfig(
            ctx.db,
            ctx.accountId,
            {
              configId: requestedConfigId,
              strict: Boolean(requestedConfigId),
            },
          );

          if (requestedConfigId && !config) {
            return Response.json(
              { error: t('whatsappConfig.configNotFound') },
              { status: 404 },
            );
          }

          const targetWabaId = config?.waba_id ?? null;

          let existing: ExistingTemplate | null;
          try {
            existing = await findExistingTemplate(
              ctx.db,
              ctx.accountId,
              payload,
              targetWabaId,
            );
          } catch {
            return Response.json(
              { error: t('templates.submitFailed') },
              { status: 500 },
            );
          }

          if (existing && !isUnsubmittedDraft(existing)) {
            return Response.json(
              {
                error: t('templates.alreadyExists', {
                  name: payload.name,
                  language: payload.language,
                }),
              },
              { status: 409 },
            );
          }
          const existingDraftId = existing?.id ?? null;

          const dryRunFlag = getEnvValue(
            'WHATSAPP_TEMPLATES_DRY_RUN' as keyof WorkerEnvLike & string,
          );
          const dryRun = dryRunFlag === 'true' || dryRunFlag === '1';

          let metaTemplateId: string;
          let metaStatus: string;

          if (dryRun) {
            metaTemplateId = `dry-run-${crypto.randomUUID()}`;
            metaStatus = 'PENDING';
          } else {
            if (configError || !config) {
              return Response.json(
                { error: t('common.whatsappNotConfiguredConnect') },
                { status: 400 },
              );
            }
            if (!config.waba_id) {
              return Response.json(
                { error: t('common.wabaIdMissing') },
                { status: 400 },
              );
            }

            const accessToken = decrypt(config.access_token);

            try {
              await ensureMediaHeaderHandle(payload, accessToken);
            } catch (e) {
              return Response.json(
                {
                  error:
                    e instanceof Error
                      ? e.message
                      : t('templates.headerUploadFailed'),
                },
                { status: 400 },
              );
            }

            const metaPayload = buildMetaTemplatePayload(payload);
            try {
              const meta = await submitMessageTemplate({
                wabaId: config.waba_id,
                accessToken,
                payload: metaPayload,
              });
              metaTemplateId = meta.id;
              metaStatus = meta.status;
            } catch (e) {
              const message =
                e instanceof Error ? e.message : t('templates.metaSubmitFailed');
              await saveTemplateRow(
                ctx.db,
                existingDraftId,
                ctx.userId,
                buildTemplateValues(ctx.accountId, payload, {
                  wabaId: targetWabaId,
                  status: 'DRAFT',
                  metaTemplateId: null,
                  submissionError: message,
                }),
              ).catch(() => null);
              const isRateLimit = /\b429\b/.test(message);
              return Response.json(
                { error: isRateLimit ? t('templates.rateLimit') : message },
                { status: isRateLimit ? 429 : 502 },
              );
            }
          }

          try {
            const row = await saveTemplateRow(
              ctx.db,
              existingDraftId,
              ctx.userId,
              buildTemplateValues(ctx.accountId, payload, {
                wabaId: targetWabaId,
                status: normalizeStatus(metaStatus),
                metaTemplateId,
                submissionError: null,
              }),
            );

            if (!row) {
              return Response.json(
                {
                  error: t('templates.submittedSaveFailed', {
                    message: 'Insert returned no row',
                  }),
                  meta_template_id: metaTemplateId,
                },
                { status: 500 },
              );
            }

            return Response.json({
              success: true,
              template: serializeTemplate(row),
              dry_run: dryRun,
            });
          } catch (saveErr) {
            const msg =
              saveErr instanceof Error ? saveErr.message : String(saveErr);
            return Response.json(
              {
                error: t('templates.submittedSaveFailed', { message: msg }),
                meta_template_id: metaTemplateId,
              },
              { status: 500 },
            );
          }
        } catch (error) {
          if (
            error instanceof UnauthorizedError ||
            error instanceof ForbiddenError
          ) {
            return toErrorResponse(error);
          }
          console.error('Error submitting template:', error);
          return Response.json(
            {
              error:
                error instanceof Error
                  ? error.message
                  : t('templates.submitFailed'),
            },
            { status: 500 },
          );
        }
      },
    },
  },
});
