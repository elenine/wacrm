import { and, desc, eq, isNull, or } from "drizzle-orm";
import { createFileRoute } from "@tanstack/react-router";
import {
  automationLogs,
  automations,
  broadcasts,
  contacts,
  conversations,
  deals,
  messages,
  pipelineStages,
} from "@/db/schema";
import { getCurrentAccount, toErrorResponse } from "@/lib/auth/account";
import {
  configFilterSql,
  contactVisibilitySql,
  loadNumberAccess,
  readRequestedScope,
  resolveScope,
} from "@/lib/auth/number-access";
import { groupInboundMessages } from "@/lib/dashboard/activity-grouping";
import type { ActivityItem } from "@/lib/dashboard/types";
import { getT } from "@/lib/i18n/translate";

const BROADCAST_STATUS_KEYS = new Set([
  "draft",
  "scheduled",
  "sending",
  "sent",
  "failed",
]);

function parseLimit(raw: string | null): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 20;
  return Math.min(Math.floor(n), 100);
}

export const Route = createFileRoute("/api/dashboard/activity")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const ctx = await getCurrentAccount(request);
          const url = new URL(request.url);
          const limit = parseLimit(url.searchParams.get("limit"));

          // Activity is limited to the selected scope / numbers the caller
          // may see; members only see contacts and deals they can see.
          const access = await loadNumberAccess(ctx);
          const scope = resolveScope(access, readRequestedScope(request));
          const numberOnConv = configFilterSql(
            conversations.whatsappConfigId,
            access,
            scope,
          );
          const numberOnBroadcast = configFilterSql(
            broadcasts.whatsappConfigId,
            access,
            scope,
          );
          const contactVisible = contactVisibilitySql(access, ctx.userId);

          const [msgRows, contactRows, dealRows, broadcastRows, autoLogRows] =
            await Promise.all([
              ctx.db
                .select({
                  id: messages.id,
                  createdAt: messages.createdAt,
                  conversationId: messages.conversationId,
                  contactName: contacts.name,
                  contactPhone: contacts.phone,
                })
                .from(messages)
                .innerJoin(
                  conversations,
                  eq(conversations.id, messages.conversationId),
                )
                .leftJoin(contacts, eq(contacts.id, conversations.contactId))
                .where(
                  and(
                    eq(conversations.accountId, ctx.accountId),
                    eq(messages.senderType, "customer"),
                    numberOnConv,
                  ),
                )
                .orderBy(desc(messages.createdAt))
                .limit(40),

              ctx.db
                .select({
                  id: contacts.id,
                  name: contacts.name,
                  phone: contacts.phone,
                  createdAt: contacts.createdAt,
                })
                .from(contacts)
                .where(and(eq(contacts.accountId, ctx.accountId), contactVisible))
                .orderBy(desc(contacts.createdAt))
                .limit(10),

              ctx.db
                .select({
                  id: deals.id,
                  title: deals.title,
                  updatedAt: deals.updatedAt,
                  stageName: pipelineStages.name,
                })
                .from(deals)
                .leftJoin(pipelineStages, eq(pipelineStages.id, deals.stageId))
                .leftJoin(contacts, eq(contacts.id, deals.contactId))
                .where(
                  and(
                    eq(deals.accountId, ctx.accountId),
                    contactVisible
                      ? or(eq(deals.userId, ctx.userId), contactVisible)
                      : undefined,
                  ),
                )
                .orderBy(desc(deals.updatedAt))
                .limit(10),

              ctx.db
                .select({
                  id: broadcasts.id,
                  name: broadcasts.name,
                  status: broadcasts.status,
                  totalRecipients: broadcasts.totalRecipients,
                  createdAt: broadcasts.createdAt,
                })
                .from(broadcasts)
                .where(
                  and(eq(broadcasts.accountId, ctx.accountId), numberOnBroadcast),
                )
                .orderBy(desc(broadcasts.createdAt))
                .limit(5),

              ctx.db
                .select({
                  id: automationLogs.id,
                  triggerEvent: automationLogs.triggerEvent,
                  status: automationLogs.status,
                  createdAt: automationLogs.createdAt,
                  automationName: automations.name,
                  contactName: contacts.name,
                  contactPhone: contacts.phone,
                })
                .from(automationLogs)
                .leftJoin(
                  automations,
                  eq(automations.id, automationLogs.automationId),
                )
                .leftJoin(contacts, eq(contacts.id, automationLogs.contactId))
                .where(
                  and(
                    eq(automationLogs.accountId, ctx.accountId),
                    contactVisible
                      ? or(isNull(contacts.id), contactVisible)
                      : undefined,
                  ),
                )
                .orderBy(desc(automationLogs.createdAt))
                .limit(10),
            ]);

          const items: ActivityItem[] = [];
          const t = getT("Dashboard.activityFeed.items");

          const grouped = groupInboundMessages(
            msgRows.map((m) => ({
              id: m.id,
              conversationId: m.conversationId,
              who: m.contactName || m.contactPhone || t("unknown"),
              at: (m.createdAt ?? new Date(0)).toISOString(),
            })),
          );

          for (const g of grouped) {
            items.push({
              id: `msg-${g.id}`,
              kind: "message",
              text:
                g.count > 1
                  ? t("newMessages", { who: g.who, count: g.count })
                  : t("newMessage", { who: g.who }),
              at: g.at,
              href: `/inbox?c=${g.conversationId}`,
            });
          }

          for (const c of contactRows) {
            items.push({
              id: `contact-${c.id}`,
              kind: "contact",
              text: t("newContact", { name: c.name || c.phone }),
              at: (c.createdAt ?? new Date(0)).toISOString(),
              href: "/contacts",
            });
          }

          for (const d of dealRows) {
            items.push({
              id: `deal-${d.id}`,
              kind: "deal",
              text: d.stageName
                ? t("dealInStage", { title: d.title, stage: d.stageName })
                : t("dealUpdated", { title: d.title }),
              at: (d.updatedAt ?? new Date(0)).toISOString(),
              href: "/pipelines",
            });
          }

          for (const b of broadcastRows) {
            const count = String(b.totalRecipients ?? 0);
            const status = BROADCAST_STATUS_KEYS.has(b.status)
              ? t(`broadcastStatusNames.${b.status}`)
              : b.status;
            items.push({
              id: `broadcast-${b.id}`,
              kind: "broadcast",
              text:
                b.status === "sent"
                  ? t("broadcastSent", { name: b.name, count })
                  : t("broadcastStatus", { name: b.name, status, count }),
              at: (b.createdAt ?? new Date(0)).toISOString(),
              href: "/broadcasts",
            });
          }

          for (const l of autoLogRows) {
            const who = l.contactName || l.contactPhone || t("aContact");
            const autoName = l.automationName || t("automationFallback");
            items.push({
              id: `auto-${l.id}`,
              kind: "automation",
              text: t(
                l.status === "failed"
                  ? "automationFailed"
                  : "automationTriggered",
                { name: autoName, who },
              ),
              at: l.createdAt.toISOString(),
            });
          }

          items.sort((a, b) => (a.at > b.at ? -1 : a.at < b.at ? 1 : 0));

          return Response.json({ items: items.slice(0, limit) });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
