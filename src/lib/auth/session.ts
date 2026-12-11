import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, isNull, ne } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { sessions } from "@/db/schema";
import { addResponseCookie } from "@/lib/runtime-context";
import {
  ACCESS_TOKEN_TTL_SECONDS,
  REFRESH_TOKEN_TTL_SECONDS,
  signAccessToken,
  verifyAccessToken,
} from "./jwt";

export const ACCESS_COOKIE_NAME = "wacrm_access";
export const REFRESH_COOKIE_NAME = "wacrm_refresh";

export function hashSessionToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function generateSessionToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: hashSessionToken(token) };
}

export function parseCookies(cookieHeader: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(";")) {
    const eqIdx = part.indexOf("=");
    if (eqIdx <= 0) continue;
    const name = part.slice(0, eqIdx).trim();
    const rawValue = part.slice(eqIdx + 1).trim();
    if (!name) continue;
    try {
      out[name] = decodeURIComponent(rawValue);
    } catch {
      out[name] = rawValue;
    }
  }
  return out;
}

export function isSecureRequest(request: Request): boolean {
  const forwardedProto = request.headers.get("x-forwarded-proto");
  if (forwardedProto?.split(",")[0].trim().toLowerCase() === "https") {
    return true;
  }
  try {
    return new URL(request.url).protocol === "https:";
  } catch {
    return process.env.NODE_ENV === "production";
  }
}

export function buildCookieString(
  name: string,
  value: string,
  options: { maxAge: number; secure: boolean },
): string {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${Math.max(0, Math.floor(options.maxAge))}`,
  ];
  if (options.secure) {
    parts.push("Secure");
  }
  return parts.join("; ");
}

export function getClientIp(request: Request): string | null {
  const cfIp = request.headers.get("cf-connecting-ip");
  if (cfIp) return cfIp.trim();
  const xff = request.headers.get("x-forwarded-for");
  if (xff) return xff.split(",")[0].trim() || null;
  return null;
}

export async function createSession(
  db: Db,
  userId: string,
  request: Request,
): Promise<{ sessionId: string; cookies: string[] }> {
  const { token: refreshToken, hash: tokenHash } = generateSessionToken();
  const expiresAt = new Date(Date.now() + REFRESH_TOKEN_TTL_SECONDS * 1000);
  const userAgent = request.headers.get("user-agent")?.slice(0, 512) ?? null;
  const ipAddress = getClientIp(request);

  const [created] = await db
    .insert(sessions)
    .values({
      userId,
      tokenHash,
      userAgent,
      ipAddress,
      expiresAt,
    })
    .returning({ id: sessions.id });

  const accessToken = await signAccessToken({
    sub: userId,
    sid: created.id,
  });

  const secure = isSecureRequest(request);
  const cookies = [
    buildCookieString(ACCESS_COOKIE_NAME, accessToken, {
      maxAge: ACCESS_TOKEN_TTL_SECONDS,
      secure,
    }),
    buildCookieString(REFRESH_COOKIE_NAME, refreshToken, {
      maxAge: REFRESH_TOKEN_TTL_SECONDS,
      secure,
    }),
  ];
  for (const cookie of cookies) {
    addResponseCookie(cookie);
  }

  return { sessionId: created.id, cookies };
}

export function buildClearSessionCookies(request: Request): string[] {
  const secure = isSecureRequest(request);
  const cookies = [
    buildCookieString(ACCESS_COOKIE_NAME, "", { maxAge: 0, secure }),
    buildCookieString(REFRESH_COOKIE_NAME, "", { maxAge: 0, secure }),
  ];
  for (const cookie of cookies) {
    addResponseCookie(cookie);
  }
  return cookies;
}

export interface ResolvedSession {
  userId: string;
  sessionId: string;
}

/**
 * Resolve and validate the caller's session from `wacrm_access` / `wacrm_refresh`
 * cookies. Verifies against the `sessions` table so revoked sessions fail
 * immediately even before the 15m access JWT expires.
 *
 * When the access JWT is expired/missing but `wacrm_refresh` is valid, mints a
 * fresh `wacrm_access` cookie and queues it on the current request scope so the
 * browser stays signed in seamlessly.
 */
export async function resolveSession(
  request: Request,
  db: Db = getDb(),
): Promise<ResolvedSession | null> {
  const cookies = parseCookies(request.headers.get("cookie"));
  const accessToken = cookies[ACCESS_COOKIE_NAME];
  const refreshToken = cookies[REFRESH_COOKIE_NAME];

  const now = new Date();

  if (accessToken) {
    const claims = await verifyAccessToken(accessToken);
    if (claims) {
      const [active] = await db
        .select({ id: sessions.id, userId: sessions.userId })
        .from(sessions)
        .where(
          and(
            eq(sessions.id, claims.sid),
            eq(sessions.userId, claims.sub),
            isNull(sessions.revokedAt),
            gt(sessions.expiresAt, now),
          ),
        )
        .limit(1);

      if (active) {
        return { userId: active.userId, sessionId: active.id };
      }
      // Revoked or expired in DB — do NOT fall through unless refresh belongs
      // to a different active session, which it won't for the same browser.
      return null;
    }
  }

  if (!refreshToken) return null;

  const refreshHash = hashSessionToken(refreshToken);
  const [sessionRow] = await db
    .select({ id: sessions.id, userId: sessions.userId })
    .from(sessions)
    .where(
      and(
        eq(sessions.tokenHash, refreshHash),
        isNull(sessions.revokedAt),
        gt(sessions.expiresAt, now),
      ),
    )
    .limit(1);

  if (!sessionRow) return null;

  await db
    .update(sessions)
    .set({ lastSeenAt: now })
    .where(eq(sessions.id, sessionRow.id));

  const newAccessToken = await signAccessToken({
    sub: sessionRow.userId,
    sid: sessionRow.id,
  });

  const secure = isSecureRequest(request);
  addResponseCookie(
    buildCookieString(ACCESS_COOKIE_NAME, newAccessToken, {
      maxAge: ACCESS_TOKEN_TTL_SECONDS,
      secure,
    }),
  );

  return { userId: sessionRow.userId, sessionId: sessionRow.id };
}

export async function revokeSession(
  db: Db,
  sessionId: string,
  userId: string,
): Promise<boolean> {
  const rows = await db
    .update(sessions)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(sessions.id, sessionId),
        eq(sessions.userId, userId),
        isNull(sessions.revokedAt),
      ),
    )
    .returning({ id: sessions.id });
  return rows.length > 0;
}

export async function revokeAllUserSessions(
  db: Db,
  userId: string,
  exceptSessionId?: string,
): Promise<void> {
  const cond = exceptSessionId
    ? and(
        eq(sessions.userId, userId),
        isNull(sessions.revokedAt),
        ne(sessions.id, exceptSessionId),
      )
    : and(eq(sessions.userId, userId), isNull(sessions.revokedAt));

  await db.update(sessions).set({ revokedAt: new Date() }).where(cond);
}
