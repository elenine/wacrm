import { createFileRoute } from "@tanstack/react-router";
import { getCurrentAccount, toErrorResponse } from "@/lib/auth/account";
import {
  buildClearSessionCookies,
  revokeAllUserSessions,
} from "@/lib/auth/session";
import { getRequestScope } from "@/lib/runtime-context";

export const Route = createFileRoute("/api/auth/logout-all")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const ctx = await getCurrentAccount(request);
          await revokeAllUserSessions(ctx.db, ctx.userId);
          const cookies = buildClearSessionCookies(request);
          const headers = new Headers();
          if (!getRequestScope()) {
            for (const cookie of cookies) {
              headers.append("Set-Cookie", cookie);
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
