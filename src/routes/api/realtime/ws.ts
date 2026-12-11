import { createFileRoute } from "@tanstack/react-router";
import { getCurrentAccount, toErrorResponse } from "@/lib/auth/account";
import { getRealtimeHubNamespace } from "@/lib/env";

export const Route = createFileRoute("/api/realtime/ws")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const ctx = await getCurrentAccount(request);

          if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
            return new Response("Expected WebSocket upgrade", { status: 426 });
          }

          const ns = getRealtimeHubNamespace();
          if (!ns) {
            return Response.json(
              { error: "Realtime hub is not configured" },
              { status: 503 },
            );
          }

          const stub = ns.getByName(ctx.accountId);
          const headers = new Headers(request.headers);
          headers.set("x-wacrm-user-id", ctx.userId);
          headers.set("x-wacrm-account-id", ctx.accountId);

          return await stub.fetch(new Request(request, { headers }));
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
