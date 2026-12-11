import { and, desc, eq } from "drizzle-orm";
import { createFileRoute } from "@tanstack/react-router";
import { automationLogs, automations, contacts } from "@/db/schema";
import {
  serializeAutomation,
  serializeAutomationLog,
} from "@/db/serializers";
import { isUuid } from "@/lib/api/v1/pagination";
import { getCurrentAccount, toErrorResponse } from "@/lib/auth/account";
import { getT } from "@/lib/i18n/translate";

const t = getT("Api");

export const Route = createFileRoute("/api/automations/$id/logs")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const { db, accountId } = await getCurrentAccount(request);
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

          if (!automation) {
            return Response.json(
              { error: t("common.notFound") },
              { status: 404 },
            );
          }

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
