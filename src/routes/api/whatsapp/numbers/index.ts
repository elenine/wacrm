import { createFileRoute } from "@tanstack/react-router";
import { getCurrentAccount, toErrorResponse } from "@/lib/auth/account";
import { listNumberSummaries } from "@/lib/numbers/summary";

// Numbers the caller may see (sidebar switcher, "Send from", "Runs on"…).
export const Route = createFileRoute("/api/whatsapp/numbers/")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const ctx = await getCurrentAccount(request);
          const numbers = await listNumberSummaries(ctx, { withUnread: true });
          return Response.json({ numbers });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
