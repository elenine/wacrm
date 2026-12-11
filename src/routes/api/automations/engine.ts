import { createFileRoute } from "@tanstack/react-router";
import { requireRole, toErrorResponse } from "@/lib/auth/account";
import {
  runAutomationsForTrigger,
  type AutomationContext,
} from "@/lib/automations/engine";
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from "@/lib/rate-limit";
import type { AutomationTriggerType } from "@/types";

export const Route = createFileRoute("/api/automations/engine")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        let accountId: string;
        let userId: string;
        let db;
        try {
          const ctx = await requireRole(request, "agent");
          accountId = ctx.accountId;
          userId = ctx.userId;
          db = ctx.db;
        } catch (err) {
          return toErrorResponse(err);
        }

        const limit = checkRateLimit(
          `automation-trigger:${userId}`,
          RATE_LIMITS.automationTrigger,
        );
        if (!limit.success) return rateLimitResponse(limit);

        const body = (await request.json().catch(() => null)) as Record<
          string,
          unknown
        > | null;
        if (!body?.trigger_type || typeof body.trigger_type !== "string") {
          return Response.json(
            { error: "trigger_type required" },
            { status: 400 },
          );
        }

        await runAutomationsForTrigger(
          {
            accountId,
            triggerType: body.trigger_type as AutomationTriggerType,
            contactId:
              typeof body.contact_id === "string" ? body.contact_id : null,
            context: (body.context as AutomationContext | undefined) ?? {},
          },
          db,
        );

        return Response.json({ ok: true });
      },
    },
  },
});
