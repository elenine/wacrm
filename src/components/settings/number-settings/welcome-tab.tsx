"use client";

import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "use-intl";
import { useAuth } from "@/hooks/use-auth";
import { apiFetch, ApiClientError } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type { NumberIdentityDto, NumberSettingsDto } from "./shared";

interface FlowOption {
  id: string;
  name: string;
  status: string;
}

export function NumberWelcomeTab({
  numberId,
  settings,
  onSaved,
}: {
  numberId: string;
  settings: NumberSettingsDto;
  onSaved: (next: { number: NumberIdentityDto; settings: NumberSettingsDto }) => void;
}) {
  const t = useTranslations("Settings.numbers");
  const { refreshProfile } = useAuth();

  const [mode, setMode] = useState<"none" | "message" | "flow">(
    settings.welcome_mode,
  );
  const [messageText, setMessageText] = useState(
    settings.welcome_message_text ?? "",
  );
  const [flowId, setFlowId] = useState<string>(settings.welcome_flow_id ?? "");
  const [flows, setFlows] = useState<FlowOption[]>([]);
  const [loadingFlows, setLoadingFlows] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoadingFlows(true);
    apiFetch<{ flows: FlowOption[] }>(
      `/api/flows?wa=${encodeURIComponent(numberId)}`,
      { cache: "no-store" },
    )
      .then((res) => {
        if (!cancelled) {
          setFlows((res.flows ?? []).filter((f) => f.status === "active"));
        }
      })
      .catch(() => {
        if (!cancelled) setFlows([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingFlows(false);
      });
    return () => {
      cancelled = true;
    };
  }, [numberId]);

  async function handleSave() {
    if (mode === "flow" && !flowId) {
      toast.error(t("welcome.selectFlowRequired"));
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
          welcome_mode: mode,
          welcome_message_text: messageText.trim() || null,
          welcome_flow_id: mode === "flow" ? flowId : null,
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

  const selectedFlowName = flows.find((f) => f.id === flowId)?.name ?? "";

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("welcome.title")}</CardTitle>
        <CardDescription>{t("welcome.desc")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <RadioGroup
          value={mode}
          onValueChange={(v) => setMode(v as "none" | "message" | "flow")}
          className="space-y-2"
        >
          {(["none", "message", "flow"] as const).map((m) => (
            <label
              key={m}
              className="flex cursor-pointer items-start gap-3 rounded-lg border border-border p-3 hover:bg-muted/40"
            >
              <RadioGroupItem value={m} className="mt-0.5" />
              <div>
                <p className="text-sm font-medium text-foreground">
                  {t(`welcome.modes.${m}`)}
                </p>
                <p className="text-xs text-muted-foreground">
                  {t(`welcome.modeDescs.${m}`)}
                </p>
              </div>
            </label>
          ))}
        </RadioGroup>

        {mode === "message" ? (
          <div className="space-y-1.5">
            <Label htmlFor="ns-welcome-msg">{t("welcome.messageLabel")}</Label>
            <Textarea
              id="ns-welcome-msg"
              rows={4}
              value={messageText}
              onChange={(e) => setMessageText(e.target.value)}
              placeholder={t("welcome.messagePlaceholder")}
              maxLength={1000}
            />
          </div>
        ) : null}

        {mode === "flow" ? (
          <div className="space-y-1.5">
            <Label>{t("welcome.flowLabel")}</Label>
            {loadingFlows ? (
              <div className="py-2">
                <Loader2 className="size-4 animate-spin text-primary" />
              </div>
            ) : flows.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                {t("welcome.noActiveFlows")}
              </p>
            ) : (
              <Select value={flowId} onValueChange={(v) => v && setFlowId(v)}>
                <SelectTrigger className="max-w-sm">
                  <SelectValue placeholder={t("welcome.selectFlow")}>
                    {selectedFlowName || t("welcome.selectFlow")}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {flows.map((f) => (
                    <SelectItem key={f.id} value={f.id}>
                      {f.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
        ) : null}

        <div className="flex justify-end">
          <Button onClick={() => void handleSave()} disabled={saving}>
            {saving ? <Loader2 className="size-4 animate-spin" /> : null}
            {t("saveChanges")}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
