import { useCallback, useEffect, useState } from "react";
import { Link, createFileRoute } from "@tanstack/react-router";
import { toast } from "sonner";
import { useTranslations } from "use-intl";
import {
  AlertTriangle,
  CheckCircle,
  Loader2,
  MailX,
  ShieldCheck,
  UsersRound,
} from "lucide-react";
import { apiFetch, ApiClientError } from "@/lib/api-client";
import {
  RETRYABLE_PEEK_FAIL_REASONS,
  toPeekResult,
  type PeekFailReason,
  type PeekResult,
} from "@/lib/auth/peek-result";
import { getT } from "@/lib/i18n/translate";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

const tMeta = getT("Metadata");

const FAIL_KEY: Record<
  PeekFailReason,
  "notFound" | "used" | "expired" | "rateLimited" | "serverError"
> = {
  not_found: "notFound",
  used: "used",
  expired: "expired",
  rate_limited: "rateLimited",
  server_error: "serverError",
};

export const Route = createFileRoute("/join/$token")({
  head: () => ({
    meta: [
      { title: "Join Team | wacrm" },
      { name: "description", content: tMeta("description") },
      { name: "robots", content: "noindex, nofollow" },
      { name: "referrer", content: "no-referrer" },
    ],
  }),
  component: JoinPage,
});

function JoinPage() {
  const { token } = Route.useParams();
  const t = useTranslations("JoinPage");
  const tRoles = useTranslations("Settings.roles");

  const [peek, setPeek] = useState<PeekResult | null>(null);
  const [authedUserId, setAuthedUserId] = useState<string | null | undefined>(
    undefined,
  );
  const [accepting, setAccepting] = useState(false);
  const [conflictMessage, setConflictMessage] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);

  // New-user onboarding fields when visitor is signed out.
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [newUserError, setNewUserError] = useState<string | null>(null);
  const [creatingAccount, setCreatingAccount] = useState(false);

  const loadPeekAndAuth = useCallback(async () => {
    if (!token) return;
    setPeek(null);
    setAuthedUserId(undefined);
    try {
      const [peekRes, authRes] = await Promise.all([
        fetch(`/api/invitations/${encodeURIComponent(token)}/peek`, {
          cache: "no-store",
        }),
        fetch("/api/auth/me", { cache: "no-store" }),
      ]);
      const peekBody = toPeekResult(
        peekRes.status,
        await peekRes.json().catch(() => null),
      );
      setPeek(peekBody);
      if (authRes.ok) {
        const me = (await authRes.json().catch(() => null)) as {
          user?: { id?: string };
        } | null;
        setAuthedUserId(me?.user?.id ?? null);
      } else {
        setAuthedUserId(null);
      }
    } catch (err) {
      console.error("[join] peek error:", err);
      setPeek({ ok: false, reason: "server_error" });
      setAuthedUserId(null);
    }
  }, [token]);

  useEffect(() => {
    void loadPeekAndAuth();
  }, [loadPeekAndAuth]);

  const handleAccept = useCallback(async () => {
    if (!token) return;
    setAccepting(true);
    try {
      const res = await fetch(
        `/api/invitations/${encodeURIComponent(token)}/redeem`,
        { method: "POST" },
      );
      if (!res.ok) {
        const payload = (await res.json().catch(() => ({}))) as {
          error?: string;
        };
        if (res.status === 409) {
          setConflictMessage(payload.error || t("conflictDefault"));
        } else {
          toast.error(payload.error || t("acceptFailed"));
        }
        setAccepting(false);
        return;
      }
      toast.success(t("welcome"));
      window.location.href = "/dashboard";
    } catch (err) {
      console.error("[join] redeem error:", err);
      toast.error(t("serverUnreachable"));
      setAccepting(false);
    }
  }, [token, t]);

  const handleCreateAndAccept = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) return;
    setNewUserError(null);
    setCreatingAccount(true);
    try {
      await apiFetch(`/api/invitations/${encodeURIComponent(token)}/accept-new`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fullName, email, password }),
      });
      toast.success(t("welcome"));
      window.location.href = "/dashboard";
    } catch (err) {
      setNewUserError(
        err instanceof ApiClientError
          ? err.message
          : err instanceof Error
            ? err.message
            : t("acceptFailed"),
      );
      setCreatingAccount(false);
    }
  };

  const handleSignOutAndRetry = useCallback(async () => {
    setSigningOut(true);
    try {
      await fetch("/api/auth/logout", { method: "POST" });
      window.location.reload();
    } catch (err) {
      console.error("[join] sign-out error:", err);
      toast.error(t("signOutFailed"));
      setSigningOut(false);
    }
  }, [t]);

  let content: React.ReactNode;

  if (peek === null || authedUserId === undefined) {
    content = (
      <Card className="w-full max-w-md border-border bg-card">
        <CardContent className="flex flex-col items-center gap-3 py-12">
          <Loader2 className="size-6 animate-spin text-primary" />
          <p className="text-sm text-muted-foreground">{t("verifying")}</p>
        </CardContent>
      </Card>
    );
  } else if (!peek.ok) {
    const failKey = FAIL_KEY[peek.reason];
    content = (
      <Card className="w-full max-w-md border-border bg-card">
        <CardHeader className="items-center text-center">
          <div className="mb-2 flex h-12 w-12 items-center justify-center rounded-xl bg-red-500/10">
            <MailX className="h-6 w-6 text-red-400" />
          </div>
          <CardTitle className="text-xl text-foreground">
            {t(`fail.${failKey}Title`)}
          </CardTitle>
          <CardDescription className="text-muted-foreground">
            {t(`fail.${failKey}Body`)}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-2">
          {RETRYABLE_PEEK_FAIL_REASONS.has(peek.reason) ? (
            <>
              <Button
                onClick={loadPeekAndAuth}
                className="w-full bg-primary text-primary-foreground hover:bg-primary/90"
              >
                {t("tryAgain")}
              </Button>
              <Link to="/login">
                <Button
                  variant="outline"
                  className="w-full border-border text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  {t("signIn")}
                </Button>
              </Link>
            </>
          ) : (
            <Link to="/login">
              <Button className="w-full bg-primary text-primary-foreground hover:bg-primary/90">
                {t("signIn")}
              </Button>
            </Link>
          )}
        </CardContent>
      </Card>
    );
  } else {
    const inviteHeader = (
      <CardHeader className="items-center text-center">
        <div className="mb-2 flex h-12 w-12 items-center justify-center rounded-xl bg-primary/10">
          <UsersRound className="h-6 w-6 text-primary" />
        </div>
        <CardTitle className="text-xl text-foreground">
          {t.rich("invitedTo", {
            name: peek.account_name,
            account: (chunks) => <span className="text-primary">{chunks}</span>,
          })}
        </CardTitle>
        <CardDescription className="text-muted-foreground">
          {t.rich("joinAs", {
            role: tRoles(peek.role),
            date: new Date(peek.expires_at).toLocaleDateString(undefined, {
              year: "numeric",
              month: "short",
              day: "numeric",
            }),
            badge: (chunks) => (
              <span className="inline-flex items-center gap-1 text-foreground">
                <ShieldCheck className="size-3.5 text-primary" />
                {chunks}
              </span>
            ),
          })}
        </CardDescription>
      </CardHeader>
    );

    if (authedUserId) {
      content = (
        <>
          <Card className="w-full max-w-md border-border bg-card">
            {inviteHeader}
            <CardContent className="flex flex-col gap-3">
              <Button
                onClick={handleAccept}
                disabled={accepting}
                className="w-full bg-primary text-primary-foreground hover:bg-primary/90"
              >
                {accepting ? (
                  <>
                    <Loader2 className="size-4 animate-spin" />
                    {t("accepting")}
                  </>
                ) : (
                  <>
                    <CheckCircle className="size-4" />
                    {t("acceptInvitation")}
                  </>
                )}
              </Button>
              <p className="text-center text-xs text-muted-foreground">
                {t("acceptNote", { name: peek.account_name })}
              </p>
            </CardContent>
          </Card>

          <Dialog
            open={conflictMessage !== null}
            onOpenChange={(open) => {
              if (!open) setConflictMessage(null);
            }}
          >
            <DialogContent className="bg-popover border-border sm:max-w-md">
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2 text-popover-foreground">
                  <AlertTriangle className="size-4 text-amber-400" />
                  {t("conflictTitle", { name: peek.account_name })}
                </DialogTitle>
                <DialogDescription className="text-muted-foreground">
                  {conflictMessage}
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-2 py-2 text-xs text-muted-foreground">
                <p>
                  {t.rich("conflictBody", {
                    name: peek.account_name,
                    account: (chunks) => (
                      <span className="text-popover-foreground">{chunks}</span>
                    ),
                  })}
                </p>
              </div>
              <DialogFooter className="bg-popover border-border">
                <Button
                  variant="outline"
                  onClick={() => setConflictMessage(null)}
                  className="border-border text-popover-foreground hover:bg-muted"
                >
                  {t("staySignedIn")}
                </Button>
                <Button
                  onClick={handleSignOutAndRetry}
                  disabled={signingOut}
                  className="bg-primary text-primary-foreground hover:bg-primary/90"
                >
                  {signingOut ? (
                    <>
                      <Loader2 className="size-4 animate-spin" />
                      {t("signingOut")}
                    </>
                  ) : (
                    t("signOutSwitch")
                  )}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </>
      );
    } else {
      content = (
        <Card className="w-full max-w-md border-border bg-card">
          {inviteHeader}
          <CardContent className="flex flex-col gap-4">
            <form onSubmit={handleCreateAndAccept} className="flex flex-col gap-3">
              {newUserError && (
                <div className="rounded-lg border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-400">
                  {newUserError}
                </div>
              )}
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="fullName" className="text-muted-foreground">
                  Full name
                </Label>
                <Input
                  id="fullName"
                  type="text"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Alex Rivera"
                  required
                  className="border-border bg-muted text-foreground"
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="inviteEmail" className="text-muted-foreground">
                  Email
                </Label>
                <Input
                  id="inviteEmail"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="alex@company.com"
                  required
                  className="border-border bg-muted text-foreground"
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="invitePassword" className="text-muted-foreground">
                  Password
                </Label>
                <Input
                  id="invitePassword"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Minimum 6 characters"
                  minLength={6}
                  required
                  className="border-border bg-muted text-foreground"
                />
              </div>
              <Button
                type="submit"
                disabled={creatingAccount}
                className="mt-1 w-full bg-primary text-primary-foreground hover:bg-primary/90"
              >
                {creatingAccount ? (
                  <>
                    <Loader2 className="size-4 animate-spin" />
                    {t("accepting")}
                  </>
                ) : (
                  t("acceptInvitation")
                )}
              </Button>
            </form>

            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <div className="h-px flex-1 bg-border" />
              <span>or</span>
              <div className="h-px flex-1 bg-border" />
            </div>

            <Link to="/login" search={{ invite: token }}>
              <Button
                variant="outline"
                className="w-full border-border text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                {t("signIn")}
              </Button>
            </Link>
          </CardContent>
        </Card>
      );
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4 py-8">
      {content}
    </div>
  );
}
