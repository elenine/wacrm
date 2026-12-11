import { and, eq } from "drizzle-orm";
import { createFileRoute } from "@tanstack/react-router";
import { contacts } from "@/db/schema";
import {
  ContactError,
  getContactById,
  resolveAuditUserId,
  setContactTags,
} from "@/lib/api/v1/contacts";
import { isUuid } from "@/lib/api/v1/pagination";
import { fail, ok, toApiErrorResponse } from "@/lib/api/v1/respond";
import { requireApiKey } from "@/lib/auth/api-context";

export const Route = createFileRoute("/api/v1/contacts/$id")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const ctx = await requireApiKey(request, "contacts:read");
          if (!isUuid(params.id)) {
            return fail("not_found", "Contact not found", 404);
          }
          const contact = await getContactById(
            ctx.db,
            ctx.accountId,
            params.id,
          );
          if (!contact) return fail("not_found", "Contact not found", 404);
          return ok(contact);
        } catch (err) {
          return toApiErrorResponse(err);
        }
      },

      PATCH: async ({ request, params }) => {
        try {
          const ctx = await requireApiKey(request, "contacts:write");
          const { id } = params;
          if (!isUuid(id)) {
            return fail("not_found", "Contact not found", 404);
          }

          const body = (await request.json().catch(() => null)) as Record<
            string,
            unknown
          > | null;
          if (!body || typeof body !== "object") {
            return fail(
              "bad_request",
              "Request body must be a JSON object",
              400,
            );
          }

          const existing = await getContactById(ctx.db, ctx.accountId, id);
          if (!existing) return fail("not_found", "Contact not found", 404);

          const updates: Partial<typeof contacts.$inferInsert> = {};
          let hasScalarUpdates = false;
          for (const field of ["name", "email", "company"] as const) {
            if (!(field in body)) continue;
            const value = body[field];
            if (value === null || typeof value === "string") {
              updates[field] = value;
              hasScalarUpdates = true;
            } else {
              return fail(
                "bad_request",
                `'${field}' must be a string or null`,
                400,
              );
            }
          }

          if (hasScalarUpdates) {
            updates.updatedAt = new Date();
            await ctx.db
              .update(contacts)
              .set(updates)
              .where(
                and(eq(contacts.id, id), eq(contacts.accountId, ctx.accountId)),
              );
          }

          if (Array.isArray(body.tags)) {
            const auditUserId = await resolveAuditUserId(ctx.db, ctx.accountId);
            await setContactTags(
              ctx.db,
              ctx.accountId,
              auditUserId,
              id,
              body.tags.filter((t): t is string => typeof t === "string"),
            );
          }

          const contact = await getContactById(ctx.db, ctx.accountId, id);
          return ok(contact);
        } catch (err) {
          if (err instanceof ContactError) {
            return fail(
              err.status === 400 ? "bad_request" : "internal",
              err.message,
              err.status,
            );
          }
          return toApiErrorResponse(err);
        }
      },
    },
  },
});
