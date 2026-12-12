"use client";

import { useEffect, useState } from "react";
import {
  CheckCircle2,
  Copy,
  Dices,
  Eye,
  EyeOff,
  Link2,
  Loader2,
  MessageCircle,
  UserPlus,
} from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "use-intl";
import { useAuth, type ClientNumberRole } from "@/hooks/use-auth";
import { apiFetch, ApiClientError } from "@/lib/api-client";
import { Button, buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  grantsRecordToArray,
  NumberAccessMatrix,
} from "./number-access-matrix";

const EXPIRY_OPTIONS = [
  { value: "1", labelKey: "days1" },
  { value: "7", labelKey: "days7" },
  { value: "30", labelKey: "days30" },
] as const;

const MAX_LABEL_LEN = 80;

function generateTempPassword(length = 12): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789!@#$";
  const arr = new Uint32Array(length);
  crypto.getRandomValues(arr);
  return Array.from(arr, (n) => chars[n % chars.length]).join("");
}

type ResultState =
  | {
      kind: "invite";
      url: string;
      expiresInDays: number;
      accountName: string;
    }
  | {
      kind: "direct";
      fullName: string;
      email: string;
      password: string;
      requirePasswordChange: boolean;
    };

export function AddUserDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: () => void;
}) {
  const t = useTranslations("Settings.addUser");
  const tInvite = useTranslations("Settings.invite");
  const { account, numbers } = useAuth();

  const [tab, setTab] = useState<"direct" | "invite">("direct");
  const [workspaceRole, setWorkspaceRole] = useState<"admin" | "member">(
    "member",
  );
  const [grants, setGrants] = useState<Record<string, ClientNumberRole | "none">>(
    {},
  );

  // Direct create fields
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [requirePasswordChange, setRequirePasswordChange] = useState(true);

  // Invite link fields
  const [expiry, setExpiry] = useState("7");
  const [label, setLabel] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<ResultState | null>(null);

  useEffect(() => {
    if (!open) return;
    setGrants((prev) => {
      if (Object.keys(prev).length > 0) return prev;
      if (numbers.length === 1) {
        return { [numbers[0].id]: "agent" };
      }
      return {};
    });
  }, [open, numbers]);

  function reset() {
    setTab("direct");
    setWorkspaceRole("member");
    setGrants(numbers.length === 1 ? { [numbers[0].id]: "agent" } : {});
    setFullName("");
    setEmail("");
    setPassword("");
    setShowPassword(false);
    setRequirePasswordChange(true);
    setExpiry("7");
    setLabel("");
    setSubmitting(false);
    setResult(null);
  }

  const grantList = grantsRecordToArray(grants);
  const hasValidAccess =
    workspaceRole === "admin" || grantList.length > 0;

  async function handleSubmit() {
    if (!hasValidAccess) {
      toast.error(t("memberNeedsOneNumber"));
      return;
    }

    if (tab === "direct") {
      if (!fullName.trim() || !email.trim() || !password) {
        toast.error(t("directFieldsRequired"));
        return;
      }
      setSubmitting(true);
      try {
        await apiFetch("/api/account/members", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            full_name: fullName.trim(),
            email: email.trim(),
            password,
            require_password_change: requirePasswordChange,
            workspace_role: workspaceRole,
            numbers: workspaceRole === "admin" ? [] : grantList,
          }),
        });
        setResult({
          kind: "direct",
          fullName: fullName.trim(),
          email: email.trim().toLowerCase(),
          password,
          requirePasswordChange,
        });
        onCreated();
      } catch (err) {
        toast.error(
          err instanceof ApiClientError ? err.message : t("createUserFailed"),
        );
      } finally {
        setSubmitting(false);
      }
      return;
    }

    const trimmedLabel = label.trim();
    if (trimmedLabel.length > MAX_LABEL_LEN) {
      toast.error(tInvite("labelTooLong", { max: MAX_LABEL_LEN }));
      return;
    }

    setSubmitting(true);
    try {
      const data = await apiFetch<{ url: string; expiresInDays: number }>(
        "/api/account/invitations",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            workspace_role: workspaceRole,
            number_access: workspaceRole === "admin" ? [] : grantList,
            expiresInDays: Number(expiry),
            label: trimmedLabel || undefined,
          }),
        },
      );
      setResult({
        kind: "invite",
        url: data.url,
        expiresInDays: data.expiresInDays,
        accountName: account?.name ?? tInvite("fallbackAccountName"),
      });
      onCreated();
    } catch (err) {
      toast.error(
        err instanceof ApiClientError ? err.message : tInvite("createFailed"),
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function copyText(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(tInvite("copied"));
    } catch {
      toast.error(tInvite("clipboardBlocked"));
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) reset();
        onOpenChange(next);
      }}
    >
      <DialogContent className="bg-popover border-border sm:max-w-lg max-h-[90vh] overflow-y-auto">
        {result ? (
          result.kind === "direct" ? (
            <>
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2 text-popover-foreground">
                  <CheckCircle2 className="size-4 text-emerald-500" />
                  {t("directCreatedTitle")}
                </DialogTitle>
                <DialogDescription className="text-muted-foreground">
                  {t("directCreatedDesc", { name: result.fullName })}
                </DialogDescription>
              </DialogHeader>

              <div className="space-y-3 py-2 text-sm">
                <div className="space-y-1">
                  <Label>{t("emailLabel")}</Label>
                  <div className="flex gap-2">
                    <Input readOnly value={result.email} />
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      onClick={() => void copyText(result.email)}
                    >
                      <Copy className="size-4" />
                    </Button>
                  </div>
                </div>

                <div className="space-y-1">
                  <Label>{t("tempPasswordLabel")}</Label>
                  <div className="flex gap-2">
                    <Input
                      readOnly
                      value={result.password}
                      className="font-mono"
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      onClick={() => void copyText(result.password)}
                    >
                      <Copy className="size-4" />
                    </Button>
                  </div>
                </div>

                <Button
                  type="button"
                  variant="outline"
                  className="w-full"
                  onClick={() =>
                    void copyText(
                      `Email: ${result.email}\nPassword: ${result.password}`,
                    )
                  }
                >
                  <Copy className="size-4" />
                  {t("copyBoth")}
                </Button>

                <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-200">
                  {t("passwordShownOnce")}
                </div>
              </div>

              <DialogFooter>
                <Button onClick={() => onOpenChange(false)}>
                  {tInvite("done")}
                </Button>
              </DialogFooter>
            </>
          ) : (
            <>
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2 text-popover-foreground">
                  <CheckCircle2 className="size-4 text-emerald-500" />
                  {tInvite("inviteCreated")}
                </DialogTitle>
                <DialogDescription className="text-muted-foreground">
                  {t("inviteCreatedDesc", { days: result.expiresInDays })}
                </DialogDescription>
              </DialogHeader>

              <div className="space-y-3 py-2">
                <Label>{tInvite("inviteLink")}</Label>
                <div className="flex gap-2">
                  <Input
                    readOnly
                    value={result.url}
                    className="font-mono text-xs"
                    onFocus={(e) => e.currentTarget.select()}
                  />
                  <Button
                    type="button"
                    onClick={() => void copyText(result.url)}
                    className="shrink-0"
                  >
                    <Copy className="size-4" />
                    {tInvite("copy")}
                  </Button>
                </div>

                <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-200">
                  <strong>{tInvite("saveLinkNow")}</strong>{" "}
                  {tInvite("saveLinkHint")}
                </div>

                <a
                  href={`https://wa.me/?text=${encodeURIComponent(
                    tInvite("whatsappMessage", {
                      accountName: result.accountName,
                      expiresInDays: result.expiresInDays,
                      url: result.url,
                    }),
                  )}`}
                  target="_blank"
                  rel="noreferrer noopener"
                  className={buttonVariants({
                    variant: "outline",
                    className: "w-full",
                  })}
                >
                  <MessageCircle className="size-4" />
                  {tInvite("sendViaWhatsApp")}
                </a>
              </div>

              <DialogFooter>
                <Button onClick={() => onOpenChange(false)}>
                  {tInvite("done")}
                </Button>
              </DialogFooter>
            </>
          )
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>{t("title")}</DialogTitle>
              <DialogDescription>{t("description")}</DialogDescription>
            </DialogHeader>

            <Tabs
              value={tab}
              onValueChange={(v) => v && setTab(v as "direct" | "invite")}
            >
              <TabsList className="w-full">
                <TabsTrigger value="direct" className="flex-1">
                  <UserPlus className="size-3.5" />
                  {t("tabDirect")}
                </TabsTrigger>
                <TabsTrigger value="invite" className="flex-1">
                  <Link2 className="size-3.5" />
                  {t("tabInvite")}
                </TabsTrigger>
              </TabsList>

              <TabsContent value="direct" className="mt-4 space-y-3">
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="au-name">{t("fullNameLabel")}</Label>
                    <Input
                      id="au-name"
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      placeholder={t("fullNamePlaceholder")}
                      maxLength={120}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="au-email">{t("emailLabel")}</Label>
                    <Input
                      id="au-email"
                      type="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder={t("emailPlaceholder")}
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="au-pw">{t("tempPasswordLabel")}</Label>
                  <div className="flex gap-2">
                    <Input
                      id="au-pw"
                      type={showPassword ? "text" : "password"}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder={t("tempPasswordPlaceholder")}
                      className="font-mono"
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      onClick={() => setShowPassword((v) => !v)}
                    >
                      {showPassword ? (
                        <EyeOff className="size-4" />
                      ) : (
                        <Eye className="size-4" />
                      )}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setPassword(generateTempPassword());
                        setShowPassword(true);
                      }}
                    >
                      <Dices className="size-3.5" />
                      {t("generate")}
                    </Button>
                  </div>
                </div>

                <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground">
                  <Checkbox
                    checked={requirePasswordChange}
                    onCheckedChange={(v) =>
                      setRequirePasswordChange(Boolean(v))
                    }
                  />
                  <span>{t("requirePasswordChange")}</span>
                </label>
              </TabsContent>

              <TabsContent value="invite" className="mt-4 space-y-3">
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label>{tInvite("validForLabel")}</Label>
                    <Select
                      value={expiry}
                      onValueChange={(v) => v && setExpiry(v)}
                    >
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {EXPIRY_OPTIONS.map((opt) => (
                          <SelectItem key={opt.value} value={opt.value}>
                            {tInvite(opt.labelKey)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <Label>{tInvite("labelTitle")}</Label>
                    <Input
                      value={label}
                      onChange={(e) => setLabel(e.target.value)}
                      placeholder={tInvite("labelPlaceholder")}
                      maxLength={MAX_LABEL_LEN}
                    />
                  </div>
                </div>
                <p className="text-xs text-muted-foreground">
                  {t("invitePresetHint")}
                </p>
              </TabsContent>
            </Tabs>

            <div className="border-t border-border pt-3">
              <NumberAccessMatrix
                numbers={numbers}
                workspaceRole={workspaceRole}
                onWorkspaceRoleChange={setWorkspaceRole}
                grants={grants}
                onGrantChange={(id, r) =>
                  setGrants((prev) => ({ ...prev, [id]: r }))
                }
                onSelectAllAgent={() => {
                  const all: Record<string, ClientNumberRole> = {};
                  for (const n of numbers) all[n.id] = "agent";
                  setGrants(all);
                }}
              />
            </div>

            <DialogFooter>
              <Button
                variant="outline"
                onClick={() => onOpenChange(false)}
                disabled={submitting}
              >
                {tInvite("cancel")}
              </Button>
              <Button
                onClick={() => void handleSubmit()}
                disabled={submitting || !hasValidAccess}
              >
                {submitting ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : null}
                {tab === "direct" ? t("createUserBtn") : tInvite("generateLink")}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
