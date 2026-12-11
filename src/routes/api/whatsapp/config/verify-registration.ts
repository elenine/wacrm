import { createFileRoute } from '@tanstack/react-router';
import {
  ForbiddenError,
  UnauthorizedError,
  getCurrentAccount,
  toErrorResponse,
} from '@/lib/auth/account';
import { getT } from '@/lib/i18n/translate';
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit';
import { resolveWhatsAppConfig } from '@/lib/whatsapp/config-lookup';
import { decrypt } from '@/lib/whatsapp/encryption';
import { getSubscribedApps, verifyPhoneNumber } from '@/lib/whatsapp/meta-api';

const t = getT('Api');

export const Route = createFileRoute(
  '/api/whatsapp/config/verify-registration',
)({
  server: {
    handlers: {
      GET: async ({ request }) => {
        let ctx;
        try {
          ctx = await getCurrentAccount(request);
        } catch (err) {
          if (err instanceof ForbiddenError) {
            return Response.json({
              live: false,
              checks: { config_exists: false },
              message: t('common.profileNotLinked'),
            });
          }
          if (err instanceof UnauthorizedError) {
            return toErrorResponse(err);
          }
          throw err;
        }

        const limit = checkRateLimit(
          `whatsapp-admin:${ctx.userId}`,
          RATE_LIMITS.whatsappAdmin,
        );
        if (!limit.success) return rateLimitResponse(limit);

        const requestedId = new URL(request.url).searchParams.get('id');
        const { config } = await resolveWhatsAppConfig(ctx.db, ctx.accountId, {
          configId: requestedId,
          strict: Boolean(requestedId),
        });

        if (!config) {
          return Response.json({
            live: false,
            checks: { config_exists: false },
            message: t('whatsappConfig.noConfigShort'),
          });
        }

        let accessToken: string;
        try {
          accessToken = decrypt(config.access_token);
        } catch {
          return Response.json({
            live: false,
            checks: {
              config_exists: true,
              token_decryptable: false,
            },
            message: t('whatsappConfig.tokenUndecryptable'),
          });
        }

        const checks: {
          config_exists: boolean;
          token_decryptable: boolean;
          phone_metadata_ok: boolean;
          waba_subscribed_to_app: boolean | null;
          locally_marked_registered: boolean;
        } = {
          config_exists: true,
          token_decryptable: true,
          phone_metadata_ok: false,
          waba_subscribed_to_app: null,
          locally_marked_registered: config.registered_at != null,
        };
        const errors: string[] = [];

        try {
          await verifyPhoneNumber({
            phoneNumberId: config.phone_number_id,
            accessToken,
          });
          checks.phone_metadata_ok = true;
        } catch (err) {
          errors.push(
            t('whatsappConfig.phoneCheckFailed', {
              message: err instanceof Error ? err.message : String(err),
            }),
          );
        }

        if (config.waba_id) {
          try {
            const subs = await getSubscribedApps({
              wabaId: config.waba_id,
              accessToken,
            });
            checks.waba_subscribed_to_app = subs.length > 0;
            if (!checks.waba_subscribed_to_app) {
              errors.push(t('whatsappConfig.wabaNoApps'));
            }
          } catch (err) {
            errors.push(
              t('whatsappConfig.wabaCheckFailed', {
                message: err instanceof Error ? err.message : String(err),
              }),
            );
          }
        } else {
          errors.push(t('whatsappConfig.noWabaId'));
        }

        const live =
          checks.phone_metadata_ok &&
          (checks.waba_subscribed_to_app ?? false) &&
          checks.locally_marked_registered;

        return Response.json({
          live,
          checks,
          errors,
          last_registration_error: config.last_registration_error ?? null,
          registered_at: config.registered_at ?? null,
          subscribed_apps_at: config.subscribed_apps_at ?? null,
        });
      },
    },
  },
});
