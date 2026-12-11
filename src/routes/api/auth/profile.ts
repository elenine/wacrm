import { and, eq } from "drizzle-orm";
import { createFileRoute } from "@tanstack/react-router";
import { profiles } from "@/db/schema";
import { serializeProfile } from "@/db/serializers";
import { getCurrentAccount, toErrorResponse } from "@/lib/auth/account";

const MAX_FULL_NAME_LEN = 120;
const MAX_AVATAR_URL_LEN = 2048;
const MAX_BETA_FEATURES = 50;

export const Route = createFileRoute("/api/auth/profile")({
  server: {
    handlers: {
      PATCH: async ({ request }) => {
        try {
          const ctx = await getCurrentAccount(request);
          const body = (await request.json().catch(() => null)) as Record<
            string,
            unknown
          > | null;

          if (!body || typeof body !== "object" || Array.isArray(body)) {
            return Response.json(
              { error: "Invalid request body" },
              { status: 400 },
            );
          }

          const updates: {
            fullName?: string;
            avatarUrl?: string | null;
            betaFeatures?: string[];
          } = {};

          if ("full_name" in body) {
            if (typeof body.full_name !== "string") {
              return Response.json(
                { error: "'full_name' must be a string" },
                { status: 400 },
              );
            }
            const trimmed = body.full_name.trim();
            if (!trimmed) {
              return Response.json(
                { error: "'full_name' cannot be empty" },
                { status: 400 },
              );
            }
            if (trimmed.length > MAX_FULL_NAME_LEN) {
              return Response.json(
                {
                  error: `'full_name' must be ${MAX_FULL_NAME_LEN} characters or fewer`,
                },
                { status: 400 },
              );
            }
            updates.fullName = trimmed;
          }

          if ("avatar_url" in body) {
            if (body.avatar_url === null) {
              updates.avatarUrl = null;
            } else if (typeof body.avatar_url === "string") {
              const trimmed = body.avatar_url.trim();
              if (!trimmed) {
                updates.avatarUrl = null;
              } else {
                if (trimmed.length > MAX_AVATAR_URL_LEN) {
                  return Response.json(
                    { error: "'avatar_url' is too long" },
                    { status: 400 },
                  );
                }
                if (
                  !/^(https?:\/\/|\/)/i.test(trimmed)
                ) {
                  return Response.json(
                    { error: "'avatar_url' must be an http(s) URL or relative path" },
                    { status: 400 },
                  );
                }
                updates.avatarUrl = trimmed;
              }
            } else {
              return Response.json(
                { error: "'avatar_url' must be a string or null" },
                { status: 400 },
              );
            }
          }

          if ("beta_features" in body) {
            if (
              !Array.isArray(body.beta_features) ||
              body.beta_features.length > MAX_BETA_FEATURES ||
              !body.beta_features.every(
                (item) => typeof item === "string" && item.trim().length > 0,
              )
            ) {
              return Response.json(
                { error: "'beta_features' must be an array of non-empty strings" },
                { status: 400 },
              );
            }
            updates.betaFeatures = Array.from(
              new Set(body.beta_features.map((item) => item.trim())),
            );
          }

          if (Object.keys(updates).length === 0) {
            return Response.json(
              { error: "No updatable profile fields provided" },
              { status: 400 },
            );
          }

          const [updated] = await ctx.db
            .update(profiles)
            .set(updates)
            .where(
              and(
                eq(profiles.userId, ctx.userId),
                eq(profiles.accountId, ctx.accountId),
              ),
            )
            .returning();

          if (!updated) {
            return Response.json(
              { error: "Profile not found" },
              { status: 404 },
            );
          }

          return Response.json({ profile: serializeProfile(updated) });
        } catch (err) {
          return toErrorResponse(err);
        }
      },
    },
  },
});
