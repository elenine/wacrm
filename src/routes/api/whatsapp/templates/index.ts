import { and, asc, desc, eq, inArray, isNull, or } from 'drizzle-orm';
import { createFileRoute } from '@tanstack/react-router';
import { messageTemplates, whatsappConfig } from '@/db/schema';
import { serializeTemplate } from '@/db/serializers';
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account';
import { allowedConfigIds, loadNumberAccess } from '@/lib/auth/number-access';

export const Route = createFileRoute('/api/whatsapp/templates/')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const ctx = await getCurrentAccount(request);
          const url = new URL(request.url);
          const status = url.searchParams.get('status')?.trim() || null;
          const wabaId = url.searchParams.get('waba_id')?.trim() || null;

          const conditions = [eq(messageTemplates.accountId, ctx.accountId)];
          if (status) {
            conditions.push(eq(messageTemplates.status, status));
          }
          if (wabaId) {
            conditions.push(eq(messageTemplates.wabaId, wabaId));
          }

          // Members only see templates of the WABAs behind their numbers
          // (plus legacy templates that were never tied to a WABA).
          const access = await loadNumberAccess(ctx);
          if (!access.isAdmin) {
            const ids = allowedConfigIds(access);
            const wabaRows = ids.length
              ? await ctx.db
                  .select({ wabaId: whatsappConfig.wabaId })
                  .from(whatsappConfig)
                  .where(
                    and(
                      eq(whatsappConfig.accountId, ctx.accountId),
                      inArray(whatsappConfig.id, ids),
                    ),
                  )
              : [];
            const wabaIds = [
              ...new Set(
                wabaRows.map((r) => r.wabaId).filter((w): w is string => !!w),
              ),
            ];
            const wabaScope = wabaIds.length
              ? or(
                  isNull(messageTemplates.wabaId),
                  inArray(messageTemplates.wabaId, wabaIds),
                )
              : isNull(messageTemplates.wabaId);
            if (wabaScope) conditions.push(wabaScope);
          }

          const rows = await ctx.db
            .select()
            .from(messageTemplates)
            .where(and(...conditions))
            .orderBy(
              desc(messageTemplates.createdAt),
              asc(messageTemplates.id),
            );

          return Response.json({
            templates: rows.map(serializeTemplate),
          });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
