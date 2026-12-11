import { createFileRoute } from "@tanstack/react-router";
import { listAccountMembers } from "@/lib/account/members";
import { getCurrentAccount, toErrorResponse } from "@/lib/auth/account";
import { canManageMembers } from "@/lib/auth/roles";

export const Route = createFileRoute("/api/account/members/")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const ctx = await getCurrentAccount(request);
          const members = await listAccountMembers(
            ctx.db,
            ctx.accountId,
            canManageMembers(ctx.role),
          );
          return Response.json({ members });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
