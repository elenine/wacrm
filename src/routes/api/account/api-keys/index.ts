import { desc, eq } from "drizzle-orm";
import { createFileRoute } from "@tanstack/react-router";
import { apiKeys } from "@/db/schema";
import { serializeApiKey } from "@/db/serializers";
import { generateApiKey } from "@/lib/api-keys/keys";
import { normalizeScopes } from "@/lib/api-keys/scopes";
import {
  getCurrentAccount,
  requireRole,
  toErrorResponse,
} from "@/lib/auth/account";
import { getT } from "@/lib/i18n/translate";
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from "@/lib/rate-limit";

const t = getT("Api");

const MAX_NAME_LEN = 80;
const MAX_EXPIRY_DAYS = 365;

export const Route = createFileRoute("/api/account/api-keys/")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const ctx = await getCurrentAccount(request);
          const rows = await ctx.db
            .select()
            .from(apiKeys)
            .where(eq(apiKeys.accountId, ctx.accountId))
            .orderBy(desc(apiKeys.createdAt));

          return Response.json({ keys: rows.map(serializeApiKey) });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
      POST: async ({ request }) => {
        try {
          const ctx = await requireRole(request, "admin");

          const limit = checkRateLimit(
            `admin:apiKeyCreate:${ctx.userId}`,
            RATE_LIMITS.adminAction,
          );
          if (!limit.success) return rateLimitResponse(limit);

          const body = (await request.json().catch(() => null)) as {
            name?: unknown;
            scopes?: unknown;
            expiresInDays?: unknown;
          } | null;

          const rawName =
            typeof body?.name === "string" ? body.name.trim() : "";
          if (!rawName) {
            return Response.json(
              { error: t("account.apiKeys.nameRequired") },
              { status: 400 },
            );
          }
          if (rawName.length > MAX_NAME_LEN) {
            return Response.json(
              { error: t("account.apiKeys.nameTooLong", { max: MAX_NAME_LEN }) },
              { status: 400 },
            );
          }

          const scopes = normalizeScopes(body?.scopes ?? []);
          if (scopes === null) {
            return Response.json(
              { error: t("account.apiKeys.scopesInvalid") },
              { status: 400 },
            );
          }

          let expiresAt: Date | null = null;
          const rawExpiry = body?.expiresInDays;
          if (
            typeof rawExpiry === "number" &&
            Number.isFinite(rawExpiry) &&
            rawExpiry > 0
          ) {
            const days = Math.min(Math.floor(rawExpiry), MAX_EXPIRY_DAYS);
            expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
          }

          const { plaintext, hash, prefix } = generateApiKey();

          const [created] = await ctx.db
            .insert(apiKeys)
            .values({
              accountId: ctx.accountId,
              createdBy: ctx.userId,
              name: rawName,
              keyPrefix: prefix,
              keyHash: hash,
              scopes,
              expiresAt,
            })
            .returning();

          if (!created) {
            return Response.json(
              { error: t("account.apiKeys.createFailed") },
              { status: 500 },
            );
          }

          return Response.json(
            {
              key: serializeApiKey(created),
              plaintext,
            },
            { status: 201 },
          );
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
