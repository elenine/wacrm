import { and, desc, eq, isNull, or } from "drizzle-orm";
import { createFileRoute } from "@tanstack/react-router";
import { automationLogs, automations, contacts } from "@/db/schema";
import {
  serializeAutomation,
  serializeAutomationLog,
} from "@/db/serializers";
import { isUuid } from "@/lib/api/v1/pagination";
import { getCurrentAccount, toErrorResponse } from "@/lib/auth/account";
import { contactVisibilitySql, loadNumberAccess } from "@/lib/auth/number-access";
import { canViewRunsOn } from "@/lib/numbers/runs-on";
import { getT } from "@/lib/i18n/translate";

const t = getT("Api");

export const Route = createFileRoute("/api/automations/$id/logs")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const ctx = await getCurrentAccount(request);
          const { db, accountId } = ctx;
          const { id } = params;
          if (!isUuid(id)) {
            return Response.json(
              { error: t("common.notFound") },
              { status: 404 },
            );
          }

          const [automation] = await db
            .select()
            .from(automations)
            .where(
              and(
                eq(automations.id, id),
                eq(automations.accountId, accountId),
              ),
            )
            .limit(1);

          const access = await loadNumberAccess(ctx);
          if (!automation || !canViewRunsOn(access, serializeAutomation(automation))) {
            return Response.json(
              { error: t("common.notFound") },
              { status: 404 },
            );
          }
          // Log rows only for contacts the caller may see.
          const contactVisibility = contactVisibilitySql(access, ctx.userId);

          const rows = await db
            .select({
              log: automationLogs,
              contactId: contacts.id,
              contactName: contacts.name,
              contactPhone: contacts.phone,
            })
            .from(automationLogs)
            .leftJoin(contacts, eq(contacts.id, automationLogs.contactId))
            .where(
              and(
                eq(automationLogs.automationId, id),
                eq(automationLogs.accountId, accountId),
                contactVisibility
                  ? or(isNull(contacts.id), contactVisibility)
                  : undefined,
              ),
            )
            .orderBy(desc(automationLogs.createdAt))
            .limit(100);

          const logs = rows.map((r) => ({
            ...serializeAutomationLog(r.log),
            contact: r.contactId
              ? {
                  id: r.contactId,
                  name: r.contactName ?? null,
                  phone: r.contactPhone ?? "",
                }
              : null,
          }));

          return Response.json({
            automation: serializeAutomation(automation),
            logs,
          });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
