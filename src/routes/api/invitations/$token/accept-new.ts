import { createFileRoute } from "@tanstack/react-router";
import { getDb } from "@/db";
import { acceptInvitationNewUser } from "@/db/services/invitations";
import { toErrorResponse } from "@/lib/auth/account";
import { hashInviteToken } from "@/lib/auth/invitations";
import { createSession } from "@/lib/auth/session";
import { getT } from "@/lib/i18n/translate";
import {
  checkRateLimit,
  getClientIp,
  rateLimitResponse,
  RATE_LIMITS,
} from "@/lib/rate-limit";
import { getRequestScope } from "@/lib/runtime-context";

const t = getT("Api");

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD_LENGTH = 6;
const MAX_FULL_NAME_LEN = 120;

export const Route = createFileRoute("/api/invitations/$token/accept-new")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          const ip = getClientIp(request);
          const limit = checkRateLimit(
            `acceptNew:${ip}`,
            RATE_LIMITS.invitationRedeem,
          );
          if (!limit.success) return rateLimitResponse(limit);

          const token = params.token;
          if (!token || typeof token !== "string") {
            return Response.json(
              { error: t("invitations.missingToken") },
              { status: 400 },
            );
          }

          const body = (await request.json().catch(() => null)) as {
            fullName?: unknown;
            email?: unknown;
            password?: unknown;
          } | null;

          const fullName =
            typeof body?.fullName === "string" ? body.fullName.trim() : "";
          const email =
            typeof body?.email === "string"
              ? body.email.trim().toLowerCase()
              : "";
          const password =
            typeof body?.password === "string" ? body.password : "";

          if (!fullName || fullName.length > MAX_FULL_NAME_LEN) {
            return Response.json(
              {
                error: `Full name is required and must be ${MAX_FULL_NAME_LEN} characters or fewer`,
              },
              { status: 400 },
            );
          }
          if (!EMAIL_RE.test(email)) {
            return Response.json(
              { error: "A valid email address is required" },
              { status: 400 },
            );
          }
          if (password.length < MIN_PASSWORD_LENGTH) {
            return Response.json(
              {
                error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters`,
              },
              { status: 400 },
            );
          }

          const db = getDb();
          const result = await acceptInvitationNewUser(db, {
            tokenHash: hashInviteToken(token),
            email,
            fullName,
            password,
          });

          const { cookies } = await createSession(db, result.userId, request);
          const headers = new Headers();
          if (!getRequestScope()) {
            for (const cookie of cookies) {
              headers.append("Set-Cookie", cookie);
            }
          }

          return Response.json(
            {
              ok: true,
              accountId: result.accountId,
              role: result.role,
            },
            { status: 201, headers },
          );
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
