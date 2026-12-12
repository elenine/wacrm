import { createFileRoute } from '@tanstack/react-router';
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account';
import { loadNumberAccess } from '@/lib/auth/number-access';
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit';
import { listWhatsAppConfigs } from '@/lib/whatsapp/config-lookup';
import { decrypt } from '@/lib/whatsapp/encryption';
import { getPhoneNumberHealth } from '@/lib/whatsapp/meta-api';
import {
  parseMessagingLimit,
  parseQualityRating,
  type PhoneHealth,
} from '@/lib/whatsapp/phone-health';

const CACHE_HEADERS = { 'Cache-Control': 'private, max-age=300' };

function reply(body: PhoneHealth) {
  return Response.json(body, { headers: CACHE_HEADERS });
}

const EMPTY: Omit<PhoneHealth, 'state'> = {
  displayPhoneNumber: null,
  quality: 'UNKNOWN',
  limit: null,
};

export const Route = createFileRoute('/api/whatsapp/health')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const ctx = await getCurrentAccount(request);

          const limit = checkRateLimit(
            `whatsapp-health:${ctx.userId}`,
            RATE_LIMITS.whatsappHealth,
          );
          if (!limit.success) return rateLimitResponse(limit);

          const requestedId = new URL(request.url).searchParams.get('id');
          const { configs: allConfigs } = await listWhatsAppConfigs(
            ctx.db,
            ctx.accountId,
          );
          const access = await loadNumberAccess(ctx);
          const configs = allConfigs.filter(
            (c) => c.id && access.roles.has(c.id),
          );

          const totalCount = configs.length;
          const connectedCount = configs.filter(
            (c) => c.status === 'connected',
          ).length;

          const config = requestedId
            ? configs.find((c) => c.id === requestedId) ?? null
            : configs[0]?.status === 'connected'
              ? configs[0]
              : configs.find((c) => c.status === 'connected') ??
                configs[0] ??
                null;

          if (
            !config ||
            config.status !== 'connected' ||
            !config.phone_number_id
          ) {
            return reply({
              state: 'disconnected',
              ...EMPTY,
              connectedCount,
              totalCount,
            });
          }

          try {
            const info = await getPhoneNumberHealth({
              phoneNumberId: config.phone_number_id,
              accessToken: decrypt(config.access_token),
            });
            return reply({
              state: 'connected',
              displayPhoneNumber: info.display_phone_number ?? null,
              quality: parseQualityRating(info.quality_rating),
              limit: parseMessagingLimit(
                info.whatsapp_business_manager_messaging_limit,
              ),
              connectedCount,
              totalCount,
            });
          } catch (err) {
            console.error(
              '[whatsapp/health] lookup failed:',
              err instanceof Error ? err.message : err,
            );
            return reply({
              state: 'unavailable',
              ...EMPTY,
              connectedCount,
              totalCount,
            });
          }
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
