import { createFileRoute } from "@tanstack/react-router";
import { and, eq, or } from "drizzle-orm";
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
import { requireRole, toErrorResponse } from "@/lib/auth/account";
import { assertDealVisible } from "@/lib/auth/number-access";

const VALID_DEAL_STATUSES = new Set(["open", "won", "lost"]);

export const Route = createFileRoute("/api/deals/$id")({
  server: {
    handlers: {
      PATCH: async ({ request, params }) => {
        try {
          const ctx = await requireRole(request, "agent");
          await assertDealVisible(ctx, params.id);
          if (!isUuid(params.id)) {
            return Response.json(
              { error: "Invalid deal id" },
              { status: 400 },
            );
          }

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

          const [existing] = await ctx.db
            .select()
            .from(deals)
            .where(
              and(eq(deals.id, params.id), eq(deals.accountId, ctx.accountId)),
            )
            .limit(1);

          if (!existing) {
            return Response.json({ error: "Deal not found" }, { status: 404 });
          }

          const patch: Partial<typeof deals.$inferInsert> = {};
          let targetPipelineId = existing.pipelineId;

          if ("pipeline_id" in body) {
            if (
              typeof body.pipeline_id !== "string" ||
              !isUuid(body.pipeline_id)
            ) {
              return Response.json(
                { error: "pipeline_id must be a valid UUID" },
                { status: 400 },
              );
            }
            const [pipelineRow] = await ctx.db
              .select({ id: pipelines.id })
              .from(pipelines)
              .where(
                and(
                  eq(pipelines.id, body.pipeline_id),
                  eq(pipelines.accountId, ctx.accountId),
                ),
              )
              .limit(1);
            if (!pipelineRow) {
              return Response.json(
                { error: "Pipeline not found" },
                { status: 404 },
              );
            }
            targetPipelineId = body.pipeline_id;
            patch.pipelineId = body.pipeline_id;
          }

          if ("stage_id" in body || "pipeline_id" in body) {
            const nextStageId =
              "stage_id" in body ? body.stage_id : existing.stageId;
            if (typeof nextStageId !== "string" || !isUuid(nextStageId)) {
              return Response.json(
                { error: "stage_id must be a valid UUID" },
                { status: 400 },
              );
            }
            const [stageRow] = await ctx.db
              .select({ id: pipelineStages.id })
              .from(pipelineStages)
              .where(
                and(
                  eq(pipelineStages.id, nextStageId),
                  eq(pipelineStages.pipelineId, targetPipelineId),
                ),
              )
              .limit(1);
            if (!stageRow) {
              return Response.json(
                { error: "Stage not found in target pipeline" },
                { status: 400 },
              );
            }
            patch.stageId = nextStageId;
          }

          if ("contact_id" in body) {
            if (body.contact_id === null || body.contact_id === "") {
              patch.contactId = null;
            } else if (
              typeof body.contact_id === "string" &&
              isUuid(body.contact_id)
            ) {
              const [contactRow] = await ctx.db
                .select({ id: contacts.id })
                .from(contacts)
                .where(
                  and(
                    eq(contacts.id, body.contact_id),
                    eq(contacts.accountId, ctx.accountId),
                  ),
                )
                .limit(1);
              if (!contactRow) {
                return Response.json(
                  { error: "Contact not found" },
                  { status: 404 },
                );
              }
              patch.contactId = body.contact_id;
            } else {
              return Response.json(
                { error: "contact_id must be a valid UUID or null" },
                { status: 400 },
              );
            }
          }

          if ("conversation_id" in body) {
            if (body.conversation_id === null || body.conversation_id === "") {
              patch.conversationId = null;
            } else if (
              typeof body.conversation_id === "string" &&
              isUuid(body.conversation_id)
            ) {
              const [convRow] = await ctx.db
                .select({ id: conversations.id })
                .from(conversations)
                .where(
                  and(
                    eq(conversations.id, body.conversation_id),
                    eq(conversations.accountId, ctx.accountId),
                  ),
                )
                .limit(1);
              if (!convRow) {
                return Response.json(
                  { error: "Conversation not found" },
                  { status: 404 },
                );
              }
              patch.conversationId = body.conversation_id;
            } else {
              return Response.json(
                { error: "conversation_id must be a valid UUID or null" },
                { status: 400 },
              );
            }
          }

          if ("assigned_to" in body) {
            if (body.assigned_to === null || body.assigned_to === "") {
              patch.assignedTo = null;
            } else if (
              typeof body.assigned_to === "string" &&
              isUuid(body.assigned_to)
            ) {
              const [profileRow] = await ctx.db
                .select({ id: profiles.id })
                .from(profiles)
                .where(
                  and(
                    or(
                      eq(profiles.id, body.assigned_to),
                      eq(profiles.userId, body.assigned_to),
                    ),
                    eq(profiles.accountId, ctx.accountId),
                  ),
                )
                .limit(1);
              if (!profileRow) {
                return Response.json(
                  { error: "Assignee profile not found in this account" },
                  { status: 400 },
                );
              }
              patch.assignedTo = profileRow.id;
            } else {
              return Response.json(
                { error: "assigned_to must be a valid profile UUID or null" },
                { status: 400 },
              );
            }
          }

          if ("title" in body) {
            const title =
              typeof body.title === "string" ? body.title.trim() : "";
            if (!title) {
              return Response.json(
                { error: "title cannot be empty" },
                { status: 400 },
              );
            }
            patch.title = title;
          }

          if ("value" in body) {
            const parsed = Number(body.value);
            if (!Number.isFinite(parsed) || parsed < 0) {
              return Response.json(
                { error: "value must be a non-negative number" },
                { status: 400 },
              );
            }
            patch.value = parsed.toFixed(2);
          }

          if ("currency" in body) {
            if (typeof body.currency !== "string" || !body.currency.trim()) {
              return Response.json(
                { error: "currency must be a non-empty string" },
                { status: 400 },
              );
            }
            patch.currency = body.currency.trim().toUpperCase();
          }

          if ("notes" in body) {
            if (body.notes !== null && typeof body.notes !== "string") {
              return Response.json(
                { error: "notes must be a string or null" },
                { status: 400 },
              );
            }
            patch.notes = body.notes?.trim() || null;
          }

          if ("expected_close_date" in body) {
            if (
              body.expected_close_date === null ||
              body.expected_close_date === ""
            ) {
              patch.expectedCloseDate = null;
            } else if (
              typeof body.expected_close_date === "string" &&
              /^\d{4}-\d{2}-\d{2}$/.test(body.expected_close_date.trim())
            ) {
              patch.expectedCloseDate = body.expected_close_date.trim();
            } else {
              return Response.json(
                { error: "expected_close_date must be YYYY-MM-DD or null" },
                { status: 400 },
              );
            }
          }

          if ("status" in body) {
            if (
              typeof body.status !== "string" ||
              !VALID_DEAL_STATUSES.has(body.status)
            ) {
              return Response.json(
                { error: "status must be open, won, or lost" },
                { status: 400 },
              );
            }
            patch.status = body.status;
            if (body.status === "open") {
              patch.closedAt = null;
            } else if (existing.status === "open" || !existing.closedAt) {
              patch.closedAt = new Date();
            }
          }

          if (Object.keys(patch).length > 0) {
            await ctx.db
              .update(deals)
              .set({ ...patch, updatedAt: new Date() })
              .where(
                and(
                  eq(deals.id, params.id),
                  eq(deals.accountId, ctx.accountId),
                ),
              );
          }

          const [row] = await ctx.db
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
            .where(
              and(eq(deals.id, params.id), eq(deals.accountId, ctx.accountId)),
            )
            .limit(1);

          if (!row) {
            return Response.json({ error: "Deal not found" }, { status: 404 });
          }

          return Response.json({
            deal: {
              ...serializeDeal(row.deal),
              contact: row.contact ? serializeContact(row.contact) : undefined,
              stage: row.stage ? serializePipelineStage(row.stage) : undefined,
              assignee: row.assignee ? serializeProfile(row.assignee) : undefined,
            },
          });
        } catch (err) {
          return toErrorResponse(err);
        }
      },

      DELETE: async ({ request, params }) => {
        try {
          const ctx = await requireRole(request, "agent");
          await assertDealVisible(ctx, params.id);
          if (!isUuid(params.id)) {
            return Response.json(
              { error: "Invalid deal id" },
              { status: 400 },
            );
          }

          const deleted = await ctx.db
            .delete(deals)
            .where(
              and(eq(deals.id, params.id), eq(deals.accountId, ctx.accountId)),
            )
            .returning({ id: deals.id });

          if (deleted.length === 0) {
            return Response.json({ error: "Deal not found" }, { status: 404 });
          }

          return Response.json({ ok: true });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
