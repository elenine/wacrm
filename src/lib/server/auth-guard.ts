import { resolveSession } from "@/lib/auth/session";

export const PROTECTED_DASHBOARD_PREFIXES = [
  "/dashboard",
  "/inbox",
  "/contacts",
  "/pipelines",
  "/broadcasts",
  "/automations",
  "/flows",
  "/agents",
  "/notifications",
  "/settings",
] as const;

const STATIC_SKIP_RE =
  /\.(?:svg|png|jpg|jpeg|gif|webp|ico|css|js|woff2?|ttf|map|wasm)$/i;

/**
 * Edge request guard matching the previous Next.js middleware behavior:
 *  - Public `/signup*` is disabled → redirects to `/login` (preserving `?invite=`).
 *  - Signed-in users on `/login`, `/signup`, `/forgot-password` → `/dashboard` (or `/join/<invite>`).
 *  - Unauthenticated users on protected dashboard routes → `/login`.
 *  - Unauthenticated `/api/whatsapp/*` (except `/api/whatsapp/webhook`) → 401 JSON.
 */
export async function runAuthGuard(request: Request): Promise<Response | null> {
  const url = new URL(request.url);
  const { pathname, searchParams } = url;

  if (
    pathname.startsWith("/assets/") ||
    pathname.startsWith("/opus/") ||
    pathname.startsWith("/api/media/") ||
    STATIC_SKIP_RE.test(pathname)
  ) {
    return null;
  }

  // Only resolve session when the path actually needs auth gating or auth-page redirect.
  const isSignupPath = pathname === "/signup" || pathname.startsWith("/signup/");
  const isAuthPage =
    pathname === "/login" || isSignupPath || pathname === "/forgot-password";
  const isProtectedDashboard = PROTECTED_DASHBOARD_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
  const isProtectedWhatsAppApi =
    pathname.startsWith("/api/whatsapp/") &&
    !pathname.includes("/webhook");

  if (!isAuthPage && !isProtectedDashboard && !isProtectedWhatsAppApi) {
    return null;
  }

  const session = await resolveSession(request);

  if (session && isAuthPage) {
    const inviteToken = searchParams.get("invite");
    const target = new URL(url.origin);
    if (inviteToken && (pathname === "/login" || pathname === "/signup")) {
      target.pathname = `/join/${encodeURIComponent(inviteToken)}`;
    } else {
      target.pathname = "/dashboard";
    }
    return Response.redirect(target.toString(), 302);
  }

  if (!session && isSignupPath) {
    const inviteToken = searchParams.get("invite");
    const target = new URL(`${url.origin}/login`);
    if (inviteToken) {
      target.search = `?invite=${encodeURIComponent(inviteToken)}`;
    }
    return Response.redirect(target.toString(), 302);
  }

  if (!session && isProtectedDashboard) {
    return Response.redirect(`${url.origin}/login`, 302);
  }

  if (!session && isProtectedWhatsAppApi) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  return null;
}
