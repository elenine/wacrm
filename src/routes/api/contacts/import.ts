import { createFileRoute } from "@tanstack/react-router";
import { eq } from "drizzle-orm";
import { contacts } from "@/db/schema";
import { requireRole, toErrorResponse } from "@/lib/auth/account";
import { hasMinRole } from "@/lib/auth/roles";
import {
  dedupeByPhone,
  isUniqueViolation,
  normalizeKey,
} from "@/lib/contacts/dedupe";
import {
  parseContactCsv,
  type ParsedContactRow,
} from "@/lib/contacts/parse-contact-csv";
import {
  assignImportedContactTags,
  resolveImportTagIds,
  type ContactTagAssignment,
} from "@/lib/contacts/resolve-import-tags";

const MAX_IMPORT_ROWS = 5000;
const CHUNK_SIZE = 50;

function sanitizeParsedRows(rawRows: unknown[]): ParsedContactRow[] {
  const rows: ParsedContactRow[] = [];
  for (const item of rawRows) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const phone = typeof rec.phone === "string" ? rec.phone.trim() : "";
    const name = typeof rec.name === "string" ? rec.name.trim() : "";
    const email = typeof rec.email === "string" ? rec.email.trim() : "";
    const company = typeof rec.company === "string" ? rec.company.trim() : "";
    const tagNames = Array.isArray(rec.tagNames)
      ? rec.tagNames
          .filter((t): t is string => typeof t === "string")
          .map((t) => t.trim())
          .filter(Boolean)
      : [];
    rows.push({ phone, name, email, company, tagNames });
  }
  return rows;
}

export const Route = createFileRoute("/api/contacts/import")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const ctx = await requireRole(request, "agent");
          const body = (await request.json().catch(() => null)) as {
            rows?: unknown;
            csv?: unknown;
          } | null;

          if (!body || typeof body !== "object") {
            return Response.json(
              { error: "Invalid JSON body" },
              { status: 400 },
            );
          }

          let parsedRows: ParsedContactRow[];
          if (typeof body.csv === "string") {
            parsedRows = parseContactCsv(body.csv).rows;
          } else if (Array.isArray(body.rows)) {
            parsedRows = sanitizeParsedRows(body.rows);
          } else {
            return Response.json(
              { error: "Provide either rows array or csv string" },
              { status: 400 },
            );
          }

          if (parsedRows.length === 0) {
            return Response.json(
              { error: "No valid contact rows to import" },
              { status: 400 },
            );
          }

          if (parsedRows.length > MAX_IMPORT_ROWS) {
            return Response.json(
              { error: `Maximum ${MAX_IMPORT_ROWS} rows per import` },
              { status: 400 },
            );
          }

          let imported = 0;
          let skipped = 0;
          let failed = 0;
          const failedDetails: {
            phone: string;
            name?: string;
            reason: string;
          }[] = [];

          const {
            unique,
            duplicates: inFileDupes,
            invalid: invalidPhone,
          } = dedupeByPhone(parsedRows);
          skipped += inFileDupes;

          const existingRows = await ctx.db
            .select({ phoneNormalized: contacts.phoneNormalized })
            .from(contacts)
            .where(eq(contacts.accountId, ctx.accountId));

          const existing = new Set(
            existingRows
              .map((r) => r.phoneNormalized)
              .filter((p): p is string => Boolean(p)),
          );

          const toInsert = unique.filter((row) => {
            if (existing.has(normalizeKey(row.phone))) {
              skipped++;
              return false;
            }
            return true;
          });

          const allTagNames = toInsert.flatMap((row) => row.tagNames);
          let tagIdByKey = new Map<string, string>();
          let skippedNames: string[] = [];
          if (allTagNames.length > 0) {
            ({ tagIdByKey, skippedNames } = await resolveImportTagIds(ctx.db, {
              accountId: ctx.accountId,
              userId: ctx.userId,
              tagNames: allTagNames,
              canCreateTags: hasMinRole(ctx.role, "admin"),
            }));
          }

          const tagAssignments: ContactTagAssignment[] = [];

          for (let i = 0; i < toInsert.length; i += CHUNK_SIZE) {
            const chunk = toInsert.slice(i, i + CHUNK_SIZE);
            const rows = chunk.map((row) => ({
              userId: ctx.userId,
              accountId: ctx.accountId,
              phone: row.phone,
              name: row.name || null,
              email: row.email || null,
              company: row.company || null,
            }));

            try {
              const inserted = await ctx.db
                .insert(contacts)
                .values(rows)
                .returning({ id: contacts.id });

              imported += inserted.length;
              for (let j = 0; j < inserted.length; j++) {
                const source = chunk[j];
                if (!source || source.tagNames.length === 0) continue;
                tagAssignments.push({
                  contactId: inserted[j].id,
                  tagNames: source.tagNames,
                });
              }
            } catch {
              // Retry individually so one bad or duplicate row doesn't fail the chunk.
              for (let j = 0; j < rows.length; j++) {
                const row = rows[j];
                const source = chunk[j];
                try {
                  const [singleData] = await ctx.db
                    .insert(contacts)
                    .values(row)
                    .returning({ id: contacts.id });

                  if (singleData) {
                    imported++;
                    if (source.tagNames.length > 0) {
                      tagAssignments.push({
                        contactId: singleData.id,
                        tagNames: source.tagNames,
                      });
                    }
                  }
                } catch (singleErr) {
                  if (isUniqueViolation(singleErr)) {
                    skipped++;
                  } else {
                    failed++;
                    failedDetails.push({
                      phone: row.phone,
                      name: row.name ?? undefined,
                      reason:
                        singleErr instanceof Error
                          ? singleErr.message
                          : "Unknown database error",
                    });
                  }
                }
              }
            }
          }

          let tagsAssigned = 0;
          let tagsError = false;
          if (tagAssignments.length > 0) {
            try {
              tagsAssigned = await assignImportedContactTags(
                ctx.db,
                tagAssignments,
                tagIdByKey,
              );
            } catch (err) {
              console.error("[contacts/import] tag assignment failed:", err);
              tagsError = true;
            }
          }

          return Response.json({
            imported,
            skipped,
            invalidPhone,
            failed,
            failedDetails,
            tagsAssigned,
            tagsError,
            skippedTagNames: skippedNames,
          });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
