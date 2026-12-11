import { describe, expect, it } from "vitest";
import {
  applyResponseHeaders,
  buildSecurityHeaders,
  cacheControlForPath,
} from "./headers";

describe("buildSecurityHeaders", () => {
  it("returns baseline security headers without R2 origin when omitted", () => {
    const headers = buildSecurityHeaders();
    expect(headers["Strict-Transport-Security"]).toBe(
      "max-age=63072000; includeSubDomains; preload",
    );
    expect(headers["X-Content-Type-Options"]).toBe("nosniff");
    expect(headers["X-Frame-Options"]).toBe("DENY");
    expect(headers["Referrer-Policy"]).toBe("strict-origin-when-cross-origin");
    expect(headers["Permissions-Policy"]).toContain("microphone=(self)");

    const csp = headers["Content-Security-Policy-Report-Only"];
    expect(csp).toContain("media-src 'self' blob:");
    expect(csp).toContain("connect-src 'self' wss: ws:");
    expect(csp).not.toContain("supabase");
  });

  it("includes the parsed R2 public origin in media-src and connect-src and ignores invalid URLs", () => {
    const withR2 = buildSecurityHeaders("https://cdn.example.com/bucket/key");
    const csp = withR2["Content-Security-Policy-Report-Only"];
    expect(csp).toContain("media-src 'self' blob: https://cdn.example.com");
    expect(csp).toContain(
      "connect-src 'self' wss: ws: https://cdn.example.com",
    );

    const withBadUrl = buildSecurityHeaders("not a valid url");
    expect(withBadUrl["Content-Security-Policy-Report-Only"]).toBe(
      buildSecurityHeaders()["Content-Security-Policy-Report-Only"],
    );
  });
});

describe("cacheControlForPath", () => {
  it("returns undefined for static/media asset paths", () => {
    expect(cacheControlForPath("/assets/main.js")).toBeUndefined();
    expect(cacheControlForPath("/opus/encoder.wasm")).toBeUndefined();
    expect(cacheControlForPath("/api/media/chat-media/a/b.png")).toBeUndefined();
    expect(cacheControlForPath("/icon.svg")).toBeUndefined();
    expect(cacheControlForPath("/favicon.ico")).toBeUndefined();
  });

  it("returns no-store for /api/ routes and private, no-store for HTML pages", () => {
    expect(cacheControlForPath("/api/whatsapp/send")).toBe("no-store");
    expect(cacheControlForPath("/api/health")).toBe("no-store");
    expect(cacheControlForPath("/dashboard")).toBe("private, no-store");
    expect(cacheControlForPath("/login")).toBe("private, no-store");
  });
});

describe("applyResponseHeaders", () => {
  it("returns 101 Switching Protocols responses untouched", () => {
    const original = { status: 101, headers: new Headers() } as Response;
    const result = applyResponseHeaders("/api/realtime", original, {
      r2PublicUrl: "https://cdn.example.com",
      cookies: ["wacrm_access=abc; Path=/; HttpOnly"],
    });
    expect(result).toBe(original);
    expect(result.headers.has("X-Frame-Options")).toBe(false);
    expect(result.headers.has("Set-Cookie")).toBe(false);
  });

  it("applies security headers, Cache-Control, and appends Set-Cookie headers", async () => {
    const res = new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });

    const out = applyResponseHeaders("/api/auth/login", res, {
      r2PublicUrl: "https://cdn.example.com",
      cookies: [
        "wacrm_access=tok1; Path=/; HttpOnly",
        "wacrm_refresh=tok2; Path=/; HttpOnly",
      ],
    });

    expect(out.status).toBe(200);
    expect(out.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(out.headers.get("Cache-Control")).toBe("no-store");
    expect(out.headers.get("Content-Security-Policy-Report-Only")).toContain(
      "https://cdn.example.com",
    );
    expect(out.headers.getSetCookie()).toEqual([
      "wacrm_access=tok1; Path=/; HttpOnly",
      "wacrm_refresh=tok2; Path=/; HttpOnly",
    ]);
    await expect(out.json()).resolves.toEqual({ ok: true });
  });

  it("preserves explicit Cache-Control and security headers already on the response", () => {
    const res = new Response("ok", {
      status: 200,
      headers: {
        "Cache-Control": "public, max-age=300",
        "X-Frame-Options": "SAMEORIGIN",
      },
    });

    const out = applyResponseHeaders("/dashboard", res);
    expect(out.headers.get("Cache-Control")).toBe("public, max-age=300");
    expect(out.headers.get("X-Frame-Options")).toBe("SAMEORIGIN");
    expect(out.headers.get("X-Content-Type-Options")).toBe("nosniff");
  });
});
