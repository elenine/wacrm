import { and, asc, desc, eq } from 'drizzle-orm';
import { createFileRoute } from '@tanstack/react-router';
import { messageTemplates } from '@/db/schema';
import {
  ForbiddenError,
  UnauthorizedError,
  requireRole,
  toErrorResponse,
} from '@/lib/auth/account';
import { getT } from '@/lib/i18n/translate';
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit';
import { listWhatsAppConfigs } from '@/lib/whatsapp/config-lookup';
import { decrypt } from '@/lib/whatsapp/encryption';
import { normalizeStatus } from '@/lib/whatsapp/template-status-normalize';
import type { TemplateButton, TemplateSampleValues } from '@/types';

const t = getT('Api');

const META_API_VERSION = 'v21.0';
const META_API_BASE = `https://graph.facebook.com/${META_API_VERSION}`;

interface MetaButton {
  type: string;
  text: string;
  url?: string;
  phone_number?: string;
  example?: string[] | string;
}

interface MetaTemplateComponent {
  type: string;
  text?: string;
  format?: string;
  buttons?: MetaButton[];
  example?: {
    header_text?: string[];
    header_handle?: string[];
    body_text?: string[][];
  };
}

interface MetaTemplate {
  id: string;
  name: string;
  language: string;
  status: string;
  category: string;
  components?: MetaTemplateComponent[];
  quality_score?: { score?: string } | string;
}

function normalizeCategory(
  meta: string,
): 'Marketing' | 'Utility' | 'Authentication' {
  const upper = meta.toUpperCase();
  if (upper === 'UTILITY') return 'Utility';
  if (upper === 'AUTHENTICATION') return 'Authentication';
  return 'Marketing';
}

function normalizeQualityScore(
  raw: MetaTemplate['quality_score'],
): 'GREEN' | 'YELLOW' | 'RED' | null {
  const score =
    typeof raw === 'string' ? raw : raw?.score ? String(raw.score) : null;
  if (!score) return null;
  const upper = score.toUpperCase();
  return upper === 'GREEN' || upper === 'YELLOW' || upper === 'RED'
    ? (upper as 'GREEN' | 'YELLOW' | 'RED')
    : null;
}

function parseButtons(metaButtons: MetaButton[] | undefined): TemplateButton[] {
  if (!metaButtons?.length) return [];
  const out: TemplateButton[] = [];
  for (const b of metaButtons) {
    switch (b.type?.toUpperCase()) {
      case 'QUICK_REPLY':
        out.push({ type: 'QUICK_REPLY', text: b.text });
        break;
      case 'URL':
        out.push({
          type: 'URL',
          text: b.text,
          url: b.url ?? '',
          example: Array.isArray(b.example) ? b.example[0] : b.example,
        });
        break;
      case 'PHONE_NUMBER':
        out.push({
          type: 'PHONE_NUMBER',
          text: b.text,
          phone_number: b.phone_number ?? '',
        });
        break;
      case 'COPY_CODE':
        out.push({
          type: 'COPY_CODE',
          text: b.text,
          example: Array.isArray(b.example)
            ? b.example[0] ?? ''
            : b.example ?? '',
        });
        break;
    }
  }
  return out;
}

function extractSampleValues(
  body: MetaTemplateComponent | undefined,
  header: MetaTemplateComponent | undefined,
): TemplateSampleValues | null {
  const bodySample = body?.example?.body_text?.[0];
  const headerSample = header?.example?.header_text;
  if (!bodySample?.length && !headerSample?.length) return null;
  const sv: TemplateSampleValues = {};
  if (bodySample?.length) sv.body = bodySample;
  if (headerSample?.length) sv.header = headerSample;
  return sv;
}

export const Route = createFileRoute('/api/whatsapp/templates/sync')({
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

          const body = (await request.json().catch(() => null)) as {
            whatsapp_config_id?: string;
          } | null;
          const requestedConfigId =
            typeof body?.whatsapp_config_id === 'string' &&
            body.whatsapp_config_id.trim()
              ? body.whatsapp_config_id.trim()
              : null;

          const { configs, error: configError } = await listWhatsAppConfigs(
            ctx.db,
            ctx.accountId,
          );

          if (configError || configs.length === 0) {
            return Response.json(
              { error: t('common.whatsappNotConfiguredConnect') },
              { status: 400 },
            );
          }

          const targets = requestedConfigId
            ? configs.filter((c) => c.id === requestedConfigId)
            : configs;

          if (requestedConfigId && targets.length === 0) {
            return Response.json(
              { error: t('whatsappConfig.configNotFound') },
              { status: 404 },
            );
          }

          const seenWabas = new Set<string>();
          const wabaConfigs = targets.filter((c) => {
            if (!c.waba_id) return false;
            if (seenWabas.has(c.waba_id)) return false;
            seenWabas.add(c.waba_id);
            return true;
          });

          if (wabaConfigs.length === 0) {
            return Response.json(
              { error: t('common.wabaIdMissing') },
              { status: 400 },
            );
          }

          let total = 0;
          let inserted = 0;
          let updated = 0;
          let truncated = false;
          const errors: { name: string; language: string; message: string }[] =
            [];
          const PAGE_CAP = 20;

          for (const config of wabaConfigs) {
            const wabaId = config.waba_id!;
            const accessToken = decrypt(config.access_token);

            const metaTemplates: MetaTemplate[] = [];
            let nextUrl: string | null =
              `${META_API_BASE}/${wabaId}/message_templates?limit=100&fields=id,name,language,status,category,components,quality_score`;
            let pageCount = 0;

            while (nextUrl && pageCount < PAGE_CAP) {
              pageCount++;
              const metaRes = await fetch(nextUrl, {
                headers: { Authorization: `Bearer ${accessToken}` },
              });

              if (!metaRes.ok) {
                let metaErr = t('templates.metaApiStatus', {
                  status: metaRes.status,
                });
                try {
                  const errBody = (await metaRes.json()) as {
                    error?: { message?: string };
                  };
                  if (errBody?.error?.message) metaErr = errBody.error.message;
                } catch {
                  // response wasn't JSON
                }
                return Response.json({ error: metaErr }, { status: 502 });
              }

              const metaBody = (await metaRes.json()) as {
                data?: MetaTemplate[];
                paging?: { next?: string };
              };
              if (metaBody.data) metaTemplates.push(...metaBody.data);
              nextUrl = metaBody.paging?.next ?? null;
            }

            if (pageCount >= PAGE_CAP && nextUrl !== null) {
              truncated = true;
            }
            total += metaTemplates.length;

            for (const tmpl of metaTemplates) {
              const tmplBody = (tmpl.components ?? []).find(
                (c) => c.type === 'BODY',
              );
              const header = (tmpl.components ?? []).find(
                (c) => c.type === 'HEADER',
              );
              const footer = (tmpl.components ?? []).find(
                (c) => c.type === 'FOOTER',
              );
              const buttons = (tmpl.components ?? []).find(
                (c) => c.type === 'BUTTONS',
              );

              const parsedButtons = parseButtons(buttons?.buttons);
              const sampleValues = extractSampleValues(tmplBody, header);

              const headerFormat = header?.format?.toUpperCase();
              const headerType =
                headerFormat === 'TEXT' ||
                headerFormat === 'IMAGE' ||
                headerFormat === 'VIDEO' ||
                headerFormat === 'DOCUMENT'
                  ? headerFormat.toLowerCase()
                  : null;

              const rowValues = {
                accountId: ctx.accountId,
                wabaId,
                name: tmpl.name,
                category: normalizeCategory(tmpl.category),
                language: tmpl.language,
                headerType,
                headerContent: header?.text ?? null,
                headerHandle: header?.example?.header_handle?.[0] ?? null,
                bodyText: tmplBody?.text ?? '',
                footerText: footer?.text ?? null,
                buttons: parsedButtons.length ? parsedButtons : null,
                sampleValues,
                status: normalizeStatus(tmpl.status),
                metaTemplateId: tmpl.id,
                qualityScore: normalizeQualityScore(tmpl.quality_score),
                updatedAt: new Date(),
              };

              let candidateRows: { id: string; wabaId: string | null }[];
              try {
                candidateRows = await ctx.db
                  .select({
                    id: messageTemplates.id,
                    wabaId: messageTemplates.wabaId,
                  })
                  .from(messageTemplates)
                  .where(
                    and(
                      eq(messageTemplates.accountId, ctx.accountId),
                      eq(messageTemplates.name, tmpl.name),
                      eq(messageTemplates.language, tmpl.language),
                    ),
                  )
                  .orderBy(
                    desc(messageTemplates.updatedAt),
                    asc(messageTemplates.id),
                  );
              } catch (lookupErr) {
                errors.push({
                  name: tmpl.name,
                  language: tmpl.language,
                  message:
                    lookupErr instanceof Error
                      ? lookupErr.message
                      : String(lookupErr),
                });
                continue;
              }

              const existing =
                candidateRows.find((m) => m.wabaId === wabaId) ??
                candidateRows.find((m) => !m.wabaId);

              if (existing?.id) {
                try {
                  await ctx.db
                    .update(messageTemplates)
                    .set(rowValues)
                    .where(
                      and(
                        eq(messageTemplates.id, existing.id),
                        eq(messageTemplates.accountId, ctx.accountId),
                      ),
                    );
                  updated++;
                } catch (updErr) {
                  errors.push({
                    name: tmpl.name,
                    language: tmpl.language,
                    message:
                      updErr instanceof Error
                        ? updErr.message
                        : String(updErr),
                  });
                }
              } else {
                try {
                  await ctx.db
                    .insert(messageTemplates)
                    .values({ ...rowValues, userId: ctx.userId });
                  inserted++;
                } catch (insErr) {
                  errors.push({
                    name: tmpl.name,
                    language: tmpl.language,
                    message:
                      insErr instanceof Error
                        ? insErr.message
                        : String(insErr),
                  });
                }
              }
            }
          }

          return Response.json({
            success: errors.length === 0,
            total,
            inserted,
            updated,
            errors,
            truncated,
          });
        } catch (error) {
          if (
            error instanceof UnauthorizedError ||
            error instanceof ForbiddenError
          ) {
            return toErrorResponse(error);
          }
          console.error('Error syncing WhatsApp templates:', error);
          return Response.json(
            {
              error:
                error instanceof Error
                  ? error.message
                  : t('templates.syncFailed'),
            },
            { status: 500 },
          );
        }
      },
    },
  },
});
