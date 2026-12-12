"use client";

import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "use-intl";
import { useAuth, type ClientNumberRole } from "@/hooks/use-auth";
import { apiFetch, ApiClientError } from "@/lib/api-client";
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
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import type {
  NumberIdentityDto,
  NumberMemberDto,
  NumberSettingsDto,
} from "./shared";

export function NumberRoutingTab({
  numberId,
  settings,
  onSaved,
}: {
  numberId: string;
  settings: NumberSettingsDto;
  onSaved: (next: { number: NumberIdentityDto; settings: NumberSettingsDto }) => void;
}) {
  const t = useTranslations("Settings.numbers");
  const tRoles = useTranslations("Numbers.roles");
  const { refreshProfile } = useAuth();

  const [mode, setMode] = useState<"off" | "round_robin" | "least_busy">(
    settings.auto_assign_mode,
  );
  const [eligibleIds, setEligibleIds] = useState<string[]>(
    settings.auto_assign_eligible_user_ids ?? [],
  );
  const [replyTarget, setReplyTarget] = useState(
    settings.reply_target_minutes ? String(settings.reply_target_minutes) : "",
  );
  const [candidates, setCandidates] = useState<NumberMemberDto[]>([]);
  const [loadingMembers, setLoadingMembers] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoadingMembers(true);
    apiFetch<{ members: NumberMemberDto[] }>(
      `/api/whatsapp/numbers/${numberId}/members`,
      { cache: "no-store" },
    )
      .then((res) => {
        if (cancelled) return;
        const assignable = (res.members ?? []).filter(
          (m) =>
            m.role === "admin" || m.role === "manager" || m.role === "agent",
        );
        setCandidates(assignable);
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
  }, [numberId, t]);

  function toggleEligible(userId: string, checked: boolean) {
    setEligibleIds((prev) =>
      checked
        ? [...new Set([...prev, userId])]
        : prev.filter((id) => id !== userId),
    );
  }

  async function handleSave() {
    const trimmedTarget = replyTarget.trim();
    const targetNum = trimmedTarget ? Number(trimmedTarget) : null;
    if (
      targetNum !== null &&
      (!Number.isInteger(targetNum) || targetNum < 1 || targetNum > 1440)
    ) {
      toast.error(t("wizard.invalidReplyTarget"));
      return;
    }

    setSaving(true);
    try {
      const res = await apiFetch<{
        number: NumberIdentityDto;
        settings: NumberSettingsDto;
      }>(`/api/whatsapp/numbers/${numberId}/settings`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          auto_assign_mode: mode,
          auto_assign_eligible_user_ids: eligibleIds,
          reply_target_minutes: targetNum,
        }),
      });
      onSaved(res);
      await refreshProfile();
      toast.success(t("savedToast"));
    } catch (err) {
      toast.error(
        err instanceof ApiClientError ? err.message : t("saveFailed"),
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>{t("routing.title")}</CardTitle>
          <CardDescription>{t("routing.desc")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <RadioGroup
            value={mode}
            onValueChange={(v) =>
              setMode(v as "off" | "round_robin" | "least_busy")
            }
            className="space-y-2"
          >
            {(["off", "round_robin", "least_busy"] as const).map((m) => (
              <label
                key={m}
                className="flex cursor-pointer items-start gap-3 rounded-lg border border-border p-3 hover:bg-muted/40"
              >
                <RadioGroupItem value={m} className="mt-0.5" />
                <div>
                  <p className="text-sm font-medium text-foreground">
                    {t(`routing.modes.${m}`)}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {t(`routing.modeDescs.${m}`)}
                  </p>
                </div>
              </label>
            ))}
          </RadioGroup>

          {mode !== "off" ? (
            <div className="space-y-2">
              <Label>{t("routing.eligibleAgents")}</Label>
              <p className="text-xs text-muted-foreground">
                {t("routing.eligibleAgentsHint")}
              </p>
              {loadingMembers ? (
                <div className="py-4">
                  <Loader2 className="size-4 animate-spin text-primary" />
                </div>
              ) : candidates.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  {t("routing.noEligibleAgents")}
                </p>
              ) : (
                <div className="divide-y divide-border rounded-lg border border-border">
                  {candidates.map((m) => (
                    <label
                      key={m.user_id}
                      className="flex cursor-pointer items-center justify-between gap-3 px-3.5 py-2.5 text-sm"
                    >
                      <span className="flex items-center gap-2.5">
                        <Checkbox
                          checked={eligibleIds.includes(m.user_id)}
                          onCheckedChange={(v) =>
                            toggleEligible(m.user_id, Boolean(v))
                          }
                        />
                        <span>{m.full_name || m.email || m.user_id}</span>
                      </span>
                      {m.role ? (
                        <Badge variant="outline" className="text-[10px]">
                          {tRoles(m.role as ClientNumberRole)}
                        </Badge>
                      ) : null}
                    </label>
                  ))}
                </div>
              )}
            </div>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t("routing.slaTitle")}</CardTitle>
          <CardDescription>{t("routing.slaDesc")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="max-w-xs space-y-1.5">
            <Label htmlFor="ns-sla">{t("replyTargetLabel")}</Label>
            <Input
              id="ns-sla"
              type="number"
              min={1}
              max={1440}
              value={replyTarget}
              onChange={(e) => setReplyTarget(e.target.value)}
              placeholder={t("replyTargetPlaceholder")}
            />
          </div>
          <div className="flex justify-end">
            <Button onClick={() => void handleSave()} disabled={saving}>
              {saving ? <Loader2 className="size-4 animate-spin" /> : null}
              {t("saveChanges")}
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
