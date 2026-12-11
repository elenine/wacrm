import { and, eq } from 'drizzle-orm';
import { createFileRoute } from '@tanstack/react-router';
import { messageTemplates } from '@/db/schema';
import { serializeTemplate } from '@/db/serializers';
import { isUuid } from '@/lib/api/v1/pagination';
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
import {
  deleteMessageTemplate,
  editMessageTemplate,
} from '@/lib/whatsapp/meta-api';
import { canEditTemplateCategory } from '@/lib/whatsapp/template-category-edit';
import { buildMetaTemplatePayload } from '@/lib/whatsapp/template-components';
import { ensureMediaHeaderHandle } from '@/lib/whatsapp/template-header-handle';
import {
  validateTemplatePayload,
  type TemplatePayload,
} from '@/lib/whatsapp/template-validators';

const t = getT('Api');

const EDITABLE_STATUSES = new Set(['APPROVED', 'REJECTED', 'PAUSED']);

function isDryRun(): boolean {
  const flag = getEnvValue(
    'WHATSAPP_TEMPLATES_DRY_RUN' as keyof WorkerEnvLike & string,
  );
  return flag === 'true' || flag === '1';
}

export const Route = createFileRoute('/api/whatsapp/templates/$id')({
  server: {
    handlers: {
      PATCH: async ({ request, params }) => {
        try {
          const { id } = params;
          if (!isUuid(id)) {
            return Response.json(
              { error: t('templates.invalidId') },
              { status: 400 },
            );
          }

          const ctx = await requireRole(request, 'admin');

          const limit = checkRateLimit(
            `whatsapp-admin:${ctx.userId}`,
            RATE_LIMITS.whatsappAdmin,
          );
          if (!limit.success) return rateLimitResponse(limit);

          let payload: TemplatePayload;
          try {
            payload = (await request.json()) as TemplatePayload;
          } catch {
            return Response.json(
              { error: t('templates.invalidJsonBody') },
              { status: 400 },
            );
          }

          const [existing] = await ctx.db
            .select({
              id: messageTemplates.id,
              name: messageTemplates.name,
              status: messageTemplates.status,
              category: messageTemplates.category,
              metaTemplateId: messageTemplates.metaTemplateId,
              language: messageTemplates.language,
              wabaId: messageTemplates.wabaId,
            })
            .from(messageTemplates)
            .where(
              and(
                eq(messageTemplates.id, id),
                eq(messageTemplates.accountId, ctx.accountId),
              ),
            )
            .limit(1);

          if (!existing) {
            return Response.json(
              { error: t('templates.notFound') },
              { status: 404 },
            );
          }

          if (!existing.metaTemplateId) {
            return Response.json(
              { error: t('templates.neverSubmitted') },
              { status: 400 },
            );
          }

          if (!existing.status || !EDITABLE_STATUSES.has(existing.status)) {
            return Response.json(
              {
                error: t('templates.statusNotEditable', {
                  status: String(existing.status),
                }),
              },
              { status: 400 },
            );
          }

          if (payload.category === 'Authentication') {
            return Response.json(
              { error: t('templates.authNotEditable') },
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

          const categoryChanged = payload.category !== existing.category;
          if (categoryChanged && !canEditTemplateCategory(existing.status)) {
            return Response.json(
              { error: t('templates.categoryLockedApproved') },
              { status: 400 },
            );
          }

          if (!isDryRun()) {
            const { config, error: configError } = await resolveWhatsAppConfig(
              ctx.db,
              ctx.accountId,
              { wabaId: existing.wabaId ?? null },
            );
            if (configError || !config) {
              return Response.json(
                { error: t('common.whatsappNotConfiguredDot') },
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
              await editMessageTemplate({
                metaTemplateId: existing.metaTemplateId,
                accessToken,
                components: metaPayload.components,
                category: categoryChanged ? metaPayload.category : undefined,
              });
            } catch (e) {
              const message =
                e instanceof Error ? e.message : t('templates.metaEditFailed');
              await ctx.db
                .update(messageTemplates)
                .set({
                  submissionError: message,
                  lastSubmittedAt: new Date(),
                })
                .where(
                  and(
                    eq(messageTemplates.id, id),
                    eq(messageTemplates.accountId, ctx.accountId),
                  ),
                );
              return Response.json({ error: message }, { status: 502 });
            }
          }

          try {
            const [row] = await ctx.db
              .update(messageTemplates)
              .set({
                category: payload.category,
                headerType: payload.header_type ?? null,
                headerContent: payload.header_content ?? null,
                headerMediaUrl: payload.header_media_url ?? null,
                headerHandle: payload.header_handle ?? null,
                bodyText: payload.body_text,
                footerText: payload.footer_text ?? null,
                buttons: payload.buttons ?? null,
                sampleValues: payload.sample_values ?? null,
                status: 'PENDING',
                submissionError: null,
                rejectionReason: null,
                lastSubmittedAt: new Date(),
              })
              .where(
                and(
                  eq(messageTemplates.id, id),
                  eq(messageTemplates.accountId, ctx.accountId),
                ),
              )
              .returning();

            if (!row) {
              return Response.json(
                { error: t('templates.notFound') },
                { status: 404 },
              );
            }

            return Response.json({
              success: true,
              template: serializeTemplate(row),
              dry_run: isDryRun(),
            });
          } catch (updErr) {
            const msg =
              updErr instanceof Error ? updErr.message : String(updErr);
            return Response.json(
              { error: t('templates.editedSaveFailed', { message: msg }) },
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
          console.error('Error editing template:', error);
          return Response.json(
            {
              error:
                error instanceof Error
                  ? error.message
                  : t('templates.editFailed'),
            },
            { status: 500 },
          );
        }
      },

      DELETE: async ({ request, params }) => {
        try {
          const { id } = params;
          if (!isUuid(id)) {
            return Response.json(
              { error: t('templates.invalidId') },
              { status: 400 },
            );
          }

          const ctx = await requireRole(request, 'admin');

          const limit = checkRateLimit(
            `whatsapp-admin:${ctx.userId}`,
            RATE_LIMITS.whatsappAdmin,
          );
          if (!limit.success) return rateLimitResponse(limit);

          const [existing] = await ctx.db
            .select({
              id: messageTemplates.id,
              name: messageTemplates.name,
              metaTemplateId: messageTemplates.metaTemplateId,
              wabaId: messageTemplates.wabaId,
            })
            .from(messageTemplates)
            .where(
              and(
                eq(messageTemplates.id, id),
                eq(messageTemplates.accountId, ctx.accountId),
              ),
            )
            .limit(1);

          if (!existing) {
            return Response.json(
              { error: t('templates.notFound') },
              { status: 404 },
            );
          }

          if (existing.metaTemplateId && !isDryRun()) {
            const { config, error: configError } = await resolveWhatsAppConfig(
              ctx.db,
              ctx.accountId,
              { wabaId: existing.wabaId ?? null },
            );
            if (configError || !config || !config.waba_id) {
              return Response.json(
                { error: t('templates.notConfiguredDelete') },
                { status: 400 },
              );
            }
            const accessToken = decrypt(config.access_token);
            try {
              await deleteMessageTemplate({
                wabaId: config.waba_id,
                accessToken,
                name: existing.name,
                metaTemplateId: existing.metaTemplateId,
              });
            } catch (e) {
              const message =
                e instanceof Error
                  ? e.message
                  : t('templates.metaDeleteFailed');
              return Response.json({ error: message }, { status: 502 });
            }
          }

          try {
            await ctx.db
              .delete(messageTemplates)
              .where(
                and(
                  eq(messageTemplates.id, id),
                  eq(messageTemplates.accountId, ctx.accountId),
                ),
              );
          } catch (delErr) {
            const msg =
              delErr instanceof Error ? delErr.message : String(delErr);
            return Response.json(
              { error: t('templates.deletedLocalFailed', { message: msg }) },
              { status: 500 },
            );
          }

          return Response.json({ success: true, dry_run: isDryRun() });
        } catch (error) {
          if (
            error instanceof UnauthorizedError ||
            error instanceof ForbiddenError
          ) {
            return toErrorResponse(error);
          }
          console.error('Error deleting template:', error);
          return Response.json(
            {
              error:
                error instanceof Error
                  ? error.message
                  : t('templates.deleteFailed'),
            },
            { status: 500 },
          );
        }
      },
    },
  },
});
