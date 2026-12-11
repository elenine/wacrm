import { eq } from "drizzle-orm";
import { createFileRoute } from "@tanstack/react-router";
import { accounts } from "@/db/schema";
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
const CURRENCY_RE = /^[A-Z]{3}$/;

export const Route = createFileRoute("/api/account/")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const ctx = await getCurrentAccount(request);
          return Response.json({
            account: ctx.account,
            role: ctx.role,
          });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
      PATCH: async ({ request }) => {
        try {
          const ctx = await requireRole(request, "admin");

          const limit = checkRateLimit(
            `admin:rename:${ctx.userId}`,
            RATE_LIMITS.adminAction,
          );
          if (!limit.success) return rateLimitResponse(limit);

          const body = (await request.json().catch(() => null)) as {
            name?: unknown;
            default_currency?: unknown;
            reply_target_minutes?: unknown;
          } | null;

          if (!body || typeof body !== "object" || Array.isArray(body)) {
            return Response.json(
              { error: t("common.invalidRequestBody") },
              { status: 400 },
            );
          }

          const updates: {
            name?: string;
            defaultCurrency?: string;
            replyTargetMinutes?: number;
          } = {};

          if ("name" in body) {
            if (typeof body.name !== "string") {
              return Response.json(
                { error: t("account.nameMustBeString") },
                { status: 400 },
              );
            }
            const name = body.name.trim();
            if (name.length === 0) {
              return Response.json(
                { error: t("account.nameEmpty") },
                { status: 400 },
              );
            }
            if (name.length > MAX_NAME_LEN) {
              return Response.json(
                { error: t("account.nameTooLong", { max: MAX_NAME_LEN }) },
                { status: 400 },
              );
            }
            updates.name = name;
          }

          if ("default_currency" in body) {
            if (typeof body.default_currency !== "string") {
              return Response.json(
                { error: "'default_currency' must be a 3-letter ISO currency code" },
                { status: 400 },
              );
            }
            const currency = body.default_currency.trim().toUpperCase();
            if (!CURRENCY_RE.test(currency)) {
              return Response.json(
                { error: "'default_currency' must be a 3-letter uppercase ISO code" },
                { status: 400 },
              );
            }
            updates.defaultCurrency = currency;
          }

          if ("reply_target_minutes" in body) {
            const minutes = body.reply_target_minutes;
            if (
              typeof minutes !== "number" ||
              !Number.isInteger(minutes) ||
              minutes < 1 ||
              minutes > 1440
            ) {
              return Response.json(
                { error: "'reply_target_minutes' must be an integer between 1 and 1440" },
                { status: 400 },
              );
            }
            updates.replyTargetMinutes = minutes;
          }

          if (Object.keys(updates).length === 0) {
            return Response.json(
              { error: t("common.invalidRequestBody") },
              { status: 400 },
            );
          }

          const [updated] = await ctx.db
            .update(accounts)
            .set(updates)
            .where(eq(accounts.id, ctx.accountId))
            .returning({
              id: accounts.id,
              name: accounts.name,
              default_currency: accounts.defaultCurrency,
              reply_target_minutes: accounts.replyTargetMinutes,
            });

          if (!updated) {
            return Response.json(
              { error: t("account.updateFailed") },
              { status: 404 },
            );
          }

          return Response.json({ account: updated });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
