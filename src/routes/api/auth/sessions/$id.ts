import { createFileRoute } from "@tanstack/react-router";
import { isUuid } from "@/lib/api/v1/pagination";
import { getCurrentAccount, toErrorResponse } from "@/lib/auth/account";
import { buildClearSessionCookies, revokeSession } from "@/lib/auth/session";
import { getRequestScope } from "@/lib/runtime-context";

export const Route = createFileRoute("/api/auth/sessions/$id")({
  server: {
    handlers: {
      DELETE: async ({ request, params }) => {
        try {
          const ctx = await getCurrentAccount(request);
          if (!isUuid(params.id)) {
            return Response.json(
              { error: "Session not found" },
              { status: 404 },
            );
          }

          const revoked = await revokeSession(ctx.db, params.id, ctx.userId);
          if (!revoked) {
            return Response.json(
              { error: "Session not found" },
              { status: 404 },
            );
          }

          const headers = new Headers();
          if (params.id === ctx.sessionId) {
            const cookies = buildClearSessionCookies(request);
            if (!getRequestScope()) {
              for (const cookie of cookies) {
                headers.append("Set-Cookie", cookie);
              }
            }
          }

          return Response.json({ success: true }, { headers });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
