"use client";

import { useState } from "react";
import { Loader2, Star } from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "use-intl";
import { useAuth } from "@/hooks/use-auth";
import { apiFetch, ApiClientError } from "@/lib/api-client";
import type { NumberColor } from "@/lib/numbers/colors";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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
import {
  COMMON_TIMEZONES,
  ColorSwatchPicker,
  type NumberIdentityDto,
  type NumberSettingsDto,
} from "./shared";

export function NumberGeneralTab({
  numberId,
  identity,
  settings,
  onSaved,
}: {
  numberId: string;
  identity: NumberIdentityDto;
  settings: NumberSettingsDto;
  onSaved: (next: { number: NumberIdentityDto; settings: NumberSettingsDto }) => void;
}) {
  const t = useTranslations("Settings.numbers");
  const { isWorkspaceAdmin, refreshProfile } = useAuth();

  const [label, setLabel] = useState(identity.label ?? "");
  const [color, setColor] = useState<NumberColor>(settings.color);
  const [avatarUrl, setAvatarUrl] = useState(settings.avatar_url ?? "");
  const [timezone, setTimezone] = useState(settings.timezone);
  const [mirrorMedia, setMirrorMedia] = useState(identity.mirror_inbound_media);
  const [languagePicker, setLanguagePicker] = useState(
    identity.language_picker_enabled,
  );
  const [saving, setSaving] = useState(false);
  const [makingDefault, setMakingDefault] = useState(false);

  async function handleSave() {
    setSaving(true);
    try {
      const res = await apiFetch<{
        number: NumberIdentityDto;
        settings: NumberSettingsDto;
      }>(`/api/whatsapp/numbers/${numberId}/settings`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          label: label.trim() || null,
          color,
          avatar_url: avatarUrl.trim() || null,
          timezone,
          mirror_inbound_media: mirrorMedia,
          language_picker_enabled: languagePicker,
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

  async function handleMakeDefault() {
    setMakingDefault(true);
    try {
      const res = await apiFetch<{
        number: NumberIdentityDto;
        settings: NumberSettingsDto;
      }>(`/api/whatsapp/numbers/${numberId}/settings`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ is_default: true }),
      });
      onSaved(res);
      await refreshProfile();
      toast.success(t("defaultUpdatedToast"));
    } catch (err) {
      toast.error(
        err instanceof ApiClientError ? err.message : t("saveFailed"),
      );
    } finally {
      setMakingDefault(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("general.title")}</CardTitle>
        <CardDescription>{t("general.desc")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="ns-label">{t("displayNameLabel")}</Label>
            <Input
              id="ns-label"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder={t("displayNamePlaceholder")}
              maxLength={80}
            />
          </div>

          <div className="space-y-1.5">
            <Label>{t("general.phoneReadOnly")}</Label>
            <Input
              readOnly
              disabled
              value={identity.display_phone_number || t("noPhoneYet")}
            />
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label>{t("colorLabel")}</Label>
            <ColorSwatchPicker value={color} onChange={setColor} />
          </div>

          <div className="space-y-1.5">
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
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="ns-avatar">{t("general.avatarUrl")}</Label>
          <Input
            id="ns-avatar"
            value={avatarUrl}
            onChange={(e) => setAvatarUrl(e.target.value)}
            placeholder="https://..."
          />
        </div>

        <div className="space-y-3 rounded-lg border border-border p-3.5">
          <div className="flex items-center justify-between gap-4">
            <div>
              <p className="text-sm font-medium text-foreground">
                {t("general.mirrorMedia")}
              </p>
              <p className="text-xs text-muted-foreground">
                {t("general.mirrorMediaDesc")}
              </p>
            </div>
            <Switch checked={mirrorMedia} onCheckedChange={setMirrorMedia} />
          </div>

          <div className="flex items-center justify-between gap-4 border-t border-border pt-3">
            <div>
              <p className="text-sm font-medium text-foreground">
                {t("general.languagePicker")}
              </p>
              <p className="text-xs text-muted-foreground">
                {t("general.languagePickerDesc")}
              </p>
            </div>
            <Switch
              checked={languagePicker}
              onCheckedChange={setLanguagePicker}
            />
          </div>

          {isWorkspaceAdmin ? (
            <div className="flex items-center justify-between gap-4 border-t border-border pt-3">
              <div>
                <p className="text-sm font-medium text-foreground">
                  {t("general.defaultNumber")}
                </p>
                <p className="text-xs text-muted-foreground">
                  {t("general.defaultNumberDesc")}
                </p>
              </div>
              {identity.is_default ? (
                <Button variant="outline" size="sm" disabled>
                  <Star className="size-3.5 text-amber-400" />
                  {t("defaultBadge")}
                </Button>
              ) : (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void handleMakeDefault()}
                  disabled={makingDefault}
                >
                  {makingDefault ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <Star className="size-3.5" />
                  )}
                  {t("general.setDefault")}
                </Button>
              )}
            </div>
          ) : null}
        </div>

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
