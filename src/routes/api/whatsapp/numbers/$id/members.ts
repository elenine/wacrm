import { and, asc, eq, gt, isNull } from "drizzle-orm";
import { createFileRoute } from "@tanstack/react-router";
import { accountInvitations, profiles } from "@/db/schema";
import { DbServiceError } from "@/db/services/errors";
import {
  listGrantsForNumber,
  removeNumberGrant,
  upsertNumberGrant,
} from "@/db/services/number-access";
import { isUuid } from "@/lib/api/v1/pagination";
import {
  ForbiddenError,
  getCurrentAccount,
  toErrorResponse,
} from "@/lib/auth/account";
import { isNumberRole, requireNumberRole } from "@/lib/auth/number-access";
import { hasMinRole } from "@/lib/auth/roles";
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from "@/lib/rate-limit";

interface InviteGrant {
  whatsapp_config_id?: string;
  role?: string;
}

export const Route = createFileRoute("/api/whatsapp/numbers/$id/members")({
  server: {
    handlers: {
      // Who can access this number (owners/admins are always listed, locked).
      GET: async ({ request, params }) => {
        try {
          const ctx = await getCurrentAccount(request);
          if (!isUuid(params.id)) throw new ForbiddenError();
          await requireNumberRole(ctx, params.id, "manager");
          const canSeeEmails = hasMinRole(ctx.role, "admin");

          const grants = await listGrantsForNumber(
            ctx.db,
            ctx.accountId,
            params.id,
          );
          const grantByUser = new Map(grants.map((g) => [g.userId, g.role]));

          const rows = await ctx.db
            .select({
              userId: profiles.userId,
              fullName: profiles.fullName,
              email: profiles.email,
              avatarUrl: profiles.avatarUrl,
              accountRole: profiles.accountRole,
            })
            .from(profiles)
            .where(eq(profiles.accountId, ctx.accountId))
            .orderBy(asc(profiles.createdAt));

          const members = rows.map((r) => {
            const isAdminRole =
              r.accountRole === "owner" || r.accountRole === "admin";
            return {
              user_id: r.userId,
              full_name: r.fullName ?? "",
              email: canSeeEmails ? r.email : null,
              avatar_url: r.avatarUrl ?? null,
              workspace_role: isAdminRole
                ? (r.accountRole as "owner" | "admin")
                : ("member" as const),
              // null = member without access to this number yet
              role: isAdminRole ? ("admin" as const) : (grantByUser.get(r.userId) ?? null),
              locked: isAdminRole,
            };
          });

          const invites = await ctx.db
            .select({
              id: accountInvitations.id,
              label: accountInvitations.label,
              role: accountInvitations.role,
              expiresAt: accountInvitations.expiresAt,
              numberAccess: accountInvitations.numberAccess,
            })
            .from(accountInvitations)
            .where(
              and(
                eq(accountInvitations.accountId, ctx.accountId),
                isNull(accountInvitations.acceptedAt),
                gt(accountInvitations.expiresAt, new Date()),
              ),
            );
          const pending = invites.flatMap((i) => {
            const grant = (Array.isArray(i.numberAccess)
              ? (i.numberAccess as InviteGrant[])
              : []
            ).find((g) => g.whatsapp_config_id === params.id);
            return grant
              ? [
                  {
                    id: i.id,
                    label: i.label,
                    role: grant.role ?? null,
                    expires_at: i.expiresAt.toISOString(),
                  },
                ]
              : [];
          });

          return Response.json({ members, invitations: pending });
        } catch (err) {
          return toErrorResponse(err);
        }
      },

      // Grant / change / revoke one member's role on this number.
      PUT: async ({ request, params }) => {
        try {
          const ctx = await getCurrentAccount(request);
          if (!isUuid(params.id)) throw new ForbiddenError();
          const access = await requireNumberRole(ctx, params.id, "manager");

          const limit = checkRateLimit(
            `admin:numberMember:${ctx.userId}`,
            RATE_LIMITS.adminAction,
          );
          if (!limit.success) return rateLimitResponse(limit);

          const body = (await request.json().catch(() => null)) as {
            user_id?: unknown;
            role?: unknown;
          } | null;
          const userId = typeof body?.user_id === "string" ? body.user_id : "";
          const role = body?.role;
          if (!isUuid(userId) || (role !== null && !isNumberRole(role))) {
            return Response.json({ error: "Invalid body" }, { status: 400 });
          }
          if (!access.isAdmin && userId === ctx.userId) {
            // A manager can't change their own access.
            throw new ForbiddenError();
          }

          const [target] = await ctx.db
            .select({ accountRole: profiles.accountRole })
            .from(profiles)
            .where(
              and(
                eq(profiles.userId, userId),
                eq(profiles.accountId, ctx.accountId),
              ),
            )
            .limit(1);
          if (!target) {
            throw new DbServiceError(404, "not_found", "Member not found");
          }
          if (target.accountRole === "owner" || target.accountRole === "admin") {
            throw new DbServiceError(
              400,
              "admin_locked",
              "Owners and admins already have access to every number",
            );
          }

          if (role === null) {
            await removeNumberGrant(ctx.db, ctx.accountId, params.id, userId);
          } else {
            await upsertNumberGrant(
              ctx.db,
              ctx.accountId,
              params.id,
              userId,
              role,
            );
          }
          return Response.json({ ok: true });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
