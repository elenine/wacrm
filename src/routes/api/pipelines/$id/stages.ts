import { createFileRoute } from "@tanstack/react-router";
import { and, asc, eq, inArray } from "drizzle-orm";
import { deals, pipelines, pipelineStages } from "@/db/schema";
import { serializePipelineStage } from "@/db/serializers";
import { DbServiceError } from "@/db/services/errors";
import { isUuid } from "@/lib/api/v1/pagination";
import { getCurrentAccount, requireRole, toErrorResponse } from "@/lib/auth/account";

const DEFAULT_STAGE_COLOR = "#3b82f6";

export const Route = createFileRoute("/api/pipelines/$id/stages")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const ctx = await getCurrentAccount(request);
          if (!isUuid(params.id)) {
            return Response.json(
              { error: "Invalid pipeline id" },
              { status: 400 },
            );
          }

          const [pipeline] = await ctx.db
            .select({ id: pipelines.id })
            .from(pipelines)
            .where(
              and(
                eq(pipelines.id, params.id),
                eq(pipelines.accountId, ctx.accountId),
              ),
            )
            .limit(1);

          if (!pipeline) {
            return Response.json(
              { error: "Pipeline not found" },
              { status: 404 },
            );
          }

          const rows = await ctx.db
            .select()
            .from(pipelineStages)
            .where(eq(pipelineStages.pipelineId, params.id))
            .orderBy(
              asc(pipelineStages.position),
              asc(pipelineStages.createdAt),
            );

          return Response.json({
            stages: rows.map(serializePipelineStage),
          });
        } catch (err) {
          return toErrorResponse(err);
        }
      },

      PUT: async ({ request, params }) => {
        try {
          const ctx = await requireRole(request, "admin");
          if (!isUuid(params.id)) {
            return Response.json(
              { error: "Invalid pipeline id" },
              { status: 400 },
            );
          }

          const body = (await request.json().catch(() => null)) as {
            stages?: unknown;
          } | null;

          if (!body || !Array.isArray(body.stages)) {
            return Response.json(
              { error: "stages array is required" },
              { status: 400 },
            );
          }

          const incomingStages: Array<{
            id?: string;
            name: string;
            color: string;
          }> = [];
          const seenIds = new Set<string>();

          for (const raw of body.stages) {
            if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
              return Response.json(
                { error: "Each stage must be an object" },
                { status: 400 },
              );
            }
            const item = raw as {
              id?: unknown;
              name?: unknown;
              color?: unknown;
            };
            const name =
              typeof item.name === "string" ? item.name.trim() : "";
            if (!name) {
              return Response.json(
                { error: "Each stage must have a non-empty name" },
                { status: 400 },
              );
            }
            const color =
              typeof item.color === "string" && item.color.trim()
                ? item.color.trim()
                : DEFAULT_STAGE_COLOR;

            let id: string | undefined;
            if (item.id !== undefined && item.id !== null && item.id !== "") {
              if (typeof item.id !== "string" || !isUuid(item.id)) {
                return Response.json(
                  { error: "Each stage id must be a valid UUID" },
                  { status: 400 },
                );
              }
              if (seenIds.has(item.id)) {
                return Response.json(
                  { error: "Duplicate stage id in payload" },
                  { status: 400 },
                );
              }
              seenIds.add(item.id);
              id = item.id;
            }
            incomingStages.push({ id, name, color });
          }

          const finalStages = await ctx.db.transaction(async (tx) => {
            const [pipeline] = await tx
              .select({ id: pipelines.id })
              .from(pipelines)
              .where(
                and(
                  eq(pipelines.id, params.id),
                  eq(pipelines.accountId, ctx.accountId),
                ),
              )
              .for("update");

            if (!pipeline) {
              throw new DbServiceError(404, "not_found", "Pipeline not found");
            }

            const existingRows = await tx
              .select({ id: pipelineStages.id })
              .from(pipelineStages)
              .where(eq(pipelineStages.pipelineId, params.id));

            const existingIds = new Set(existingRows.map((r) => r.id));

            for (const stage of incomingStages) {
              if (stage.id && !existingIds.has(stage.id)) {
                throw new DbServiceError(
                  400,
                  "invalid_stage",
                  "Stage does not belong to this pipeline",
                );
              }
            }

            const keptIds = new Set(
              incomingStages
                .map((s) => s.id)
                .filter((id): id is string => Boolean(id)),
            );
            const toDeleteIds = [...existingIds].filter(
              (id) => !keptIds.has(id),
            );

            if (toDeleteIds.length > 0) {
              const [blockingDeal] = await tx
                .select({ id: deals.id })
                .from(deals)
                .where(
                  and(
                    eq(deals.accountId, ctx.accountId),
                    eq(deals.pipelineId, params.id),
                    inArray(deals.stageId, toDeleteIds),
                  ),
                )
                .limit(1);

              if (blockingDeal) {
                throw new DbServiceError(
                  409,
                  "stage_has_deals",
                  "Move or delete deals in a stage before removing it",
                );
              }

              await tx
                .delete(pipelineStages)
                .where(
                  and(
                    eq(pipelineStages.pipelineId, params.id),
                    inArray(pipelineStages.id, toDeleteIds),
                  ),
                );
            }

            for (let index = 0; index < incomingStages.length; index++) {
              const stage = incomingStages[index];
              if (stage.id) {
                await tx
                  .update(pipelineStages)
                  .set({
                    name: stage.name,
                    color: stage.color,
                    position: index,
                  })
                  .where(
                    and(
                      eq(pipelineStages.id, stage.id),
                      eq(pipelineStages.pipelineId, params.id),
                    ),
                  );
              } else {
                await tx.insert(pipelineStages).values({
                  pipelineId: params.id,
                  name: stage.name,
                  color: stage.color,
                  position: index,
                });
              }
            }

            return tx
              .select()
              .from(pipelineStages)
              .where(eq(pipelineStages.pipelineId, params.id))
              .orderBy(
                asc(pipelineStages.position),
                asc(pipelineStages.createdAt),
              );
          });

          return Response.json({
            stages: finalStages.map(serializePipelineStage),
          });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
