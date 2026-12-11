import { createFileRoute } from "@tanstack/react-router";
import { getDb } from "@/db";
import { peekInvitation } from "@/db/services/invitations";
import { hashInviteToken } from "@/lib/auth/invitations";
import {
  checkRateLimit,
  getClientIp,
  rateLimitResponse,
  RATE_LIMITS,
} from "@/lib/rate-limit";

export const Route = createFileRoute("/api/invitations/$token/peek")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        const ip = getClientIp(request);
        const limit = checkRateLimit(`peek:${ip}`, RATE_LIMITS.invitationPeek);
        if (!limit.success) return rateLimitResponse(limit);

        const token = params.token;
        if (!token || typeof token !== "string") {
          return Response.json(
            { ok: false, reason: "not_found" },
            { status: 404 },
          );
        }

        try {
          const result = await peekInvitation(getDb(), hashInviteToken(token));
          return Response.json(result);
        } catch (err) {
          console.error("[GET /api/invitations/$token/peek] error:", err);
          return Response.json(
            { ok: false, reason: "server_error" },
            { status: 500 },
          );
        }
      },
    },
  },
});
