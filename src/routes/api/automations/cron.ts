import { timingSafeEqual } from "node:crypto";
import { createFileRoute } from "@tanstack/react-router";
import { runAutomationsCron } from "@/lib/cron/runners";
import { getEnvValue } from "@/lib/env";

export const Route = createFileRoute("/api/automations/cron")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const expected = getEnvValue("AUTOMATION_CRON_SECRET");
        if (!expected) {
          return Response.json(
            { error: "cron not configured" },
            { status: 503 },
          );
        }

        const supplied = request.headers.get("x-cron-secret") ?? "";
        const suppliedBuf = Buffer.from(supplied);
        const expectedBuf = Buffer.from(expected);
        if (
          suppliedBuf.length !== expectedBuf.length ||
          !timingSafeEqual(suppliedBuf, expectedBuf)
        ) {
          return Response.json({ error: "Unauthorized" }, { status: 401 });
        }

        const result = await runAutomationsCron();
        return Response.json(result);
      },
    },
  },
});
