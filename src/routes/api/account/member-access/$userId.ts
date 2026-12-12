import { createFileRoute } from "@tanstack/react-router";
import { eq } from "drizzle-orm";
import { whatsappConfig } from "@/db/schema";
import { DbServiceError } from "@/db/services/errors";
import { setMemberAccess } from "@/db/services/account-members";
import { parseNumberGrants } from "@/lib/account/member-create";
import { isUuid } from "@/lib/api/v1/pagination";
import { requireRole, toErrorResponse } from "@/lib/auth/account";
import { getT } from "@/lib/i18n/translate";
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from "@/lib/rate-limit";

const t = getT("LibErrors.numbers");

// PUT /api/account/member-access/:userId
// Body: { workspace_role: "admin" | "member", numbers: [{ whatsapp_config_id, role }] }
export const Route = createFileRoute("/api/account/member-access/$userId")({
  server: {
    handlers: {
      PUT: async ({ request, params }) => {
        try {
          const ctx = await requireRole(request, "admin");
          const limit = checkRateLimit(
            `admin:memberAccess:${ctx.userId}`,
            RATE_LIMITS.adminAction,
          );
          if (!limit.success) return rateLimitResponse(limit);

          if (!isUuid(params.userId)) {
            return Response.json({ error: "Target user not found" }, { status: 404 });
          }
          const body = (await request.json().catch(() => null)) as {
            workspace_role?: unknown;
            numbers?: unknown;
          } | null;
          const workspaceRole =
            body?.workspace_role === "admin"
              ? "admin"
              : body?.workspace_role === "member"
                ? "member"
                : null;
          if (!workspaceRole) {
            throw new DbServiceError(400, "invalid_role", t("memberRoleInvalid"));
          }
          const configs = await ctx.db
            .select({ id: whatsappConfig.id })
            .from(whatsappConfig)
            .where(eq(whatsappConfig.accountId, ctx.accountId));
          const grants =
            workspaceRole === "admin"
              ? []
              : parseNumberGrants(body?.numbers, configs.map((c) => c.id));
          if (workspaceRole === "member" && grants.length === 0) {
            throw new DbServiceError(400, "needs_number", t("memberNeedsNumber"));
          }

          await setMemberAccess(ctx.db, ctx.userId, params.userId, {
            workspaceRole,
            grants,
          });
          return Response.json({ ok: true });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
