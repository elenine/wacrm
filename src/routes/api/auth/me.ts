import { createFileRoute } from "@tanstack/react-router";
import { getCurrentAccount, toErrorResponse } from "@/lib/auth/account";

export const Route = createFileRoute("/api/auth/me")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const ctx = await getCurrentAccount(request);
          return Response.json({
            user: ctx.user,
            profile: ctx.profile,
            account: ctx.account,
          });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
