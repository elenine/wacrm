import { createFileRoute } from "@tanstack/react-router";
import { and, desc, eq, or, type SQL } from "drizzle-orm";
import {
  contacts,
  conversations,
  deals,
  pipelines,
  pipelineStages,
  profiles,
} from "@/db/schema";
import {
  serializeContact,
  serializeDeal,
  serializePipelineStage,
  serializeProfile,
} from "@/db/serializers";
import { isUuid } from "@/lib/api/v1/pagination";
import { getCurrentAccount, requireRole, toErrorResponse } from "@/lib/auth/account";
import {
  contactVisibilitySql,
  loadNumberAccess,
} from "@/lib/auth/number-access";

const VALID_DEAL_STATUSES = new Set(["open", "won", "lost"]);

export const Route = createFileRoute("/api/deals/")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const ctx = await getCurrentAccount(request);
          const url = new URL(request.url);
          const pipelineId = url.searchParams.get("pipelineId")?.trim() || null;
          const stageId = url.searchParams.get("stageId")?.trim() || null;
          const contactId = url.searchParams.get("contactId")?.trim() || null;
          const status = url.searchParams.get("status")?.trim() || null;

          const filters: SQL[] = [eq(deals.accountId, ctx.accountId)];

          if (pipelineId) {
            if (!isUuid(pipelineId)) {
              return Response.json(
                { error: "Invalid pipelineId" },
                { status: 400 },
              );
            }
            filters.push(eq(deals.pipelineId, pipelineId));
          }
          if (stageId) {
            if (!isUuid(stageId)) {
              return Response.json(
                { error: "Invalid stageId" },
                { status: 400 },
              );
            }
            filters.push(eq(deals.stageId, stageId));
          }
          if (contactId) {
            if (!isUuid(contactId)) {
              return Response.json(
                { error: "Invalid contactId" },
                { status: 400 },
              );
            }
            filters.push(eq(deals.contactId, contactId));
          }
          if (status) {
            if (!VALID_DEAL_STATUSES.has(status)) {
              return Response.json(
                { error: "Invalid status filter" },
                { status: 400 },
              );
            }
            filters.push(eq(deals.status, status));
          }

          // Members see deals they created or whose contact they can see.
          const access = await loadNumberAccess(ctx);
          const visibility = contactVisibilitySql(access, ctx.userId);
          if (visibility) {
            filters.push(or(eq(deals.userId, ctx.userId), visibility) as SQL);
          }

          const rows = await ctx.db
            .select({
              deal: deals,
              contact: contacts,
              stage: pipelineStages,
              assignee: profiles,
            })
            .from(deals)
            .leftJoin(
              contacts,
              and(
                eq(deals.contactId, contacts.id),
                eq(contacts.accountId, ctx.accountId),
              ),
            )
            .leftJoin(pipelineStages, eq(deals.stageId, pipelineStages.id))
            .leftJoin(
              profiles,
              and(
                eq(deals.assignedTo, profiles.id),
                eq(profiles.accountId, ctx.accountId),
              ),
            )
            .where(and(...filters))
            .orderBy(desc(deals.createdAt));

          return Response.json({
            deals: rows.map((r) => ({
              ...serializeDeal(r.deal),
              contact: r.contact ? serializeContact(r.contact) : undefined,
              stage: r.stage ? serializePipelineStage(r.stage) : undefined,
              assignee: r.assignee ? serializeProfile(r.assignee) : undefined,
            })),
          });
        } catch (err) {
          return toErrorResponse(err);
        }
      },

      POST: async ({ request }) => {
        try {
          const ctx = await requireRole(request, "agent");
          const body = (await request.json().catch(() => null)) as Record<
            string,
            unknown
          > | null;

          if (!body || typeof body !== "object" || Array.isArray(body)) {
            return Response.json(
              { error: "Invalid JSON body" },
              { status: 400 },
            );
          }

          const title = typeof body.title === "string" ? body.title.trim() : "";
          const pipelineId =
            typeof body.pipeline_id === "string" ? body.pipeline_id.trim() : "";
          const stageId =
            typeof body.stage_id === "string" ? body.stage_id.trim() : "";

          if (!title) {
            return Response.json(
              { error: "title is required" },
              { status: 400 },
            );
          }
          if (!isUuid(pipelineId) || !isUuid(stageId)) {
            return Response.json(
              { error: "pipeline_id and stage_id must be valid UUIDs" },
              { status: 400 },
            );
          }

          let contactId: string | null = null;
          if (
            body.contact_id !== undefined &&
            body.contact_id !== null &&
            body.contact_id !== ""
          ) {
            if (typeof body.contact_id !== "string" || !isUuid(body.contact_id)) {
              return Response.json(
                { error: "contact_id must be a valid UUID" },
                { status: 400 },
              );
            }
            contactId = body.contact_id;
          }

          let conversationId: string | null = null;
          if (
            body.conversation_id !== undefined &&
            body.conversation_id !== null &&
            body.conversation_id !== ""
          ) {
            if (
              typeof body.conversation_id !== "string" ||
              !isUuid(body.conversation_id)
            ) {
              return Response.json(
                { error: "conversation_id must be a valid UUID" },
                { status: 400 },
              );
            }
            conversationId = body.conversation_id;
          }

          let assignedTo: string | null = null;
          if (
            body.assigned_to !== undefined &&
            body.assigned_to !== null &&
            body.assigned_to !== ""
          ) {
            if (
              typeof body.assigned_to !== "string" ||
              !isUuid(body.assigned_to)
            ) {
              return Response.json(
                { error: "assigned_to must be a valid profile UUID" },
                { status: 400 },
              );
            }
            assignedTo = body.assigned_to;
          }

          const status =
            typeof body.status === "string" ? body.status.trim() : "open";
          if (!VALID_DEAL_STATUSES.has(status)) {
            return Response.json(
              { error: "status must be open, won, or lost" },
              { status: 400 },
            );
          }

          let numericValue = 0;
          if (body.value !== undefined && body.value !== null && body.value !== "") {
            const parsed = Number(body.value);
            if (!Number.isFinite(parsed) || parsed < 0) {
              return Response.json(
                { error: "value must be a non-negative number" },
                { status: 400 },
              );
            }
            numericValue = parsed;
          }

          const currency =
            typeof body.currency === "string" && body.currency.trim()
              ? body.currency.trim().toUpperCase()
              : ctx.account.default_currency;
          const notes =
            typeof body.notes === "string" && body.notes.trim()
              ? body.notes.trim()
              : null;

          let expectedCloseDate: string | null = null;
          if (
            body.expected_close_date !== undefined &&
            body.expected_close_date !== null &&
            body.expected_close_date !== ""
          ) {
            if (
              typeof body.expected_close_date !== "string" ||
              !/^\d{4}-\d{2}-\d{2}$/.test(body.expected_close_date.trim())
            ) {
              return Response.json(
                { error: "expected_close_date must be YYYY-MM-DD" },
                { status: 400 },
              );
            }
            expectedCloseDate = body.expected_close_date.trim();
          }

          // Verify ownership of all referenced entities within ctx.accountId.
          const [[pipelineRow], [stageRow], contactRow, convRow, assigneeRow] =
            await Promise.all([
              ctx.db
                .select({ id: pipelines.id })
                .from(pipelines)
                .where(
                  and(
                    eq(pipelines.id, pipelineId),
                    eq(pipelines.accountId, ctx.accountId),
                  ),
                )
                .limit(1),
              ctx.db
                .select()
                .from(pipelineStages)
                .where(
                  and(
                    eq(pipelineStages.id, stageId),
                    eq(pipelineStages.pipelineId, pipelineId),
                  ),
                )
                .limit(1),
              contactId
                ? ctx.db
                    .select()
                    .from(contacts)
                    .where(
                      and(
                        eq(contacts.id, contactId),
                        eq(contacts.accountId, ctx.accountId),
                        contactVisibilitySql(
                          await loadNumberAccess(ctx),
                          ctx.userId,
                        ),
                      ),
                    )
                    .limit(1)
                    .then((r) => r[0] ?? null)
                : Promise.resolve(null),
              conversationId
                ? ctx.db
                    .select({ id: conversations.id })
                    .from(conversations)
                    .where(
                      and(
                        eq(conversations.id, conversationId),
                        eq(conversations.accountId, ctx.accountId),
                      ),
                    )
                    .limit(1)
                    .then((r) => r[0] ?? null)
                : Promise.resolve(null),
              assignedTo
                ? ctx.db
                    .select()
                    .from(profiles)
                    .where(
                      and(
                        or(
                          eq(profiles.id, assignedTo),
                          eq(profiles.userId, assignedTo),
                        ),
                        eq(profiles.accountId, ctx.accountId),
                      ),
                    )
                    .limit(1)
                    .then((r) => r[0] ?? null)
                : Promise.resolve(null),
            ]);

          if (!pipelineRow) {
            return Response.json(
              { error: "Pipeline not found" },
              { status: 404 },
            );
          }
          if (!stageRow) {
            return Response.json(
              { error: "Stage not found in this pipeline" },
              { status: 400 },
            );
          }
          if (contactId && !contactRow) {
            return Response.json(
              { error: "Contact not found" },
              { status: 404 },
            );
          }
          if (conversationId && !convRow) {
            return Response.json(
              { error: "Conversation not found" },
              { status: 404 },
            );
          }
          if (assignedTo && !assigneeRow) {
            return Response.json(
              { error: "Assignee profile not found in this account" },
              { status: 400 },
            );
          }

          const [created] = await ctx.db
            .insert(deals)
            .values({
              userId: ctx.userId,
              accountId: ctx.accountId,
              pipelineId,
              stageId,
              contactId,
              conversationId,
              assignedTo: assigneeRow ? assigneeRow.id : null,
              title,
              value: numericValue.toFixed(2),
              currency,
              notes,
              expectedCloseDate,
              status,
              closedAt:
                status === "won" || status === "lost" ? new Date() : null,
            })
            .returning();

          return Response.json(
            {
              deal: {
                ...serializeDeal(created),
                contact: contactRow ? serializeContact(contactRow) : undefined,
                stage: serializePipelineStage(stageRow),
                assignee: assigneeRow
                  ? serializeProfile(assigneeRow)
                  : undefined,
              },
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
