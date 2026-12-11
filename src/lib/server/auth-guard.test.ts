import { readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ResolvedSession } from "@/lib/auth/session";

const resolveSessionMock = vi.fn<
  (request: Request) => Promise<ResolvedSession | null>
>();

vi.mock("@/lib/auth/session", () => ({
  resolveSession: (request: Request) => resolveSessionMock(request),
}));

const { runAuthGuard, PROTECTED_DASHBOARD_PREFIXES } = await import(
  "./auth-guard"
);

beforeEach(() => {
  resolveSessionMock.mockResolvedValue(null);
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("runAuthGuard", () => {
  it("redirects unauthenticated /signup to /login and preserves ?invite=", async () => {
    const plain = await runAuthGuard(new Request("https://app.test/signup"));
    expect(plain?.status).toBe(302);
    const plainLocation = new URL(plain!.headers.get("location")!);
    expect(plainLocation.pathname).toBe("/login");
    expect(plainLocation.search).toBe("");

    const withInvite = await runAuthGuard(
      new Request("https://app.test/signup?invite=abc%20123"),
    );
    expect(withInvite?.status).toBe(302);
    const inviteLocation = new URL(withInvite!.headers.get("location")!);
    expect(inviteLocation.pathname).toBe("/login");
    expect(inviteLocation.searchParams.get("invite")).toBe("abc 123");
  });

  it("redirects signed-in users off /login, /signup, and /forgot-password", async () => {
    resolveSessionMock.mockResolvedValue({
      userId: "user-1",
      sessionId: "session-1",
    });

    for (const path of ["/login", "/signup", "/forgot-password"]) {
      const res = await runAuthGuard(new Request(`https://app.test${path}`));
      expect(res?.status, path).toBe(302);
      expect(new URL(res!.headers.get("location")!).pathname).toBe(
        "/dashboard",
      );
    }

    const loginInvite = await runAuthGuard(
      new Request("https://app.test/login?invite=tok-1"),
    );
    expect(loginInvite?.status).toBe(302);
    expect(new URL(loginInvite!.headers.get("location")!).pathname).toBe(
      "/join/tok-1",
    );

    const signupInvite = await runAuthGuard(
      new Request("https://app.test/signup?invite=tok-2"),
    );
    expect(signupInvite?.status).toBe(302);
    expect(new URL(signupInvite!.headers.get("location")!).pathname).toBe(
      "/join/tok-2",
    );

    // /forgot-password ignores ?invite= and always goes to /dashboard
    const forgotInvite = await runAuthGuard(
      new Request("https://app.test/forgot-password?invite=tok-3"),
    );
    expect(forgotInvite?.status).toBe(302);
    expect(new URL(forgotInvite!.headers.get("location")!).pathname).toBe(
      "/dashboard",
    );
  });

  it("redirects unauthenticated /dashboard requests to /login and passes signed-in requests through", async () => {
    const unauthed = await runAuthGuard(
      new Request("https://app.test/dashboard"),
    );
    expect(unauthed?.status).toBe(302);
    expect(new URL(unauthed!.headers.get("location")!).pathname).toBe("/login");

    resolveSessionMock.mockResolvedValue({
      userId: "user-1",
      sessionId: "session-1",
    });
    const authed = await runAuthGuard(
      new Request("https://app.test/dashboard"),
    );
    expect(authed).toBeNull();
  });

  it("returns 401 JSON for unauthenticated /api/whatsapp/send and null passthrough for /api/whatsapp/webhook", async () => {
    const sendUnauthed = await runAuthGuard(
      new Request("https://app.test/api/whatsapp/send", { method: "POST" }),
    );
    expect(sendUnauthed?.status).toBe(401);
    await expect(sendUnauthed!.json()).resolves.toEqual({
      error: "Unauthorized",
    });

    resolveSessionMock.mockClear();
    const webhookUnauthed = await runAuthGuard(
      new Request("https://app.test/api/whatsapp/webhook"),
    );
    expect(webhookUnauthed).toBeNull();
    expect(resolveSessionMock).not.toHaveBeenCalled();

    resolveSessionMock.mockResolvedValue({
      userId: "user-1",
      sessionId: "session-1",
    });
    const sendAuthed = await runAuthGuard(
      new Request("https://app.test/api/whatsapp/send", { method: "POST" }),
    );
    expect(sendAuthed).toBeNull();
  });

  it("skips session resolution for static assets and non-guarded paths", async () => {
    for (const path of [
      "/assets/app.js",
      "/opus/recorder.wasm",
      "/api/media/abc",
      "/icon.svg",
      "/api/v1/contacts",
      "/",
    ]) {
      const res = await runAuthGuard(new Request(`https://app.test${path}`));
      expect(res, path).toBeNull();
    }
    expect(resolveSessionMock).not.toHaveBeenCalled();
  });

  it("covers every route directory/file under src/routes/_dashboard", async () => {
    const dashboardDir = join(process.cwd(), "src", "routes", "_dashboard");
    const entries = readdirSync(dashboardDir, { withFileTypes: true }).map(
      (entry) => `/${entry.name.replace(/\.tsx?$/, "")}`,
    );

    expect(entries).toContain("/dashboard");
    for (const route of entries) {
      expect(PROTECTED_DASHBOARD_PREFIXES).toContain(route);
      const res = await runAuthGuard(new Request(`https://app.test${route}`));
      expect(res?.status, route).toBe(302);
      expect(new URL(res!.headers.get("location")!).pathname).toBe("/login");
    }
  });
});
