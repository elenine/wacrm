import { createFileRoute } from '@tanstack/react-router';
import { getDb } from '@/db';
import { isUuid } from '@/lib/api/v1/pagination';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { requireBroadcastAccess } from '@/lib/auth/number-access';
import { getT } from '@/lib/i18n/translate';
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit';
import { runInBackground } from '@/lib/runtime-context';
import {
  BroadcastError,
  deliverBroadcast,
  finalizeBroadcastStatus,
} from '@/lib/whatsapp/broadcast-core';
import {
  claimBroadcastDelivery,
  markBroadcastSending,
  planBroadcastResume,
  releaseBroadcastDelivery,
  RESUME_SCOPES,
  type ResumeScope,
} from '@/lib/whatsapp/broadcast-resume';

const t = getT('Api');

export const Route = createFileRoute('/api/whatsapp/broadcast/$id/resume')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        let claimedId: string | null = null;

        try {
          const ctx = await requireRole(request, 'agent');

          const limit = checkRateLimit(
            `broadcast-resume:${ctx.userId}`,
            RATE_LIMITS.broadcast,
          );
          if (!limit.success) return rateLimitResponse(limit);

          const { id } = params;
          await requireBroadcastAccess(ctx, id, 'agent');
          if (!isUuid(id)) {
            return Response.json(
              { error: 'Broadcast not found', code: 'not_found' },
              { status: 404 },
            );
          }

          const body = (await request.json().catch(() => ({}))) as {
            scope?: unknown;
          };
          const scope: ResumeScope = RESUME_SCOPES.includes(
            body?.scope as ResumeScope,
          )
            ? (body.scope as ResumeScope)
            : 'pending';

          const claimed = await claimBroadcastDelivery(
            ctx.db,
            ctx.accountId,
            id,
          );
          if (!claimed) {
            return Response.json(
              { error: t('broadcast.alreadyRunning') },
              { status: 409 },
            );
          }
          claimedId = id;

          const { plan, remaining, unsendable } = await planBroadcastResume(
            ctx.db,
            ctx.accountId,
            id,
            scope,
          );

          await markBroadcastSending(ctx.db, id);
          claimedId = null;

          runInBackground(async () => {
            const db = getDb();
            try {
              await deliverBroadcast(db, plan);
            } catch (err) {
              console.error(
                '[broadcast-resume] delivery threw:',
                err instanceof Error ? err.message : err,
              );
              await finalizeBroadcastStatus(db, id).catch(() => {});
            } finally {
              await releaseBroadcastDelivery(db, id);
            }
          });

          return Response.json(
            {
              success: true,
              broadcast_id: id,
              scope,
              resuming: plan.planned.length,
              remaining,
              unsendable,
            },
            { status: 202 },
          );
        } catch (error) {
          if (claimedId) {
            await releaseBroadcastDelivery(getDb(), claimedId).catch(() => {});
          }
          if (error instanceof BroadcastError) {
            return Response.json(
              { error: error.message, code: error.code },
              { status: error.status },
            );
          }
          console.error('Error in broadcast resume POST:', error);
          return toErrorResponse(error);
        }
      },
    },
  },
});
