import { and, desc, eq, gt, isNull } from "drizzle-orm";
import { createFileRoute } from "@tanstack/react-router";
import { accountInvitations } from "@/db/schema";
import { serializeInvitation } from "@/db/serializers";
import { requireRole, toErrorResponse } from "@/lib/auth/account";
import {
  clampExpiryDays,
  generateInviteToken,
  inviteExpiresAt,
  inviteUrl,
} from "@/lib/auth/invitations";
import { isAccountRole } from "@/lib/auth/roles";
import { whatsappConfig } from "@/db/schema";
import { DbServiceError } from "@/db/services/errors";
import {
  deriveMemberAccountRole,
  parseNumberGrants,
} from "@/lib/account/member-create";
import { getEnvValue } from "@/lib/env";
import { getT } from "@/lib/i18n/translate";
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from "@/lib/rate-limit";

const t = getT("Api");

const MAX_LABEL_LEN = 80;

function parseAllowedHosts(): readonly string[] | null {
  const raw = getEnvValue("ALLOWED_INVITE_HOSTS" as never)?.trim();
  if (!raw) return null;
  const list = raw
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  return list.length > 0 ? list : null;
}

function isHostAllowed(
  hostname: string,
  allowList: readonly string[] | null,
): boolean {
  if (!allowList) return true;
  return allowList.includes(hostname.toLowerCase());
}

function getBaseUrl(request: Request): string {
  const explicit = (
    getEnvValue("PUBLIC_SITE_URL") ?? getEnvValue("NEXT_PUBLIC_SITE_URL")
  )?.trim();
  if (explicit) return explicit.replace(/\/+$/, "");

  const allowList = parseAllowedHosts();
  const forwardedHost = request.headers
    .get("x-forwarded-host")
    ?.split(",")[0]
    ?.trim();
  const forwardedProto = request.headers
    .get("x-forwarded-proto")
    ?.split(",")[0]
    ?.trim();
  if (forwardedHost && isHostAllowed(forwardedHost, allowList)) {
    return `${forwardedProto || "https"}://${forwardedHost}`;
  }

  const host = request.headers.get("host")?.trim();
  if (host && isHostAllowed(host, allowList)) {
    const reqProto = new URL(request.url).protocol.replace(":", "");
    return `${reqProto}://${host}`;
  }

  if (allowList && (forwardedHost || host)) {
    console.warn(
      "[POST /api/account/invitations] rejected non-allow-listed host:",
      { forwardedHost, host, allowList },
    );
  } else {
    console.warn(
      "[POST /api/account/invitations] could not derive base URL from request; falling back to marketing domain",
    );
  }
  return "https://wacrm.tech";
}

export const Route = createFileRoute("/api/account/invitations/")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const ctx = await requireRole(request, "admin");
          const rows = await ctx.db
            .select()
            .from(accountInvitations)
            .where(
              and(
                eq(accountInvitations.accountId, ctx.accountId),
                isNull(accountInvitations.acceptedAt),
                gt(accountInvitations.expiresAt, new Date()),
              ),
            )
            .orderBy(desc(accountInvitations.createdAt));

          return Response.json({
            invitations: rows.map(serializeInvitation),
          });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
      POST: async ({ request }) => {
        try {
          const ctx = await requireRole(request, "admin");

          const limit = checkRateLimit(
            `admin:inviteCreate:${ctx.userId}`,
            RATE_LIMITS.adminAction,
          );
          if (!limit.success) return rateLimitResponse(limit);

          const body = (await request.json().catch(() => null)) as {
            role?: unknown;
            expiresInDays?: unknown;
            label?: unknown;
            workspace_role?: unknown;
            number_access?: unknown;
          } | null;

          // `workspace_role` ("admin" | "member") is the new shape; `role`
          // is still accepted. Members carry per-number access instead.
          const requestedRole =
            body?.workspace_role === "admin"
              ? "admin"
              : body?.workspace_role === "member"
                ? "member"
                : body?.role;
          if (
            requestedRole !== "member" &&
            (!isAccountRole(requestedRole) || requestedRole === "owner")
          ) {
            return Response.json(
              { error: t("account.invitations.roleInvalid") },
              { status: 400 },
            );
          }
          const configRows = await ctx.db
            .select({ id: whatsappConfig.id })
            .from(whatsappConfig)
            .where(eq(whatsappConfig.accountId, ctx.accountId));
          const grants =
            requestedRole === "admin"
              ? []
              : parseNumberGrants(
                  body?.number_access,
                  configRows.map((c) => c.id),
                );
          if (requestedRole !== "admin" && grants.length === 0) {
            throw new DbServiceError(
              400,
              "needs_number",
              "Members need access to at least one WhatsApp number",
            );
          }
          const role: "admin" | "agent" | "viewer" =
            requestedRole === "admin" ? "admin" : deriveMemberAccountRole(grants);

          const expiresInDays =
            typeof body?.expiresInDays === "number"
              ? body.expiresInDays
              : undefined;
          const expiryDays = clampExpiryDays(expiresInDays);
          const expiresAt = inviteExpiresAt(expiryDays);

          let label: string | null = null;
          if (typeof body?.label === "string") {
            const trimmed = body.label.trim();
            if (trimmed.length > MAX_LABEL_LEN) {
              return Response.json(
                {
                  error: t("account.invitations.labelTooLong", {
                    max: MAX_LABEL_LEN,
                  }),
                },
                { status: 400 },
              );
            }
            label = trimmed === "" ? null : trimmed;
          }

          const { token, hash } = generateInviteToken();

          const [created] = await ctx.db
            .insert(accountInvitations)
            .values({
              accountId: ctx.accountId,
              tokenHash: hash,
              role,
              createdByUserId: ctx.userId,
              label,
              numberAccess: grants.map((g) => ({
                whatsapp_config_id: g.whatsappConfigId,
                role: g.role,
              })),
              expiresAt,
            })
            .returning();

          if (!created) {
            return Response.json(
              { error: t("account.invitations.createFailed") },
              { status: 500 },
            );
          }

          return Response.json(
            {
              invitation: serializeInvitation(created),
              token,
              url: inviteUrl(token, getBaseUrl(request)),
              expiresInDays: expiryDays,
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
