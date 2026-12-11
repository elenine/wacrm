import handler, { createServerEntry } from "@tanstack/react-start/server-entry";
import { runAutomationsCron, runFlowsCron } from "@/lib/cron/runners";
import {
  drainRequestScope,
  runWithRequestContext,
  type WorkerEnvLike,
} from "@/lib/runtime-context";
import { runAuthGuard } from "@/lib/server/auth-guard";
import { applyResponseHeaders } from "@/lib/server/headers";

export { AccountRealtimeHub } from "@/lib/realtime/hub";

const startEntry = createServerEntry({
  async fetch(request) {
    return handler.fetch(request);
  },
});

export default {
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<Response> {
    const pathname = new URL(request.url).pathname;

    const { result: response, scope } = await runWithRequestContext(
      { env: env as unknown as WorkerEnvLike, ctx },
      async () => {
        try {
          const guarded = await runAuthGuard(request);
          if (guarded) {
            return guarded;
          }
          return await startEntry.fetch(request);
        } catch (error) {
          console.error(
            JSON.stringify({
              level: "error",
              message: "unhandled worker fetch error",
              path: pathname,
              error: error instanceof Error ? error.message : String(error),
            }),
          );
          return Response.json(
            { error: "Internal server error" },
            { status: 500 },
          );
        }
      },
    );

    try {
      return applyResponseHeaders(pathname, response, {
        r2PublicUrl:
          (typeof scope.env.R2_PUBLIC_URL === "string"
            ? scope.env.R2_PUBLIC_URL
            : undefined) ?? env.R2_PUBLIC_URL,
        cookies: scope.pendingCookies,
      });
    } finally {
      drainRequestScope(scope);
    }
  },

  async scheduled(
    controller: ScheduledController,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<void> {
    const { scope } = await runWithRequestContext(
      { env: env as unknown as WorkerEnvLike, ctx },
      async () => {
        const [automationsResult, flowsResult] = await Promise.allSettled([
          runAutomationsCron(),
          runFlowsCron(),
        ]);

        console.log(
          JSON.stringify({
            level: "info",
            message: "cron trigger executed",
            cron: controller.cron,
            scheduledTime: new Date(controller.scheduledTime).toISOString(),
            automations:
              automationsResult.status === "fulfilled"
                ? automationsResult.value
                : { error: String(automationsResult.reason) },
            flows:
              flowsResult.status === "fulfilled"
                ? flowsResult.value
                : { error: String(flowsResult.reason) },
          }),
        );
      },
    );

    drainRequestScope(scope);
  },
} satisfies ExportedHandler<Env>;
