import { createFileRoute } from "@tanstack/react-router";
import { getCurrentAccount, toErrorResponse } from "@/lib/auth/account";
import { listFlowTemplates } from "@/lib/flows/templates";

export const Route = createFileRoute("/api/flows/templates")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          await getCurrentAccount(request);
          const templates = listFlowTemplates().map((tpl) => ({
            slug: tpl.slug,
            name: tpl.name,
            description: tpl.description,
            icon: tpl.icon,
            trigger_type: tpl.trigger_type,
            node_count: tpl.nodes.length,
          }));
          return Response.json({ templates });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
