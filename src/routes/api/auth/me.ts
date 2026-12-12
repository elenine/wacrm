import { createFileRoute } from "@tanstack/react-router";
import { getCurrentAccount, toErrorResponse } from "@/lib/auth/account";
import { listNumberSummaries } from "@/lib/numbers/summary";

export const Route = createFileRoute("/api/auth/me")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const ctx = await getCurrentAccount(request);
          // Numbers this user can see + their role on each (sidebar switcher).
          const numbers = await listNumberSummaries(ctx);
          const workspaceRole =
            ctx.role === "owner" || ctx.role === "admin" ? ctx.role : "member";
          return Response.json({
            user: ctx.user,
            profile: ctx.profile,
            account: ctx.account,
            workspace_role: workspaceRole,
            numbers,
          });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
