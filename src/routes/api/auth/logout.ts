import { createFileRoute } from "@tanstack/react-router";
import { getDb } from "@/db";
import { toErrorResponse } from "@/lib/auth/account";
import {
  buildClearSessionCookies,
  resolveSession,
  revokeSession,
} from "@/lib/auth/session";
import { getRequestScope } from "@/lib/runtime-context";

export const Route = createFileRoute("/api/auth/logout")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const db = getDb();
          const session = await resolveSession(request, db);
          if (session) {
            await revokeSession(db, session.sessionId, session.userId);
          }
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
