import { and, asc, desc, eq } from 'drizzle-orm';
import { createFileRoute } from '@tanstack/react-router';
import { messageTemplates } from '@/db/schema';
import { serializeTemplate } from '@/db/serializers';
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account';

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
