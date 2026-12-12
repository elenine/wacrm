"use client";

import { useState } from "react";
import { Loader2, Plus, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "use-intl";
import { useAuth } from "@/hooks/use-auth";
import { apiFetch, ApiClientError } from "@/lib/api-client";
import {
  DAY_KEYS,
  parseBusinessHours,
  type BusinessHours,
  type DayKey,
} from "@/lib/numbers/business-hours";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  COMMON_TIMEZONES,
  type NumberIdentityDto,
  type NumberSettingsDto,
} from "./shared";

const MAX_RANGES = 3;

export function NumberHoursTab({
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

  const [enabled, setEnabled] = useState(settings.business_hours_enabled);
  const [timezone, setTimezone] = useState(settings.timezone);
  const [hours, setHours] = useState<BusinessHours>(
    settings.business_hours ?? {},
  );
  const [closedDates, setClosedDates] = useState<string[]>(
    settings.closed_dates ?? [],
  );
  const [newClosedDate, setNewClosedDate] = useState("");
  const [awayEnabled, setAwayEnabled] = useState(settings.away_message_enabled);
  const [awayText, setAwayText] = useState(settings.away_message_text ?? "");
  const [saving, setSaving] = useState(false);

  function toggleDay(day: DayKey, open: boolean) {
    setHours((prev) => {
      const next = { ...prev };
      if (open) {
        next[day] =
          prev[day] && prev[day]!.length > 0
            ? prev[day]
            : [{ from: "09:00", to: "17:00" }];
      } else {
        delete next[day];
      }
      return next;
    });
  }

  function updateRange(
    day: DayKey,
    idx: number,
    field: "from" | "to",
    val: string,
  ) {
    setHours((prev) => {
      const list = [...(prev[day] ?? [])];
      list[idx] = { ...list[idx], [field]: val };
      return { ...prev, [day]: list };
    });
  }

  function addRange(day: DayKey) {
    setHours((prev) => {
      const list = [...(prev[day] ?? [])];
      if (list.length >= MAX_RANGES) return prev;
      list.push({ from: "13:00", to: "18:00" });
      return { ...prev, [day]: list };
    });
  }

  function removeRange(day: DayKey, idx: number) {
    setHours((prev) => {
      const list = [...(prev[day] ?? [])];
      list.splice(idx, 1);
      const next = { ...prev };
      if (list.length === 0) delete next[day];
      else next[day] = list;
      return next;
    });
  }

  function handleAddClosedDate() {
    const val = newClosedDate.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(val)) return;
    if (!closedDates.includes(val)) {
      setClosedDates((prev) => [...prev, val].sort());
    }
    setNewClosedDate("");
  }

  async function handleSave() {
    const parsed = parseBusinessHours(hours);
    if (!parsed.ok) {
      toast.error(parsed.error);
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
          business_hours_enabled: enabled,
          timezone,
          business_hours: parsed.value,
          closed_dates: closedDates,
          away_message_enabled: awayEnabled,
          away_message_text: awayText.trim() || null,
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
          <div className="flex items-start justify-between gap-4">
            <div>
              <CardTitle>{t("hours.title")}</CardTitle>
              <CardDescription>{t("hours.desc")}</CardDescription>
            </div>
            <Switch checked={enabled} onCheckedChange={setEnabled} />
          </div>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="max-w-xs space-y-1.5">
            <Label>{t("timezoneLabel")}</Label>
            <Select value={timezone} onValueChange={(v) => v && setTimezone(v)}>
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

          {enabled ? (
            <div className="divide-y divide-border rounded-lg border border-border">
              {DAY_KEYS.map((day) => {
                const ranges = hours[day] ?? [];
                const isOpen = ranges.length > 0;
                return (
                  <div key={day} className="space-y-2 p-3">
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-3">
                        <Switch
                          checked={isOpen}
                          onCheckedChange={(v) => toggleDay(day, v)}
                        />
                        <span className="w-24 text-sm font-medium text-foreground">
                          {t(`hours.days.${day}`)}
                        </span>
                      </div>
                      {!isOpen ? (
                        <span className="text-xs text-muted-foreground">
                          {t("hours.closed")}
                        </span>
                      ) : ranges.length < MAX_RANGES ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          onClick={() => addRange(day)}
                        >
                          <Plus className="size-3" />
                          {t("hours.addRange")}
                        </Button>
                      ) : null}
                    </div>

                    {isOpen ? (
                      <div className="space-y-2 pl-12">
                        {ranges.map((r, idx) => (
                          <div key={idx} className="flex items-center gap-2">
                            <Input
                              type="time"
                              value={r.from}
                              onChange={(e) =>
                                updateRange(day, idx, "from", e.target.value)
                              }
                              className="w-32"
                            />
                            <span className="text-xs text-muted-foreground">
                              –
                            </span>
                            <Input
                              type="time"
                              value={r.to}
                              onChange={(e) =>
                                updateRange(day, idx, "to", e.target.value)
                              }
                              className="w-32"
                            />
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-xs"
                              onClick={() => removeRange(day, idx)}
                              aria-label={t("hours.removeRange")}
                            >
                              <Trash2 className="size-3.5 text-muted-foreground" />
                            </Button>
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ) : null}

          {enabled ? (
            <div className="space-y-2">
              <Label>{t("hours.closedDates")}</Label>
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  type="date"
                  value={newClosedDate}
                  onChange={(e) => setNewClosedDate(e.target.value)}
                  className="w-44"
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleAddClosedDate}
                  disabled={!newClosedDate}
                >
                  <Plus className="size-3.5" />
                  {t("hours.addClosedDate")}
                </Button>
              </div>
              {closedDates.length > 0 ? (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {closedDates.map((d) => (
                    <Badge key={d} variant="secondary" className="gap-1">
                      {d}
                      <button
                        type="button"
                        onClick={() =>
                          setClosedDates((prev) => prev.filter((x) => x !== d))
                        }
                        aria-label={d}
                      >
                        <X className="size-3" />
                      </button>
                    </Badge>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="flex items-start justify-between gap-4">
            <div>
              <CardTitle>{t("hours.awayTitle")}</CardTitle>
              <CardDescription>{t("hours.awayDesc")}</CardDescription>
            </div>
            <Switch checked={awayEnabled} onCheckedChange={setAwayEnabled} />
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <Textarea
            rows={4}
            value={awayText}
            onChange={(e) => setAwayText(e.target.value)}
            placeholder={t("hours.awayPlaceholder")}
            maxLength={1000}
            disabled={!awayEnabled}
          />
          <p className="text-xs text-muted-foreground">
            {t("hours.awayThrottleHint")}
          </p>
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
