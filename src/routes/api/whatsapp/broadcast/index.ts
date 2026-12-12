import { createFileRoute } from '@tanstack/react-router';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { requireNumberRole } from '@/lib/auth/number-access';
import { getT } from '@/lib/i18n/translate';
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit';
import { resolveWhatsAppConfig } from '@/lib/whatsapp/config-lookup';
import { decrypt } from '@/lib/whatsapp/encryption';
import { sendTemplateMessage } from '@/lib/whatsapp/meta-api';
import {
  isRecipientNotAllowedError,
  isValidE164,
  phoneVariants,
  sanitizePhoneForMeta,
} from '@/lib/whatsapp/phone-utils';
import { resolveTemplateRow } from '@/lib/whatsapp/template-body';
import type { SendTimeParams } from '@/lib/whatsapp/template-send-builder';

const t = getT('Api');

interface BroadcastResult {
  phone: string;
  status: 'sent' | 'failed';
  whatsapp_message_id?: string;
  error?: string;
}

interface NewRecipient {
  phone: string;
  params?: string[];
  messageParams?: SendTimeParams;
}

export const Route = createFileRoute('/api/whatsapp/broadcast/')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const ctx = await requireRole(request, 'agent');

          const limit = checkRateLimit(
            `broadcast:${ctx.userId}`,
            RATE_LIMITS.broadcast,
          );
          if (!limit.success) {
            return rateLimitResponse(limit);
          }

          const body = (await request.json().catch(() => null)) as Record<
            string,
            unknown
          > | null;
          if (!body || typeof body !== 'object' || Array.isArray(body)) {
            return Response.json(
              { error: t('common.invalidJson') },
              { status: 400 },
            );
          }

          const newRecipients = body.recipients;
          const phone_numbers = body.phone_numbers;
          const whatsapp_config_id = body.whatsapp_config_id;
          const template_name =
            typeof body.template_name === 'string' ? body.template_name : '';
          const template_language =
            typeof body.template_language === 'string'
              ? body.template_language
              : undefined;
          const template_params = body.template_params;

          let recipients: NewRecipient[];
          if (Array.isArray(newRecipients) && newRecipients.length > 0) {
            recipients = newRecipients as NewRecipient[];
          } else if (Array.isArray(phone_numbers) && phone_numbers.length > 0) {
            const shared: string[] = Array.isArray(template_params)
              ? template_params.filter((p): p is string => typeof p === 'string')
              : [];
            recipients = (phone_numbers as string[]).map((phone) => ({
              phone,
              params: shared,
            }));
          } else {
            return Response.json(
              { error: t('broadcast.recipientsRequired') },
              { status: 400 },
            );
          }

          if (!template_name) {
            return Response.json(
              { error: t('broadcast.templateNameRequired') },
              { status: 400 },
            );
          }

          const requestedConfigId =
            typeof whatsapp_config_id === 'string' && whatsapp_config_id.trim()
              ? whatsapp_config_id.trim()
              : null;

          const { config, error: configError } = await resolveWhatsAppConfig(
            ctx.db,
            ctx.accountId,
            {
              configId: requestedConfigId,
              strict: Boolean(requestedConfigId),
            },
          );

          if (configError || !config) {
            return Response.json(
              { error: t('common.whatsappNotConfiguredSetup') },
              { status: 400 },
            );
          }

          // Sending needs "agent" on the number the broadcast goes out from.
          await requireNumberRole(ctx, config.id ?? null, 'agent');

          const accessToken = decrypt(config.access_token);

          const resolvedTemplate = await resolveTemplateRow(
            ctx.db,
            ctx.accountId,
            template_name,
            template_language,
            config.waba_id ?? null,
          );
          if (resolvedTemplate.malformed) {
            return Response.json(
              { error: t('broadcast.templateMalformed') },
              { status: 500 },
            );
          }
          const templateRow = resolvedTemplate.row;

          const results: BroadcastResult[] = [];
          let sentCount = 0;
          let failedCount = 0;

          for (const recipient of recipients) {
            const sanitized = sanitizePhoneForMeta(recipient.phone);

            if (!isValidE164(sanitized)) {
              results.push({
                phone: recipient.phone,
                status: 'failed',
                error: t('broadcast.invalidPhoneFormat'),
              });
              failedCount++;
              continue;
            }

            const variants = phoneVariants(sanitized);
            let sentMessageId: string | null = null;
            let lastError: string | null = null;

            for (const variant of variants) {
              try {
                const result = await sendTemplateMessage({
                  phoneNumberId: config.phone_number_id,
                  accessToken,
                  to: variant,
                  templateName: template_name,
                  language: resolvedTemplate.language,
                  template: templateRow ?? undefined,
                  messageParams: recipient.messageParams,
                  params: recipient.params ?? [],
                });
                sentMessageId = result.messageId;
                lastError = null;
                break;
              } catch (error) {
                const errorMessage =
                  error instanceof Error
                    ? error.message
                    : t('common.unknownError');
                if (!isRecipientNotAllowedError(errorMessage)) {
                  lastError = errorMessage;
                  break;
                }
                lastError = errorMessage;
              }
            }

            if (sentMessageId) {
              results.push({
                phone: recipient.phone,
                status: 'sent',
                whatsapp_message_id: sentMessageId,
              });
              sentCount++;
            } else {
              console.error(
                `Failed to send broadcast to ${recipient.phone}:`,
                lastError,
              );
              results.push({
                phone: recipient.phone,
                status: 'failed',
                error: lastError || t('common.unknownError'),
              });
              failedCount++;
            }
          }

          return Response.json({
            success: true,
            total: recipients.length,
            sent: sentCount,
            failed: failedCount,
            results,
          });
        } catch (error) {
          console.error('Error in WhatsApp broadcast POST:', error);
          return toErrorResponse(error);
        }
      },
    },
  },
});
