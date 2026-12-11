import { createFileRoute } from "@tanstack/react-router";
import { ContactError, resolveAuditUserId } from "@/lib/api/v1/contacts";
import { fail, ok, toApiErrorResponse } from "@/lib/api/v1/respond";
import { requireApiKey } from "@/lib/auth/api-context";
import { runInBackground } from "@/lib/runtime-context";
import {
  BroadcastError,
  createBroadcast,
  deliverBroadcast,
} from "@/lib/whatsapp/broadcast-core";

export const Route = createFileRoute("/api/v1/broadcasts/")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const ctx = await requireApiKey(request, "broadcasts:send");

          const body = (await request.json().catch(() => null)) as Record<
            string,
            unknown
          > | null;
          if (!body || typeof body !== "object") {
            return fail(
              "bad_request",
              "Request body must be a JSON object",
              400,
            );
          }

          const templateName =
            typeof body.template_name === "string" ? body.template_name : "";
          const recipients = Array.isArray(body.recipients)
            ? body.recipients
            : [];

          const auditUserId = await resolveAuditUserId(ctx.db, ctx.accountId);

          const plan = await createBroadcast(ctx.db, ctx.accountId, auditUserId, {
            name: typeof body.name === "string" ? body.name : null,
            templateName,
            templateLanguage:
              typeof body.template_language === "string"
                ? body.template_language
                : null,
            whatsappConfigId:
              typeof body.whatsapp_config_id === "string"
                ? body.whatsapp_config_id
                : null,
            recipients: recipients.map((r) => ({
              to:
                r && typeof r === "object" && typeof r.to === "string"
                  ? r.to
                  : "",
              params:
                r && typeof r === "object" && Array.isArray(r.params)
                  ? r.params
                  : undefined,
            })),
          });

          runInBackground(() => deliverBroadcast(ctx.db, plan));

          return ok(
            {
              broadcast_id: plan.broadcastId,
              status: "sending",
              total_recipients: plan.planned.length,
              accepted: plan.planned.length,
              rejected: plan.rejected,
              duplicates: plan.duplicates,
            },
            202,
          );
        } catch (err) {
          if (err instanceof BroadcastError) {
            return fail(err.code, err.message, err.status);
          }
          if (err instanceof ContactError) {
            return fail(
              err.status === 400 ? "bad_request" : "internal",
              err.message,
              err.status,
            );
          }
          return toApiErrorResponse(err);
        }
      },
    },
  },
});
