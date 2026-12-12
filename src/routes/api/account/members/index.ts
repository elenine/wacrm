import { createFileRoute } from "@tanstack/react-router";
import { eq } from "drizzle-orm";
import { whatsappConfig } from "@/db/schema";
import { createAccountMember } from "@/db/services/account-members";
import { listAccountMembers, memberLabel } from "@/lib/account/members";
import { parseMemberCreateBody } from "@/lib/account/member-create";
import {
  getCurrentAccount,
  requireRole,
  toErrorResponse,
} from "@/lib/auth/account";
import { allowedConfigIds, loadNumberAccess } from "@/lib/auth/number-access";
import { canManageMembers } from "@/lib/auth/roles";
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from "@/lib/rate-limit";

export const Route = createFileRoute("/api/account/members/")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const ctx = await getCurrentAccount(request);
          const access = await loadNumberAccess(ctx);
          const members = await listAccountMembers(
            ctx.db,
            ctx.accountId,
            canManageMembers(ctx.role),
            access.isAdmin
              ? {}
              : {
                  visibleConfigIds: allowedConfigIds(access),
                  viewerUserId: ctx.userId,
                },
          );
          return Response.json({ members });
        } catch (err) {
          return toErrorResponse(err);
        }
      },

      // Create a user directly (no invite link) with their number access.
      POST: async ({ request }) => {
        try {
          const ctx = await requireRole(request, "admin");
          const limit = checkRateLimit(
            `admin:memberCreate:${ctx.userId}`,
            RATE_LIMITS.adminAction,
          );
          if (!limit.success) return rateLimitResponse(limit);

          const body = await request.json().catch(() => null);
          const configs = await ctx.db
            .select({ id: whatsappConfig.id })
            .from(whatsappConfig)
            .where(eq(whatsappConfig.accountId, ctx.accountId));
          const input = parseMemberCreateBody(
            body,
            configs.map((c) => c.id),
          );

          const created = await createAccountMember(
            ctx.db,
            ctx.accountId,
            input,
          );
          const [member] = await listAccountMembers(
            ctx.db,
            ctx.accountId,
            true,
          ).then((all) => all.filter((m) => m.user_id === created.userId));

          return Response.json(
            {
              member: member ?? null,
              label: member ? memberLabel(member) : input.fullName,
            },
            { status: 201 },
          );
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
