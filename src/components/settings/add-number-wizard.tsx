"use client";

import { useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  Eye,
  EyeOff,
  Loader2,
  ShieldCheck,
} from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "use-intl";
import { useAuth, type ClientNumberRole } from "@/hooks/use-auth";
import { apiFetch, ApiClientError } from "@/lib/api-client";
import type { NumberColor } from "@/lib/numbers/colors";
import { cn } from "@/lib/utils";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  COMMON_TIMEZONES,
  ColorSwatchPicker,
  type NumberMemberDto,
} from "./number-settings/shared";

interface ConnectResponse {
  success: boolean;
  saved?: boolean;
  config_id?: string;
  registered?: boolean;
  error?: string;
  meta?: {
    code?: number | null;
    subcode?: number | null;
    fbtrace_id?: string | null;
    step?: string;
    message?: string | null;
  } | null;
}

export function AddNumberWizard({
  onCancel,
  onCreated,
}: {
  onCancel: () => void;
  onCreated: (id: string) => void;
}) {
  const t = useTranslations("Settings.numbers");
  const tRoles = useTranslations("Numbers.roles");
  const { numbers: existingNumbers, refreshProfile } = useAuth();

  const [step, setStep] = useState<1 | 2 | 3>(1);

  // Step 1 — Meta connection
  const [label, setLabel] = useState("");
  const [phoneNumberId, setPhoneNumberId] = useState("");
  const [wabaId, setWabaId] = useState("");
  const [accessToken, setAccessToken] = useState("");
  const [showToken, setShowToken] = useState(false);
  const [verifyToken, setVerifyToken] = useState("");
  const [pin, setPin] = useState("");
  const [isDefault, setIsDefault] = useState(existingNumbers.length === 0);
  const [connecting, setConnecting] = useState(false);
  const [connectError, setConnectError] = useState<{
    message: string;
    meta?: ConnectResponse["meta"];
  } | null>(null);
  const [createdId, setCreatedId] = useState<string | null>(null);
  const [regWarning, setRegWarning] = useState<string | null>(null);

  // Step 2 — Identity & defaults
  const [color, setColor] = useState<NumberColor>("violet");
  const [timezone, setTimezone] = useState("UTC");
  const [replyTargetMinutes, setReplyTargetMinutes] = useState("");
  const [savingStep2, setSavingStep2] = useState(false);

  // Step 3 — Team access
  const [members, setMembers] = useState<NumberMemberDto[]>([]);
  const [loadingMembers, setLoadingMembers] = useState(false);
  const [roleByUser, setRoleByUser] = useState<
    Record<string, ClientNumberRole | "none">
  >({});
  const [savingAccess, setSavingAccess] = useState(false);

  useEffect(() => {
    if (step !== 3 || !createdId) return;
    let cancelled = false;
    setLoadingMembers(true);
    apiFetch<{ members: NumberMemberDto[] }>(
      `/api/whatsapp/numbers/${createdId}/members`,
    )
      .then((res) => {
        if (cancelled) return;
        setMembers(res.members ?? []);
        const init: Record<string, ClientNumberRole | "none"> = {};
        for (const m of res.members ?? []) {
          if (!m.locked) init[m.user_id] = m.role && m.role !== "admin" ? m.role : "none";
        }
        setRoleByUser(init);
      })
      .catch(() => {
        if (!cancelled) toast.error(t("loadMembersFailed"));
      })
      .finally(() => {
        if (!cancelled) setLoadingMembers(false);
      });
    return () => {
      cancelled = true;
    };
  }, [step, createdId, t]);

  async function handleConnect() {
    setConnectError(null);
    if (!phoneNumberId.trim() || !accessToken.trim()) {
      setConnectError({ message: t("wizard.credentialsRequired") });
      return;
    }
    setConnecting(true);
    try {
      const res = await fetch("/api/whatsapp/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          create_new: true,
          label: label.trim() || null,
          phone_number_id: phoneNumberId.trim(),
          waba_id: wabaId.trim() || null,
          access_token: accessToken.trim(),
          verify_token: verifyToken.trim() || undefined,
          pin: pin.trim() || undefined,
          is_default: isDefault,
        }),
      });
      const payload = (await res.json().catch(() => ({}))) as ConnectResponse;

      if (!res.ok || (!payload.saved && !payload.config_id)) {
        setConnectError({
          message: payload.error || t("wizard.connectFailed"),
          meta: payload.meta ?? null,
        });
        return;
      }

      const id = payload.config_id ?? null;
      if (!id) {
        setConnectError({ message: t("wizard.connectFailed") });
        return;
      }
      setCreatedId(id);
      if (payload.registered === false) {
        setRegWarning(payload.error || t("wizard.regPendingWarning"));
      }
      toast.success(t("wizard.connectedToast"));
      await refreshProfile();
      setStep(2);
    } catch (err) {
      setConnectError({
        message:
          err instanceof Error ? err.message : t("wizard.connectFailed"),
      });
    } finally {
      setConnecting(false);
    }
  }

  async function handleSaveIdentity(skip = false) {
    if (!createdId) return;
    if (skip) {
      setStep(3);
      return;
    }
    const targetRaw = replyTargetMinutes.trim();
    const target = targetRaw ? Number(targetRaw) : null;
    if (
      target !== null &&
      (!Number.isInteger(target) || target < 1 || target > 1440)
    ) {
      toast.error(t("wizard.invalidReplyTarget"));
      return;
    }
    setSavingStep2(true);
    try {
      await apiFetch(`/api/whatsapp/numbers/${createdId}/settings`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          label: label.trim() || null,
          color,
          timezone,
          reply_target_minutes: target,
        }),
      });
      await refreshProfile();
      setStep(3);
    } catch (err) {
      toast.error(
        err instanceof ApiClientError ? err.message : t("saveFailed"),
      );
    } finally {
      setSavingStep2(false);
    }
  }

  async function handleFinish() {
    if (!createdId) return;
    setSavingAccess(true);
    try {
      const grants = Object.entries(roleByUser).filter(
        ([, role]) => role !== "none",
      );
      for (const [userId, role] of grants) {
        await apiFetch(`/api/whatsapp/numbers/${createdId}/members`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ user_id: userId, role }),
        });
      }
      await refreshProfile();
      toast.success(t("wizard.finishedToast"));
      onCreated(createdId);
    } catch (err) {
      toast.error(
        err instanceof ApiClientError ? err.message : t("saveFailed"),
      );
    } finally {
      setSavingAccess(false);
    }
  }

  return (
    <section className="mx-auto max-w-2xl space-y-6 animate-in fade-in-50 duration-200">
      <div className="flex items-center gap-3">
        <Button variant="ghost" size="sm" onClick={onCancel}>
          <ArrowLeft className="size-4" />
          {t("backToNumbers")}
        </Button>
        <h2 className="text-lg font-semibold text-foreground">
          {t("wizard.title")}
        </h2>
      </div>

      {/* Stepper */}
      <div className="grid grid-cols-3 gap-2">
        {([1, 2, 3] as const).map((s) => (
          <div
            key={s}
            className={cn(
              "flex items-center gap-2 rounded-lg border px-3 py-2 text-xs font-medium",
              step === s
                ? "border-primary bg-primary/10 text-primary"
                : step > s
                  ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-300"
                  : "border-border bg-card text-muted-foreground",
            )}
          >
            <span className="flex size-5 shrink-0 items-center justify-center rounded-full border border-current text-[11px]">
              {step > s ? <Check className="size-3" /> : s}
            </span>
            <span className="truncate">{t(`wizard.step${s}`)}</span>
          </div>
        ))}
      </div>

      {regWarning ? (
        <Alert className="border-amber-500/40 bg-amber-500/10">
          <AlertTriangle className="size-4 text-amber-500" />
          <AlertTitle>{t("statusRegPending")}</AlertTitle>
          <AlertDescription>{regWarning}</AlertDescription>
        </Alert>
      ) : null}

      {step === 1 ? (
        <Card>
          <CardHeader>
            <CardTitle>{t("wizard.step1Title")}</CardTitle>
            <CardDescription>{t("wizard.step1Desc")}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {connectError ? (
              <Alert variant="destructive">
                <AlertTitle>{t("wizard.connectErrorTitle")}</AlertTitle>
                <AlertDescription className="space-y-1">
                  <p>{connectError.message}</p>
                  {connectError.meta?.step || connectError.meta?.fbtrace_id ? (
                    <p className="text-xs opacity-80">
                      {connectError.meta.step ? `step=${connectError.meta.step}` : ""}
                      {connectError.meta.code ? ` · code=${connectError.meta.code}` : ""}
                      {connectError.meta.fbtrace_id
                        ? ` · trace=${connectError.meta.fbtrace_id}`
                        : ""}
                    </p>
                  ) : null}
                </AlertDescription>
              </Alert>
            ) : null}

            <div className="space-y-1.5">
              <Label htmlFor="wiz-label">{t("displayNameLabel")}</Label>
              <Input
                id="wiz-label"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder={t("displayNamePlaceholder")}
                maxLength={80}
              />
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="wiz-pnid">{t("wizard.phoneNumberId")}</Label>
                <Input
                  id="wiz-pnid"
                  value={phoneNumberId}
                  onChange={(e) => setPhoneNumberId(e.target.value)}
                  placeholder="104829371650284"
                  className="font-mono"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="wiz-waba">{t("wizard.wabaId")}</Label>
                <Input
                  id="wiz-waba"
                  value={wabaId}
                  onChange={(e) => setWabaId(e.target.value)}
                  placeholder="228193746501928"
                  className="font-mono"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="wiz-token">{t("wizard.accessToken")}</Label>
              <div className="flex gap-2">
                <Input
                  id="wiz-token"
                  type={showToken ? "text" : "password"}
                  value={accessToken}
                  onChange={(e) => setAccessToken(e.target.value)}
                  placeholder="EAAG..."
                  className="font-mono"
                />
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  onClick={() => setShowToken((v) => !v)}
                >
                  {showToken ? (
                    <EyeOff className="size-4" />
                  ) : (
                    <Eye className="size-4" />
                  )}
                </Button>
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="wiz-verify">{t("wizard.verifyToken")}</Label>
                <Input
                  id="wiz-verify"
                  value={verifyToken}
                  onChange={(e) => setVerifyToken(e.target.value)}
                  className="font-mono"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="wiz-pin">{t("wizard.pin")}</Label>
                <Input
                  id="wiz-pin"
                  type="password"
                  value={pin}
                  onChange={(e) => setPin(e.target.value)}
                  placeholder="123456"
                  maxLength={6}
                  className="font-mono"
                />
              </div>
            </div>

            {existingNumbers.length > 0 ? (
              <label className="flex items-center gap-2 text-sm text-foreground">
                <Checkbox
                  checked={isDefault}
                  onCheckedChange={(v) => setIsDefault(Boolean(v))}
                />
                <span>{t("wizard.makeDefault")}</span>
              </label>
            ) : null}

            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={onCancel} disabled={connecting}>
                {t("cancel")}
              </Button>
              <Button onClick={() => void handleConnect()} disabled={connecting}>
                {connecting ? (
                  <>
                    <Loader2 className="size-4 animate-spin" />
                    {t("wizard.connecting")}
                  </>
                ) : (
                  <>
                    {t("wizard.connectNext")}
                    <ArrowRight className="size-4" />
                  </>
                )}
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : null}

      {step === 2 ? (
        <Card>
          <CardHeader>
            <CardTitle>{t("wizard.step2Title")}</CardTitle>
            <CardDescription>{t("wizard.step2Desc")}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="wiz-label2">{t("displayNameLabel")}</Label>
              <Input
                id="wiz-label2"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                maxLength={80}
              />
            </div>

            <div className="space-y-2">
              <Label>{t("colorLabel")}</Label>
              <ColorSwatchPicker value={color} onChange={setColor} />
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label>{t("timezoneLabel")}</Label>
                <Select
                  value={timezone}
                  onValueChange={(v) => v && setTimezone(v)}
                >
                  <SelectTrigger>
                    <SelectValue>{timezone}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {COMMON_TIMEZONES.map((tz) => (
                      <SelectItem key={tz} value={tz}>
                        {tz}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="wiz-sla">{t("replyTargetLabel")}</Label>
                <Input
                  id="wiz-sla"
                  type="number"
                  min={1}
                  max={1440}
                  value={replyTargetMinutes}
                  onChange={(e) => setReplyTargetMinutes(e.target.value)}
                  placeholder={t("replyTargetPlaceholder")}
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Button
                variant="ghost"
                onClick={() => void handleSaveIdentity(true)}
                disabled={savingStep2}
              >
                {t("wizard.skip")}
              </Button>
              <Button
                onClick={() => void handleSaveIdentity(false)}
                disabled={savingStep2}
              >
                {savingStep2 ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : null}
                {t("wizard.saveContinue")}
                <ArrowRight className="size-4" />
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : null}

      {step === 3 ? (
        <Card>
          <CardHeader>
            <CardTitle>{t("wizard.step3Title")}</CardTitle>
            <CardDescription>{t("wizard.step3Desc")}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {loadingMembers ? (
              <div className="flex justify-center py-8">
                <Loader2 className="size-5 animate-spin text-primary" />
              </div>
            ) : (
              <div className="divide-y divide-border rounded-lg border border-border">
                {members.map((m) => (
                  <div
                    key={m.user_id}
                    className="flex items-center justify-between gap-3 px-3.5 py-2.5"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-foreground">
                        {m.full_name || m.email || m.user_id}
                      </p>
                      {m.email ? (
                        <p className="truncate text-xs text-muted-foreground">
                          {m.email}
                        </p>
                      ) : null}
                    </div>
                    {m.locked ? (
                      <Badge variant="outline" className="gap-1 text-xs">
                        <ShieldCheck className="size-3" />
                        {t("allNumbersLocked")}
                      </Badge>
                    ) : (
                      <Select
                        value={roleByUser[m.user_id] ?? "none"}
                        onValueChange={(v) =>
                          v &&
                          setRoleByUser((prev) => ({
                            ...prev,
                            [m.user_id]: v as ClientNumberRole | "none",
                          }))
                        }
                      >
                        <SelectTrigger className="w-36">
                          <SelectValue>
                            {roleByUser[m.user_id] &&
                            roleByUser[m.user_id] !== "none"
                              ? tRoles(roleByUser[m.user_id] as ClientNumberRole)
                              : t("noAccess")}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="none">{t("noAccess")}</SelectItem>
                          <SelectItem value="viewer">{tRoles("viewer")}</SelectItem>
                          <SelectItem value="agent">{tRoles("agent")}</SelectItem>
                          <SelectItem value="manager">
                            {tRoles("manager")}
                          </SelectItem>
                        </SelectContent>
                      </Select>
                    )}
                  </div>
                ))}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <Button
                variant="outline"
                onClick={() => createdId && onCreated(createdId)}
                disabled={savingAccess}
              >
                {t("wizard.skip")}
              </Button>
              <Button
                onClick={() => void handleFinish()}
                disabled={savingAccess}
              >
                {savingAccess ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : null}
                {t("wizard.finish")}
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : null}
    </section>
  );
}
