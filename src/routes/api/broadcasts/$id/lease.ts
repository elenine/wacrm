import { createFileRoute } from "@tanstack/react-router";
import { and, eq } from "drizzle-orm";
import { broadcasts } from "@/db/schema";
import {
  acquireBroadcastDeliveryLease,
  broadcastDeliveryInFlight,
  renewBroadcastDeliveryLease,
} from "@/db/services/broadcasts";
import { isUuid } from "@/lib/api/v1/pagination";
import { getCurrentAccount, requireRole, toErrorResponse } from "@/lib/auth/account";
import { requireBroadcastAccess } from "@/lib/auth/number-access";

export const Route = createFileRoute("/api/broadcasts/$id/lease")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          if (!isUuid(params.id)) {
            return Response.json({ error: "Invalid broadcast id" }, { status: 400 });
          }

          const body = (await request.json().catch(() => null)) as {
            action?: unknown;
            heldLease?: unknown;
          } | null;

          const action = typeof body?.action === "string" ? body.action : "";

          if (action === "status") {
            const ctx = await getCurrentAccount(request);
            await requireBroadcastAccess(ctx, params.id, "viewer");
            const inFlight = await broadcastDeliveryInFlight(
              ctx.db,
              ctx.accountId,
              params.id,
            );
            return Response.json({ inFlight });
          }

          const ctx = await requireRole(request, "agent");
          await requireBroadcastAccess(ctx, params.id, "agent");
          const [owned] = await ctx.db
            .select({ id: broadcasts.id })
            .from(broadcasts)
            .where(
              and(
                eq(broadcasts.id, params.id),
                eq(broadcasts.accountId, ctx.accountId),
              ),
            )
            .limit(1);

          if (!owned) {
            return Response.json({ error: "Broadcast not found" }, { status: 404 });
          }

          if (action === "acquire") {
            const lease = await acquireBroadcastDeliveryLease(
              ctx.db,
              ctx.accountId,
              params.id,
            );
            return Response.json(
              lease ? { status: "held", lease } : { status: "lost" },
            );
          }

          if (action === "renew") {
            const heldLease =
              typeof body?.heldLease === "string" ? body.heldLease : "";
            if (!heldLease || Number.isNaN(Date.parse(heldLease))) {
              return Response.json(
                { error: "heldLease ISO timestamp is required" },
                { status: 400 },
              );
            }
            const lease = await renewBroadcastDeliveryLease(
              ctx.db,
              ctx.accountId,
              params.id,
              heldLease,
            );
            return Response.json(
              lease ? { status: "held", lease } : { status: "lost" },
            );
          }

          return Response.json({ error: "Invalid lease action" }, { status: 400 });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
