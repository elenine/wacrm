import { createFileRoute } from "@tanstack/react-router";
import { getAccountName } from "@/lib/api-keys/store";
import { ok, toApiErrorResponse } from "@/lib/api/v1/respond";
import { requireApiKey } from "@/lib/auth/api-context";

export const Route = createFileRoute("/api/v1/me")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const ctx = await requireApiKey(request);
          const name = await getAccountName(ctx.accountId, ctx.db);
          return ok({
            account: { id: ctx.accountId, name },
            key: { id: ctx.keyId, scopes: ctx.scopes },
          });
        } catch (err) {
          return toApiErrorResponse(err);
        }
      },
    },
  },
});
