import { and, eq } from 'drizzle-orm';
import { createFileRoute } from '@tanstack/react-router';
import { conversations, messages } from '@/db/schema';
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account';
import {
  hasMinNumberRole,
  loadNumberAccess,
  roleOnNumber,
} from '@/lib/auth/number-access';
import { getT } from '@/lib/i18n/translate';
import { mediaProxyHeaders } from '@/lib/media/proxy-response-headers';
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit';
import { listWhatsAppConfigs } from '@/lib/whatsapp/config-lookup';
import { decrypt } from '@/lib/whatsapp/encryption';
import { downloadMedia, getMediaUrl } from '@/lib/whatsapp/meta-api';

const t = getT('Api');

export const Route = createFileRoute('/api/whatsapp/media/$mediaId')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const mediaId = params.mediaId;
          if (!mediaId) {
            return Response.json(
              { error: t('media.idRequired') },
              { status: 400 },
            );
          }

          const ctx = await getCurrentAccount(request);

          const limit = checkRateLimit(
            `whatsapp-media:${ctx.userId}`,
            RATE_LIMITS.whatsappMedia,
          );
          if (!limit.success) return rateLimitResponse(limit);

          const requestedConfigId = new URL(request.url).searchParams.get(
            'config_id',
          );

          const { configs: allConfigs, error: configError } =
            await listWhatsAppConfigs(ctx.db, ctx.accountId);
          const access = await loadNumberAccess(ctx);
          // Members can only use credentials of numbers they can see.
          const configs = allConfigs.filter(
            (c) => c.id && access.roles.has(c.id),
          );

          if (configError || configs.length === 0) {
            return Response.json(
              { error: t('common.whatsappNotConfigured') },
              { status: 400 },
            );
          }

          let preferredConfigId = requestedConfigId;
          {
            const [msgRow] = await ctx.db
              .select({ whatsappConfigId: conversations.whatsappConfigId })
              .from(messages)
              .innerJoin(
                conversations,
                eq(messages.conversationId, conversations.id),
              )
              .where(
                and(
                  eq(messages.mediaUrl, `/api/whatsapp/media/${mediaId}`),
                  eq(conversations.accountId, ctx.accountId),
                ),
              )
              .limit(1);
            // A stored media URL must belong to a thread the caller can see.
            // Unknown media is only served to admins.
            if (msgRow) {
              if (!hasMinNumberRole(roleOnNumber(access, msgRow.whatsappConfigId), 'viewer')) {
                return Response.json(
                  { error: t('media.fetchFailed') },
                  { status: 404 },
                );
              }
              if (!requestedConfigId || !access.isAdmin) {
                preferredConfigId =
                  msgRow.whatsappConfigId ?? access.defaultConfigId;
              }
            } else if (!access.isAdmin) {
              return Response.json(
                { error: t('media.fetchFailed') },
                { status: 404 },
              );
            }
          }

          const candidates = preferredConfigId
            ? [
                ...configs.filter((c) => c.id === preferredConfigId),
                ...configs.filter((c) => c.id !== preferredConfigId),
              ]
            : configs;

          let lastError: unknown = null;
          for (const candidate of candidates) {
            try {
              const accessToken = decrypt(candidate.access_token);
              const mediaInfo = await getMediaUrl({ mediaId, accessToken });
              const { buffer, contentType } = await downloadMedia({
                downloadUrl: mediaInfo.url,
                accessToken,
              });

              return new Response(new Uint8Array(buffer), {
                status: 200,
                headers: mediaProxyHeaders(
                  mediaId,
                  contentType || mediaInfo.mimeType,
                ),
              });
            } catch (err) {
              lastError = err;
            }
          }

          throw lastError ?? new Error(t('media.fetchFailed'));
        } catch (error) {
          if (
            error &&
            typeof error === 'object' &&
            'status' in error &&
            ((error as { status: unknown }).status === 401 ||
              (error as { status: unknown }).status === 403)
          ) {
            return toErrorResponse(error);
          }
          console.error('Error in WhatsApp media GET:', error);
          return Response.json(
            { error: t('media.fetchFailed') },
            { status: 500 },
          );
        }
      },
    },
  },
});
