import { createFileRoute } from "@tanstack/react-router";
import { and, eq, inArray } from "drizzle-orm";
import { contactCustomValues, contacts } from "@/db/schema";
import { isUuid } from "@/lib/api/v1/pagination";
import { getCurrentAccount, toErrorResponse } from "@/lib/auth/account";

export const Route = createFileRoute("/api/custom-values/")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const ctx = await getCurrentAccount(request);
          const url = new URL(request.url);
          const rawIds = [
            ...url.searchParams.getAll("contactIds"),
            ...url.searchParams.getAll("contactId"),
          ]
            .flatMap((v) => v.split(","))
            .map((v) => v.trim())
            .filter(Boolean);

          for (const id of rawIds) {
            if (!isUuid(id)) {
              return Response.json(
                { error: "Invalid contactId in query" },
                { status: 400 },
              );
            }
          }

          const uniqueIds = [...new Set(rawIds)];
          if (uniqueIds.length === 0) {
            return Response.json({ values: [] });
          }

          const rows = await ctx.db
            .select({
              id: contactCustomValues.id,
              contact_id: contactCustomValues.contactId,
              custom_field_id: contactCustomValues.customFieldId,
              value: contactCustomValues.value,
            })
            .from(contactCustomValues)
            .innerJoin(
              contacts,
              and(
                eq(contactCustomValues.contactId, contacts.id),
                eq(contacts.accountId, ctx.accountId),
              ),
            )
            .where(inArray(contactCustomValues.contactId, uniqueIds));

          return Response.json({ values: rows });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
