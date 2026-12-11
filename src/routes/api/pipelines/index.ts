import { createFileRoute } from "@tanstack/react-router";
import { asc, eq, inArray } from "drizzle-orm";
import { pipelines, pipelineStages } from "@/db/schema";
import { serializePipeline, serializePipelineStage } from "@/db/serializers";
import { getCurrentAccount, requireRole, toErrorResponse } from "@/lib/auth/account";

const DEFAULT_STAGES = [
  { name: "New Lead", color: "#3b82f6", position: 0 },
  { name: "Qualified", color: "#eab308", position: 1 },
  { name: "Proposal Sent", color: "#f97316", position: 2 },
  { name: "Negotiation", color: "#8b5cf6", position: 3 },
  { name: "Won", color: "#22c55e", position: 4 },
] as const;

const DEFAULT_STAGE_COLOR = "#3b82f6";

export const Route = createFileRoute("/api/pipelines/")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const ctx = await getCurrentAccount(request);

          const pipelineRows = await ctx.db
            .select()
            .from(pipelines)
            .where(eq(pipelines.accountId, ctx.accountId))
            .orderBy(asc(pipelines.createdAt));

          const pipelineIds = pipelineRows.map((p) => p.id);
          const stageRows =
            pipelineIds.length > 0
              ? await ctx.db
                  .select()
                  .from(pipelineStages)
                  .where(inArray(pipelineStages.pipelineId, pipelineIds))
                  .orderBy(
                    asc(pipelineStages.position),
                    asc(pipelineStages.createdAt),
                  )
              : [];

          const stagesByPipeline = new Map<
            string,
            ReturnType<typeof serializePipelineStage>[]
          >();
          for (const stage of stageRows) {
            const list = stagesByPipeline.get(stage.pipelineId) ?? [];
            list.push(serializePipelineStage(stage));
            stagesByPipeline.set(stage.pipelineId, list);
          }

          return Response.json({
            pipelines: pipelineRows.map((p) => ({
              ...serializePipeline(p),
              stages: stagesByPipeline.get(p.id) ?? [],
            })),
          });
        } catch (err) {
          return toErrorResponse(err);
        }
      },

      POST: async ({ request }) => {
        try {
          const ctx = await requireRole(request, "admin");
          const body = (await request.json().catch(() => null)) as {
            name?: unknown;
            stages?: unknown;
          } | null;

          if (!body || typeof body !== "object") {
            return Response.json(
              { error: "Invalid JSON body" },
              { status: 400 },
            );
          }

          const name = typeof body.name === "string" ? body.name.trim() : "";
          if (!name) {
            return Response.json(
              { error: "Pipeline name is required" },
              { status: 400 },
            );
          }

          let stageInputs: Array<{
            name: string;
            color: string;
            position: number;
          }>;

          if (body.stages !== undefined) {
            if (!Array.isArray(body.stages) || body.stages.length === 0) {
              return Response.json(
                { error: "stages must be a non-empty array when provided" },
                { status: 400 },
              );
            }
            stageInputs = [];
            for (let i = 0; i < body.stages.length; i++) {
              const raw = body.stages[i];
              if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
                return Response.json(
                  { error: "Each stage must be an object" },
                  { status: 400 },
                );
              }
              const s = raw as {
                name?: unknown;
                color?: unknown;
                position?: unknown;
              };
              const sName =
                typeof s.name === "string" ? s.name.trim() : "";
              if (!sName) {
                return Response.json(
                  { error: "Each stage must have a non-empty name" },
                  { status: 400 },
                );
              }
              const sColor =
                typeof s.color === "string" && s.color.trim()
                  ? s.color.trim()
                  : DEFAULT_STAGE_COLOR;
              const sPos =
                typeof s.position === "number" && Number.isInteger(s.position)
                  ? s.position
                  : i;
              stageInputs.push({ name: sName, color: sColor, position: sPos });
            }
          } else {
            stageInputs = DEFAULT_STAGES.map((s) => ({ ...s }));
          }

          const result = await ctx.db.transaction(async (tx) => {
            const [pipeline] = await tx
              .insert(pipelines)
              .values({
                userId: ctx.userId,
                accountId: ctx.accountId,
                name,
              })
              .returning();

            const createdStages = await tx
              .insert(pipelineStages)
              .values(
                stageInputs.map((s, idx) => ({
                  pipelineId: pipeline.id,
                  name: s.name,
                  color: s.color,
                  position: s.position ?? idx,
                })),
              )
              .returning();

            return { pipeline, stages: createdStages };
          });

          return Response.json(
            {
              pipeline: {
                ...serializePipeline(result.pipeline),
                stages: result.stages
                  .slice()
                  .sort((a, b) => a.position - b.position)
                  .map(serializePipelineStage),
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
