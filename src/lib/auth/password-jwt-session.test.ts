import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hashPassword, verifyPassword } from "./password";
import { signAccessToken, verifyAccessToken } from "./jwt";
import { buildCookieString, parseCookies } from "./session";

describe("password hashing & verification", () => {
  it("hashes with scrypt$N$r$p format and verifies matching passwords", async () => {
    const hash = await hashPassword("correct-horse-battery-staple");
    expect(hash).toMatch(/^scrypt\$16384\$8\$1\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
    await expect(
      verifyPassword("correct-horse-battery-staple", hash),
    ).resolves.toBe(true);
  });

  it("uses unique random salts per hash", async () => {
    const a = await hashPassword("same-password");
    const b = await hashPassword("same-password");
    expect(a).not.toBe(b);
  });

  it("rejects wrong passwords, empty inputs, and malformed hashes", async () => {
    const hash = await hashPassword("secret-123");
    await expect(verifyPassword("wrong-123", hash)).resolves.toBe(false);
    await expect(verifyPassword("", hash)).resolves.toBe(false);
    await expect(verifyPassword("secret-123", "")).resolves.toBe(false);
    await expect(verifyPassword("secret-123", "bcrypt$abc")).resolves.toBe(
      false,
    );
    await expect(
      verifyPassword("secret-123", "scrypt$nan$8$1$aa$bb"),
    ).resolves.toBe(false);
    await expect(hashPassword("")).rejects.toThrow("Password cannot be empty");
  });
});

describe("JWT signing & verification", () => {
  beforeEach(() => {
    vi.stubEnv("JWT_SECRET", "unit-test-jwt-secret-with-plenty-of-entropy");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("signs and verifies an access token payload", async () => {
    const token = await signAccessToken({
      sub: "user-123",
      sid: "session-456",
    });
    const claims = await verifyAccessToken(token);
    expect(claims).toEqual({ sub: "user-123", sid: "session-456" });
  });

  it("rejects tampered, empty, or wrong-secret tokens", async () => {
    const token = await signAccessToken({ sub: "user-1", sid: "sess-1" });
    const parts = token.split(".");
    const tampered = `${parts[0]}.${parts[1]}.invalid-signature`;

    await expect(verifyAccessToken(tampered)).resolves.toBeNull();
    await expect(verifyAccessToken("")).resolves.toBeNull();

    vi.stubEnv("JWT_SECRET", "completely-different-secret-key-0123456789");
    await expect(verifyAccessToken(token)).resolves.toBeNull();
  });

  it("rejects expired tokens", async () => {
    const expiredToken = await signAccessToken(
      { sub: "user-1", sid: "sess-1" },
      -10,
    );
    await expect(verifyAccessToken(expiredToken)).resolves.toBeNull();
  });
});

describe("session cookie helpers", () => {
  it("parses cookie headers including encoded values and embedded '='", () => {
    expect(parseCookies(null)).toEqual({});
    expect(parseCookies("")).toEqual({});
    expect(
      parseCookies(
        "wacrm_access=abc.def.ghi; wacrm_refresh=tok%3D1%262; bad=%E0%A4%A; empty=",
      ),
    ).toEqual({
      wacrm_access: "abc.def.ghi",
      wacrm_refresh: "tok=1&2",
      bad: "%E0%A4%A",
      empty: "",
    });
  });

  it("builds HttpOnly SameSite=Lax cookie strings with optional Secure flag", () => {
    expect(
      buildCookieString("wacrm_access", "a=b", { maxAge: 900.9, secure: true }),
    ).toBe(
      "wacrm_access=a%3Db; Path=/; HttpOnly; SameSite=Lax; Max-Age=900; Secure",
    );

    expect(
      buildCookieString("wacrm_refresh", "", { maxAge: -5, secure: false }),
    ).toBe("wacrm_refresh=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0");
  });
});
