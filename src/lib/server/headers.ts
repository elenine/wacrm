/**
 * Baseline security & Cache-Control headers applied to Worker responses.
 * Ported from the previous Next.js security header policy, updated for
 * Cloudflare R2 + Durable Objects WebSockets (zero Supabase origins).
 */
export function buildSecurityHeaders(r2PublicUrl?: string | null): Record<string, string> {
  let r2Origin = "";
  if (r2PublicUrl) {
    try {
      r2Origin = new URL(r2PublicUrl).origin;
    } catch {
      r2Origin = "";
    }
  }

  const mediaSrc = ["'self'", "blob:", r2Origin].filter(Boolean).join(" ");
  const connectSrc = ["'self'", "wss:", "ws:", r2Origin]
    .filter(Boolean)
    .join(" ");

  return {
    "Strict-Transport-Security": "max-age=63072000; includeSubDomains; preload",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy":
      "camera=(), microphone=(self), geolocation=(), payment=(), usb=()",
    "Content-Security-Policy-Report-Only": [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob: https:",
      `media-src ${mediaSrc}`,
      "font-src 'self' data:",
      `connect-src ${connectSrc}`,
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self'",
    ].join("; "),
  };
}

export function cacheControlForPath(pathname: string): string | undefined {
  if (
    pathname.startsWith("/assets/") ||
    pathname.startsWith("/opus/") ||
    pathname.startsWith("/api/media/") ||
    pathname === "/icon.svg" ||
    pathname === "/favicon.ico"
  ) {
    return undefined;
  }
  if (pathname.startsWith("/api/")) {
    return "no-store";
  }
  return "private, no-store";
}

export function applyResponseHeaders(
  pathname: string,
  response: Response,
  options: { r2PublicUrl?: string | null; cookies?: string[] } = {},
): Response {
  // Never clone or alter 101 Switching Protocols WebSocket upgrade responses.
  if (response.status === 101) {
    return response;
  }

  const headers = new Headers(response.headers);

  const securityHeaders = buildSecurityHeaders(options.r2PublicUrl);
  for (const [key, value] of Object.entries(securityHeaders)) {
    if (!headers.has(key)) {
      headers.set(key, value);
    }
  }

  const cacheControl = cacheControlForPath(pathname);
  if (cacheControl && !headers.has("Cache-Control")) {
    headers.set("Cache-Control", cacheControl);
  }

  if (options.cookies && options.cookies.length > 0) {
    for (const cookie of options.cookies) {
      headers.append("Set-Cookie", cookie);
    }
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
