'use client';

import { useEffect, useRef, useState, useCallback } from 'react';
import { toast } from 'sonner';
import {
  Eye,
  EyeOff,
  Copy,
  CheckCircle2,
  XCircle,
  Loader2,
  ExternalLink,
  Zap,
  AlertTriangle,
  RotateCcw,
  Plus,
  Star,
  Phone,
} from 'lucide-react';
import { apiFetch } from '@/lib/api-client';
import { useAuth } from '@/hooks/use-auth';
import { useTranslations } from "use-intl";
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Switch } from '@/components/ui/switch';
import { SettingsPanelHead } from './settings-panel-head';
import {
  Accordion,
  AccordionItem,
  AccordionTrigger,
  AccordionContent,
} from '@/components/ui/accordion';
import {
  formatWhatsAppAccountLabel,
  sortWhatsAppConfigs,
} from '@/lib/whatsapp/config-lookup';
import type { WhatsAppConfig as WhatsAppConfigType } from '@/types';

const MASKED_TOKEN = '••••••••••••••••';

type ConnectionStatus = 'connected' | 'disconnected' | 'unknown';
type ResetReason = 'token_corrupted' | 'meta_api_error' | null;

// Meta ids are decimal digit strings — mirrors the server-side check in
// POST /api/whatsapp/config so the obvious paste mistakes get a named
// field before a round-trip.
const META_ID_RE = /^\d+$/;

// `meta` object the config route attaches to every failed Meta call
// (issue #505): what a user quotes to Meta support.
type MetaErrorMeta = {
  code: number | null;
  subcode: number | null;
  fbtrace_id: string | null;
  step: string;
  field?: string | null;
  message?: string | null;
};
type MetaFailure = { message: string; meta: MetaErrorMeta | null };
type WabaSubscription = {
  checked: boolean;
  subscribed: boolean | null;
  app_id_match: boolean | null;
  error?: string;
};

type WhatsAppConfigItem = Omit<WhatsAppConfigType, 'access_token'> & {
  access_token?: string;
  has_verify_token?: boolean;
};

export function WhatsAppConfig({ lockedConfigId }: { lockedConfigId?: string } = {}) {
  const t = useTranslations('Settings.whatsapp');
  const {
    user,
    accountId,
    loading: authLoading,
    profileLoading,
    canEditSettings,
  } = useAuth();

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savingLabel, setSavingLabel] = useState(false);
  const [settingDefault, setSettingDefault] = useState(false);
  const [testing, setTesting] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [showToken, setShowToken] = useState(false);
  const [configs, setConfigs] = useState<WhatsAppConfigItem[]>([]);
  const [selectedConfigId, setSelectedConfigId] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [config, setConfig] = useState<WhatsAppConfigItem | null>(null);
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>('unknown');
  const [resetReason, setResetReason] = useState<ResetReason>(null);
  const [statusMessage, setStatusMessage] = useState<string>('');
  // Structured details of the last failed Meta call (health check or
  // save) — rendered as small muted text under the actionable message.
  const [statusMeta, setStatusMeta] = useState<MetaErrorMeta | null>(null);
  const [saveFailure, setSaveFailure] = useState<MetaFailure | null>(null);
  const [wabaSubscription, setWabaSubscription] = useState<WabaSubscription | null>(null);
  const loadedAccountIdRef = useRef<string | null>(null);

  const [label, setLabel] = useState('');
  const [phoneNumberId, setPhoneNumberId] = useState('');
  const [wabaId, setWabaId] = useState('');
  const [accessToken, setAccessToken] = useState('');
  const [verifyToken, setVerifyToken] = useState('');
  const [pin, setPin] = useState('');
  const [tokenEdited, setTokenEdited] = useState(false);
  const [verifyEdited, setVerifyEdited] = useState(false);

  // Inbound-media mirror (issue #466). Unlike everything else on this
  // page it is NOT part of handleSave: that path insists on re-entering
  // the access token so it can re-verify with Meta, which is a silly
  // toll to pay for flipping a boolean. The switch writes straight to
  // the row instead — RLS (migration 017) restricts whatsapp_config
  // UPDATE to admins, hence the canEditSettings gate below; without it
  // a viewer's toggle would match zero rows and appear to work.
  const [mirrorMedia, setMirrorMedia] = useState(true);
  const [savingMirror, setSavingMirror] = useState(false);
  // Language picker (migration 061) — same direct-write pattern as the
  // media mirror switch above, for the same reasons.
  const [languagePicker, setLanguagePicker] = useState(false);
  const [savingLanguagePicker, setSavingLanguagePicker] = useState(false);

  // True once /register has succeeded on Meta's side (timestamp set
  // in the row). When false, the saved config is metadata-only and
  // Meta will silently drop every inbound event — that's the
  // multi-number bug that prompted this work.
  const isRegistered = Boolean(config?.registered_at);
  const lastRegistrationError = config?.last_registration_error ?? null;

  const [verifyingRegistration, setVerifyingRegistration] = useState(false);
  type RegistrationProbe = {
    live: boolean;
    checks: Record<string, boolean | null>;
    errors?: string[];
    last_registration_error?: string | null;
    registered_at?: string | null;
    subscribed_apps_at?: string | null;
  };
  const [registrationProbe, setRegistrationProbe] =
    useState<RegistrationProbe | null>(null);

  const webhookUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/api/whatsapp/webhook`
      : '';

  const applyConfigToForm = useCallback((data: WhatsAppConfigItem | null) => {
    if (data) {
      setConfig(data);
      setSelectedConfigId(data.id);
      setLabel(data.label || '');
      setPhoneNumberId(data.phone_number_id || '');
      setWabaId(data.waba_id || '');
      setAccessToken(MASKED_TOKEN);
      setVerifyToken(data.has_verify_token || data.verify_token ? MASKED_TOKEN : '');
      setVerifyEdited(false);
      setPin('');
      setTokenEdited(false);
      setMirrorMedia(data.mirror_inbound_media !== false);
      setLanguagePicker(data.language_picker_enabled === true);
    } else {
      setConfig(null);
      setSelectedConfigId(null);
      setLabel('');
      setPhoneNumberId('');
      setWabaId('');
      setAccessToken('');
      setVerifyToken('');
      setPin('');
      setTokenEdited(false);
      setVerifyEdited(false);
      setMirrorMedia(true);
      setLanguagePicker(false);
    }
    setRegistrationProbe(null);
    setSaveFailure(null);
  }, []);

  const checkHealthForConfig = useCallback(async (cfgId: string | null) => {
    if (!cfgId) {
      setConnectionStatus('disconnected');
      setResetReason(null);
      setStatusMessage('');
      setStatusMeta(null);
      setWabaSubscription(null);
      return;
    }
    try {
      const res = await fetch(`/api/whatsapp/config?id=${encodeURIComponent(cfgId)}`, {
        method: 'GET',
      });
      const payload = (await res.json()) as {
        connected?: boolean;
        waba_subscription?: WabaSubscription | null;
        needs_reset?: boolean;
        reason?: string;
        message?: string;
        meta?: MetaErrorMeta | null;
      };

      if (payload.connected) {
        setConnectionStatus('connected');
        setResetReason(null);
        setStatusMessage('');
        setStatusMeta(null);
        setWabaSubscription(payload.waba_subscription ?? null);
      } else {
        setConnectionStatus('disconnected');
        setResetReason(
          payload.needs_reset
            ? 'token_corrupted'
            : payload.reason === 'meta_api_error'
              ? 'meta_api_error'
              : null,
        );
        setStatusMessage(payload.message || '');
        setStatusMeta(payload.meta ?? null);
        setWabaSubscription(null);
      }
    } catch (err) {
      console.error('Health check failed:', err);
      setConnectionStatus('disconnected');
    }
  }, []);

  const fetchConfig = useCallback(
    async (preferredId?: string | null) => {
      setLoading(true);
      try {
        const res = await apiFetch<{ configs: WhatsAppConfigItem[] }>(
          '/api/whatsapp/config?list=1',
        );

        const sorted = sortWhatsAppConfigs(res.configs ?? []);
        setConfigs(sorted);

        const targetId =
          lockedConfigId ??
          (preferredId !== undefined ? preferredId : selectedConfigId);
        const selected =
          (targetId ? sorted.find((c) => c.id === targetId) : null) ??
          sorted[0] ??
          null;

        setIsCreating(false);
        applyConfigToForm(selected);
        await checkHealthForConfig(selected?.id ?? null);
      } catch (err) {
        console.error('fetchConfig error:', err);
        toast.error(t('loadFailed'));
      } finally {
        setLoading(false);
      }
    },
    [t, lockedConfigId, selectedConfigId, applyConfigToForm, checkHealthForConfig],
  );

  useEffect(() => {
    if (authLoading || profileLoading) return;
    let cancelled = false;
    if (!user || !accountId) {
      loadedAccountIdRef.current = null;
      void Promise.resolve().then(() => {
        if (!cancelled) setLoading(false);
      });
      return () => {
        cancelled = true;
      };
    }
    if (loadedAccountIdRef.current === accountId) return;
    void Promise.resolve().then(() => {
      if (cancelled) return;
      loadedAccountIdRef.current = accountId;
      void fetchConfig(lockedConfigId ?? null);
    });
    return () => {
      cancelled = true;
    };
  }, [authLoading, profileLoading, user, accountId, fetchConfig, lockedConfigId]);

  useEffect(() => {
    if (!lockedConfigId || authLoading || profileLoading || !user || !accountId) {
      return;
    }
    if (loadedAccountIdRef.current !== accountId) return;
    if (selectedConfigId === lockedConfigId) return;
    void fetchConfig(lockedConfigId);
  }, [lockedConfigId, authLoading, profileLoading, user, accountId, selectedConfigId, fetchConfig]);

  async function handleSelectConfig(cfg: WhatsAppConfigItem) {
    setIsCreating(false);
    applyConfigToForm(cfg);
    setTesting(true);
    try {
      await checkHealthForConfig(cfg.id);
    } finally {
      setTesting(false);
    }
  }

  function handleStartCreate() {
    setIsCreating(true);
    applyConfigToForm(null);
    setConnectionStatus('disconnected');
    setResetReason(null);
    setStatusMessage('');
    setStatusMeta(null);
    setWabaSubscription(null);
  }

  function handleCancelCreate() {
    setIsCreating(false);
    const fallback = configs[0] ?? null;
    applyConfigToForm(fallback);
    void checkHealthForConfig(fallback?.id ?? null);
  }

  async function handleSaveLabel() {
    if (!config || !accountId || savingLabel) return;
    setSavingLabel(true);
    try {
      const nextLabel = label.trim() || null;
      const res = await fetch('/api/whatsapp/config', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: config.id, label: nextLabel }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        throw new Error(data?.error || t('labelSaveFailed'));
      }
      const updated = { ...config, label: nextLabel };
      setConfig(updated);
      setConfigs((prev) => prev.map((c) => (c.id === config.id ? updated : c)));
      toast.success(t('labelSaved'));
    } catch (error) {
      console.error('Failed to update account label:', error);
      toast.error(error instanceof Error ? error.message : t('labelSaveFailed'));
    } finally {
      setSavingLabel(false);
    }
  }

  async function handleSetDefault(cfgId: string) {
    if (!accountId || settingDefault) return;
    setSettingDefault(true);
    try {
      const res = await fetch('/api/whatsapp/config', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: cfgId, is_default: true }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        throw new Error(data?.error || t('setDefaultFailed'));
      }
      toast.success(t('setDefaultSuccess'));
      await fetchConfig(cfgId);
    } catch (error) {
      console.error('Failed to set default WhatsApp account:', error);
      toast.error(error instanceof Error ? error.message : t('setDefaultFailed'));
    } finally {
      setSettingDefault(false);
    }
  }

  async function handleToggleMirrorMedia(next: boolean) {
    if (!config || !accountId || savingMirror) return;
    const previous = mirrorMedia;
    setMirrorMedia(next);
    setSavingMirror(true);
    try {
      await apiFetch('/api/whatsapp/config', {
        method: 'PATCH',
        body: JSON.stringify({ id: config.id, mirror_inbound_media: next }),
      });
      const updated = { ...config, mirror_inbound_media: next };
      setConfig(updated);
      setConfigs((prev) => prev.map((c) => (c.id === config.id ? updated : c)));
    } catch (error) {
      console.error('Failed to update media retention setting:', error);
      setMirrorMedia(previous);
      toast.error(t('mirrorInboundSaveFailed'));
    } finally {
      setSavingMirror(false);
    }
  }

  async function handleToggleLanguagePicker(next: boolean) {
    if (!config || !accountId || savingLanguagePicker) return;
    const previous = languagePicker;
    setLanguagePicker(next);
    setSavingLanguagePicker(true);
    try {
      await apiFetch('/api/whatsapp/config', {
        method: 'PATCH',
        body: JSON.stringify({ id: config.id, language_picker_enabled: next }),
      });
      const updated = { ...config, language_picker_enabled: next };
      setConfig(updated);
      setConfigs((prev) => prev.map((c) => (c.id === config.id ? updated : c)));
    } catch (error) {
      console.error('Failed to update language picker setting:', error);
      setLanguagePicker(previous);
      toast.error(t('languagePickerSaveFailed'));
    } finally {
      setSavingLanguagePicker(false);
    }
  }

  async function handleSave() {
    if (!phoneNumberId.trim()) {
      toast.error(t('phoneNumberIdRequired'));
      return;
    }
    if (!META_ID_RE.test(phoneNumberId.trim())) {
      toast.error(t('phoneNumberIdNotNumeric'));
      return;
    }
    if (wabaId.trim() && !META_ID_RE.test(wabaId.trim())) {
      toast.error(t('wabaIdNotNumeric'));
      return;
    }
    if ((!config || isCreating) && (!accessToken.trim() || !tokenEdited)) {
      toast.error(t('accessTokenRequired'));
      return;
    }

    try {
      setSaving(true);

      const payload: Record<string, unknown> = {
        ...(isCreating ? { create_new: true } : config ? { id: config.id } : {}),
        label: label.trim() || null,
        phone_number_id: phoneNumberId.trim(),
        waba_id: wabaId.trim() || null,
        ...(verifyEdited &&
        verifyToken.trim() &&
        verifyToken.trim() !== MASKED_TOKEN
          ? { verify_token: verifyToken.trim() }
          : {}),
        pin: pin.trim() || null,
      };

      if (tokenEdited && accessToken !== MASKED_TOKEN && accessToken.trim()) {
        payload.access_token = accessToken.trim();
      } else if (config && !isCreating) {
        toast.error(t('reenterAccessToken'));
        setSaving(false);
        return;
      }

      const res = await fetch('/api/whatsapp/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const data = (await res.json()) as {
        error?: string;
        meta?: MetaErrorMeta | null;
        registered?: boolean;
        registration_error?: string;
        registration_skipped?: boolean;
        phone_info?: { verified_name?: string };
        config_id?: string;
      };

      if (!res.ok) {
        setSaveFailure({
          message: data.error || t('saveFailed'),
          meta: data.meta ?? null,
        });
        toast.error(data.error || t('saveFailed'), { duration: 10000 });
        setSaving(false);
        return;
      }
      setSaveFailure(null);

      if (data.registered === false && data.registration_error) {
        setSaveFailure({
          message: t('savedButRegistrationFailed', { error: data.registration_error }),
          meta: data.meta ?? null,
        });
        toast.error(
          t('savedButRegistrationFailed', { error: data.registration_error }),
          { duration: 12000 },
        );
      } else if (data.registration_skipped) {
        toast.success(
          t('savedRegistrationSkipped'),
          { duration: 10000 },
        );
        setPin('');
      } else {
        toast.success(
          data.phone_info?.verified_name
            ? t('liveWithName', { name: data.phone_info.verified_name })
            : t('connectedGeneric'),
        );
        setPin('');
      }

      if (accountId) {
        await fetchConfig((data.config_id as string | undefined) ?? config?.id ?? null);
      }
    } catch (err) {
      console.error('Save error:', err);
      toast.error(t('saveFailed'));
    } finally {
      setSaving(false);
    }
  }

  async function handleTestConnection() {
    if (!config) return;
    try {
      setTesting(true);
      const res = await fetch(
        `/api/whatsapp/config?id=${encodeURIComponent(config.id)}`,
        { method: 'GET' },
      );
      const payload = (await res.json()) as {
        connected?: boolean;
        waba_subscription?: WabaSubscription | null;
        phone_info?: { verified_name?: string };
        needs_reset?: boolean;
        reason?: string;
        message?: string;
        meta?: MetaErrorMeta | null;
      };

      if (payload.connected) {
        setConnectionStatus('connected');
        setResetReason(null);
        setStatusMessage('');
        setStatusMeta(null);
        setWabaSubscription(payload.waba_subscription ?? null);
        toast.success(
          payload.phone_info?.verified_name
            ? t('connectedTo', { name: payload.phone_info.verified_name })
            : t('apiConnectionOk')
        );
      } else {
        setConnectionStatus('disconnected');
        setResetReason(payload.needs_reset ? 'token_corrupted' : payload.reason === 'meta_api_error' ? 'meta_api_error' : null);
        setStatusMessage(payload.message || '');
        setStatusMeta(payload.meta ?? null);
        setWabaSubscription(null);
        toast.error(payload.message || t('apiConnectionFailed'), { duration: 10000 });
      }
    } catch (err) {
      console.error('Test connection error:', err);
      setConnectionStatus('disconnected');
      toast.error(t('connectionTestFailed'));
    } finally {
      setTesting(false);
    }
  }

  async function handleVerifyRegistration() {
    if (!config) return;
    setVerifyingRegistration(true);
    setRegistrationProbe(null);
    try {
      const res = await fetch(
        `/api/whatsapp/config/verify-registration?id=${encodeURIComponent(config.id)}`,
        { method: 'GET' },
      );
      const data = (await res.json()) as RegistrationProbe;
      setRegistrationProbe(data);
      if (data.live) {
        toast.success(t('fullyWired'));
      } else {
        toast.error(
          t('notFullyRegistered'),
          { duration: 8000 },
        );
      }
      if (accountId) await fetchConfig(config.id);
    } catch (err) {
      console.error('verify-registration failed:', err);
      toast.error(t('verifyEndpointUnreachable'));
    } finally {
      setVerifyingRegistration(false);
    }
  }

  async function handleReset() {
    if (!config) return;
    const isMulti = configs.length > 1;
    if (!confirm(isMulti ? t('removeAccountConfirm') : t('resetConfirm'))) {
      return;
    }

    try {
      setResetting(true);
      const res = await fetch(
        `/api/whatsapp/config?id=${encodeURIComponent(config.id)}`,
        { method: 'DELETE' },
      );
      const data = (await res.json()) as { error?: string };

      if (!res.ok) {
        toast.error(data.error || t('resetFailed'));
        return;
      }

      toast.success(isMulti ? t('removeAccountDone') : t('resetDone'));
      if (accountId) {
        await fetchConfig(null);
      }
    } catch (err) {
      console.error('Reset error:', err);
      toast.error(t('resetFailed'));
    } finally {
      setResetting(false);
    }
  }

  function handleCopyWebhookUrl() {
    navigator.clipboard.writeText(webhookUrl);
    toast.success(t('webhookCopied'));
  }

  if (loading) {
    return (
      <section className="animate-in fade-in-50 duration-200">
        <SettingsPanelHead
          title={t("title")}
          description={t("description")}
        />
        <div className="flex items-center justify-center py-12">
          <Loader2 className="size-6 animate-spin text-primary" />
        </div>
      </section>
    );
  }

  const showResetBanner = resetReason === 'token_corrupted';

  // Step + code + trace id in small muted text, so a user can quote
  // them to Meta support (issue #505). The step names are wire values
  // from the route, shown verbatim.
  const renderMetaDetails = (meta: MetaErrorMeta) => (
    <div className="mt-2 space-y-0.5 text-[11px] leading-relaxed text-muted-foreground break-all">
      <p>
        {t('metaErrorStep')}: <code>{meta.step}</code>
        {meta.code !== null && meta.code !== undefined && (
          <>
            {' · '}
            {t('metaErrorCode')}:{' '}
            <code>
              {meta.code}
              {meta.subcode !== null && meta.subcode !== undefined ? `/${meta.subcode}` : ''}
            </code>
          </>
        )}
        {meta.fbtrace_id && (
          <>
            {' · '}
            {t('metaErrorTrace')}: <code>{meta.fbtrace_id}</code>
          </>
        )}
      </p>
      {meta.message && (
        <p>
          {t('metaErrorMessage')}: {meta.message}
        </p>
      )}
      <p>{t('metaErrorDetailsHint')}</p>
    </div>
  );

  return (
    <section className="animate-in fade-in-50 duration-200">
      {!lockedConfigId ? (
        <SettingsPanelHead
          title={t("title")}
          description={t("description")}
          action={
            canEditSettings && configs.length > 0 && !isCreating ? (
              <Button size="sm" onClick={handleStartCreate}>
                <Plus className="size-4" />
                {t('addAccount')}
              </Button>
            ) : undefined
          }
        />
      ) : null}

      {!lockedConfigId && configs.length > 0 && (
        <div className="mb-6 space-y-2">
          <div className="flex items-center justify-between">
            <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
              {t('accountsTitle')} ({configs.length})
            </p>
            {isCreating && (
              <Button variant="ghost" size="sm" onClick={handleCancelCreate}>
                {t('cancelNew')}
              </Button>
            )}
          </div>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {configs.map((item) => {
              const isSelected = !isCreating && config?.id === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => void handleSelectConfig(item)}
                  className={
                    'flex items-start justify-between gap-2 rounded-lg border p-3 text-left transition-colors ' +
                    (isSelected
                      ? 'border-primary bg-primary/5 ring-1 ring-primary/30'
                      : 'border-border bg-card hover:bg-muted/50')
                  }
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={
                          'size-2 shrink-0 rounded-full ' +
                          (item.status === 'connected'
                            ? 'bg-emerald-500'
                            : 'bg-red-500')
                        }
                      />
                      <span className="truncate text-sm font-medium text-foreground">
                        {formatWhatsAppAccountLabel(item)}
                      </span>
                    </div>
                    <p className="flex items-center gap-1 truncate text-xs text-muted-foreground">
                      <Phone className="size-3 shrink-0" />
                      {item.display_phone_number || item.phone_number_id}
                    </p>
                  </div>
                  {item.is_default && (
                    <Badge variant="outline" className="shrink-0 text-[10px]">
                      {t('defaultBadge')}
                    </Badge>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-[1fr_380px]">
      {/* Main config form */}
      <div className="space-y-6">
        {isCreating && (
          <Alert className="border-primary/40 bg-primary/5">
            <AlertTitle className="text-foreground mb-0">
              {t('addingNewAccount')}
            </AlertTitle>
          </Alert>
        )}
        {/* Corrupted-token reset banner */}
        {showResetBanner && (
          <Alert className="bg-amber-950/40 border-amber-600/40">
            <div className="flex items-start gap-3">
              <AlertTriangle className="size-5 text-amber-400 mt-0.5 shrink-0" />
              <div className="flex-1">
                <AlertTitle className="text-amber-200 mb-1">
                  {t('tokenCorrupted')}
                </AlertTitle>
                <AlertDescription className="text-amber-100/80 text-sm">
                  {statusMessage}
                </AlertDescription>
                <Button
                  onClick={handleReset}
                  disabled={resetting}
                  size="sm"
                  className="mt-3 bg-amber-600 hover:bg-amber-700 text-white"
                >
                  {resetting ? (
                    <>
                      <Loader2 className="size-4 animate-spin" />
                      {t('resetting')}
                    </>
                  ) : (
                    <>
                      <RotateCcw className="size-4" />
                      {t('resetConfig')}
                    </>
                  )}
                </Button>
              </div>
            </div>
          </Alert>
        )}

        {/* Last save failed — why, which field, and what to quote to Meta */}
        {saveFailure && (
          <Alert className="bg-red-950/30 border-red-700/50">
            <div className="flex items-start gap-3">
              <XCircle className="size-5 text-red-400 mt-0.5 shrink-0" />
              <div className="flex-1 min-w-0">
                <AlertTitle className="text-red-200 mb-1">{t('lastSaveFailed')}</AlertTitle>
                <AlertDescription className="text-red-100/80 text-sm">
                  {saveFailure.message}
                </AlertDescription>
                {saveFailure.meta && renderMetaDetails(saveFailure.meta)}
              </div>
            </div>
          </Alert>
        )}

        {/* Connection Status */}
        <Alert className="bg-card border-border">
          <div className="flex items-center gap-2">
            {connectionStatus === 'connected' ? (
              <CheckCircle2 className="size-4 text-primary" />
            ) : (
              <XCircle className="size-4 text-red-500" />
            )}
            <AlertTitle className="text-foreground mb-0">
              {connectionStatus === 'connected' ? t('credentialsValid') : t('notConnected')}
            </AlertTitle>
          </div>
          <AlertDescription className="text-muted-foreground">
            {connectionStatus === 'connected'
              ? t('connectedDesc')
              : statusMessage ||
                t('notConnectedDesc')}
          </AlertDescription>
          {connectionStatus === 'connected' && wabaSubscription?.checked && (
            <p
              className={
                'mt-1 text-xs ' +
                (wabaSubscription.subscribed === false
                  ? 'text-amber-300'
                  : 'text-muted-foreground')
              }
            >
              {wabaSubscription.subscribed === false
                ? t('wabaNotSubscribed')
                : wabaSubscription.subscribed === true
                  ? t('wabaSubscribed')
                  : wabaSubscription.error}
            </p>
          )}
          {connectionStatus !== 'connected' && statusMeta && renderMetaDetails(statusMeta)}
        </Alert>

        {/* Registration Status — the "is it actually live?" check.
            Credentials being valid is necessary but not sufficient;
            without a successful /register call the number won't
            receive inbound events. Surface this dimension separately
            so users don't trust a misleading green banner. */}
        {config && (
          <Alert
            className={
              isRegistered
                ? 'bg-emerald-950/30 border-emerald-700/50'
                : 'bg-amber-950/30 border-amber-700/50'
            }
          >
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2">
                {isRegistered ? (
                  <CheckCircle2 className="size-4 text-emerald-400" />
                ) : (
                  <AlertTriangle className="size-4 text-amber-400" />
                )}
                <AlertTitle
                  className={
                    'mb-0 ' + (isRegistered ? 'text-emerald-200' : 'text-amber-200')
                  }
                >
                  {isRegistered
                    ? t('registered')
                    : t('notRegistered')}
                </AlertTitle>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={handleVerifyRegistration}
                disabled={verifyingRegistration}
                className="border-border bg-transparent text-foreground hover:bg-muted h-7"
              >
                {verifyingRegistration ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Zap className="size-3.5" />
                )}
                {t('verifyWithMeta')}
              </Button>
            </div>
            <AlertDescription className="text-muted-foreground mt-2 text-xs leading-relaxed">
              {isRegistered ? (
                <span
                  dangerouslySetInnerHTML={{
                    __html: t('subscribedSince', {
                      date: config.registered_at
                        ? new Date(config.registered_at).toLocaleString()
                        : t('unknownDate'),
                    }),
                  }}
                />
              ) : lastRegistrationError ? (
                <>
                  {t('lastAttemptFailed')}
                  <span className="text-red-300">
                    &quot;{lastRegistrationError}&quot;
                  </span>
                  . {t('retryHint')}
                </>
              ) : (
                <>{t('noRegistrationHint')}</>
              )}
            </AlertDescription>

            {registrationProbe && (
              <div className="mt-3 rounded border border-border bg-card/60 px-3 py-2 space-y-1.5 text-[11px]">
                <p className="font-medium text-foreground">
                  {t('diagnosticLastRun')}
                  <span className={registrationProbe.live ? 'text-emerald-400' : 'text-amber-400'}>
                    {registrationProbe.live ? t('live') : t('notLive')}
                  </span>
                </p>
                <ul className="space-y-0.5 text-muted-foreground">
                  {Object.entries(registrationProbe.checks).map(([k, v]) => (
                    <li key={k} className="flex items-center gap-1.5">
                      {v === true ? (
                        <CheckCircle2 className="size-3 text-emerald-400 shrink-0" />
                      ) : v === false ? (
                        <XCircle className="size-3 text-red-400 shrink-0" />
                      ) : (
                        <span className="size-3 rounded-full border border-border shrink-0" />
                      )}
                      <code className="text-muted-foreground">{k}</code>
                    </li>
                  ))}
                </ul>
                {(registrationProbe.errors ?? []).length > 0 && (
                  <ul className="pt-1 space-y-0.5 text-red-300">
                    {registrationProbe.errors?.map((e, i) => (
                      <li key={i}>• {e}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </Alert>
        )}

        {/* API Credentials */}
        <Card>
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle className="text-foreground">{t('apiCredentialsTitle')}</CardTitle>
                <CardDescription className="text-muted-foreground">
                  {t('apiCredentialsDesc')}
                </CardDescription>
              </div>
              {config && !isCreating && !config.is_default && canEditSettings && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void handleSetDefault(config.id)}
                  disabled={settingDefault}
                >
                  {settingDefault ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <Star className="size-3.5" />
                  )}
                  {settingDefault ? t('settingDefault') : t('setAsDefault')}
                </Button>
              )}
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2">
              <Label className="text-muted-foreground">
                {t('accountLabel')}
                <span className="ml-1 text-muted-foreground">{t('optional')}</span>
              </Label>
              <div className="flex gap-2">
                <Input
                  placeholder={t('accountLabelPlaceholder')}
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  maxLength={80}
                  className="bg-muted border-border text-foreground placeholder:text-muted-foreground"
                />
                {config && !isCreating && canEditSettings && (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => void handleSaveLabel()}
                    disabled={savingLabel}
                    className="shrink-0"
                  >
                    {savingLabel ? <Loader2 className="size-4 animate-spin" /> : t('saveLabel')}
                  </Button>
                )}
              </div>
            </div>

            <div className="space-y-2">
              <Label className="text-muted-foreground">{t('phoneNumberId')}</Label>
              <Input
                placeholder={t('phoneNumberIdPlaceholder')}
                value={phoneNumberId}
                onChange={(e) => setPhoneNumberId(e.target.value)}
                className="bg-muted border-border text-foreground placeholder:text-muted-foreground"
              />
            </div>

            <div className="space-y-2">
              <Label className="text-muted-foreground">{t('wabaId')}</Label>
              <Input
                placeholder={t('wabaIdPlaceholder')}
                value={wabaId}
                onChange={(e) => setWabaId(e.target.value)}
                className="bg-muted border-border text-foreground placeholder:text-muted-foreground"
              />
            </div>

            <div className="space-y-2">
              <Label className="text-muted-foreground">{t('accessToken')}</Label>
              <div className="relative">
                <Input
                  type={showToken ? 'text' : 'password'}
                  placeholder={t('accessTokenPlaceholder')}
                  value={accessToken}
                  onChange={(e) => {
                    setAccessToken(e.target.value);
                    setTokenEdited(true);
                  }}
                  onFocus={() => {
                    if (accessToken === MASKED_TOKEN) {
                      setAccessToken('');
                      setTokenEdited(true);
                    }
                  }}
                  className="bg-muted border-border text-foreground placeholder:text-muted-foreground pr-10"
                />
                <button
                  type="button"
                  onClick={() => setShowToken(!showToken)}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors"
                >
                  {showToken ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                </button>
              </div>
              {config && !tokenEdited && (
                <p className="text-xs text-muted-foreground">
                  {t('tokenHidden')}
                </p>
              )}
            </div>

            <div className="space-y-2">
              <Label className="text-muted-foreground">{t('webhookVerifyToken')}</Label>
              <Input
                placeholder={t('webhookVerifyTokenPlaceholder')}
                value={verifyToken}
                onChange={(e) => {
                  setVerifyToken(e.target.value);
                  setVerifyEdited(true);
                }}
                onFocus={() => {
                  if (verifyToken === MASKED_TOKEN) {
                    setVerifyToken('');
                    setVerifyEdited(true);
                  }
                }}
                className="bg-muted border-border text-foreground placeholder:text-muted-foreground"
              />
              <p className="text-xs text-muted-foreground">
                {(config?.has_verify_token || config?.verify_token) && !verifyEdited
                  ? t('webhookVerifyTokenSaved')
                  : t('webhookVerifyTokenHint')}
              </p>
            </div>

            <div className="space-y-2">
              <Label className="text-muted-foreground">
                {t('twoStepPin')}
                <span className="ml-1 text-muted-foreground">{t('optional')}</span>
              </Label>
              <Input
                type="text"
                inputMode="numeric"
                maxLength={6}
                placeholder={t('pinPlaceholder')}
                value={pin}
                onChange={(e) =>
                  setPin(e.target.value.replace(/\D/g, '').slice(0, 6))
                }
                className="bg-muted border-border text-foreground placeholder:text-muted-foreground tracking-widest"
              />
              <p className="text-xs text-muted-foreground leading-relaxed">
                <span dangerouslySetInnerHTML={{ __html: t('pinHint') }} />
              </p>
            </div>
          </CardContent>
        </Card>

        {/* Webhook URL */}
        <Card>
          <CardHeader>
            <CardTitle className="text-foreground">{t('webhookTitle')}</CardTitle>
            <CardDescription className="text-muted-foreground">
              {t('webhookDesc')}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="space-y-2">
              <Label className="text-muted-foreground">{t('webhookUrl')}</Label>
              <div className="flex gap-2">
                <Input
                  readOnly
                  value={webhookUrl}
                  className="bg-muted border-border text-muted-foreground font-mono text-sm"
                />
                <Button
                  variant="outline"
                  size="icon"
                  onClick={handleCopyWebhookUrl}
                  className="shrink-0 border-border text-muted-foreground hover:text-foreground hover:bg-muted"
                >
                  <Copy className="size-4" />
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Attachment retention. Only meaningful once a number is
            connected, since it governs what the webhook does with
            inbound media. */}
        {config && (
          <Card>
            <CardHeader>
              <CardTitle className="text-foreground">{t('mediaTitle')}</CardTitle>
              <CardDescription className="text-muted-foreground">
                {t('mediaDesc')}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="flex items-center justify-between gap-4 rounded-md border border-border p-3">
                <div>
                  <p className="text-sm font-medium text-foreground">
                    {t('mirrorInbound')}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {t('mirrorInboundDesc')}
                  </p>
                  {!mirrorMedia && (
                    <p className="mt-1 text-xs text-amber-600 dark:text-amber-500">
                      {t('mirrorInboundOffWarning')}
                    </p>
                  )}
                </div>
                <Switch
                  checked={mirrorMedia}
                  onCheckedChange={handleToggleMirrorMedia}
                  disabled={savingMirror || !canEditSettings}
                  aria-label={t('mirrorInbound')}
                />
              </div>
            </CardContent>
          </Card>
        )}

        {/* Customer language picker (English / Sinhala / Tamil). */}
        {config && (
          <Card>
            <CardHeader>
              <CardTitle className="text-foreground">{t('languageTitle')}</CardTitle>
              <CardDescription className="text-muted-foreground">
                {t('languageDesc')}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="flex items-center justify-between gap-4 rounded-md border border-border p-3">
                <div>
                  <p className="text-sm font-medium text-foreground">
                    {t('languagePicker')}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {t('languagePickerDesc')}
                  </p>
                </div>
                <Switch
                  checked={languagePicker}
                  onCheckedChange={handleToggleLanguagePicker}
                  disabled={savingLanguagePicker || !canEditSettings}
                  aria-label={t('languagePicker')}
                />
              </div>
            </CardContent>
          </Card>
        )}

        {/* Action Buttons */}
        <div className="flex flex-wrap gap-3">
          <Button
            onClick={handleSave}
            disabled={saving}
            className="bg-primary hover:bg-primary/90 text-primary-foreground"
          >
            {saving ? (
              <>
                <Loader2 className="size-4 animate-spin" />
                {t('saving')}
              </>
            ) : (
              t('saveConfig')
            )}
          </Button>
          <Button
            variant="outline"
            onClick={handleTestConnection}
            disabled={testing || !config}
            className="border-border text-muted-foreground hover:text-foreground hover:bg-muted"
          >
            {testing ? (
              <>
                <Loader2 className="size-4 animate-spin" />
                {t('testing')}
              </>
            ) : (
              <>
                <Zap className="size-4" />
                {t('testConnection')}
              </>
            )}
          </Button>
          {!lockedConfigId && config && !isCreating && (
            <Button
              variant="outline"
              onClick={handleReset}
              disabled={resetting}
              className="border-red-900 text-red-400 hover:text-red-300 hover:bg-red-950/40"
            >
              {resetting ? (
                <>
                  <Loader2 className="size-4 animate-spin" />
                  {t('resetting')}
                </>
              ) : (
                <>
                  <RotateCcw className="size-4" />
                  {configs.length > 1 ? t('removeAccount') : t('resetConfig')}
                </>
              )}
            </Button>
          )}
        </div>
      </div>

      {/* Setup Instructions Sidebar */}
      <div>
        <Card>
          <CardHeader>
            <CardTitle className="text-foreground text-base">{t('setupInstructions')}</CardTitle>
            <CardDescription className="text-muted-foreground">
              {t('setupInstructionsDesc')}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Accordion>
              <AccordionItem className="border-border">
                <AccordionTrigger className="text-muted-foreground hover:text-foreground hover:no-underline">
                  <span className="flex items-center gap-2">
                    <span className="flex size-5 items-center justify-center rounded-full bg-primary text-xs font-bold text-primary-foreground">1</span>
                    {t('step1')}
                  </span>
                </AccordionTrigger>
                <AccordionContent className="text-muted-foreground">
                  <ol className="list-decimal list-inside space-y-1 text-sm">
                    <li dangerouslySetInnerHTML={{ __html: t('step1_1') }} />
                    <li>{t('step1_2')}</li>
                    <li>{t('step1_3')}</li>
                    <li>{t('step1_4')}</li>
                  </ol>
                </AccordionContent>
              </AccordionItem>

              <AccordionItem className="border-border">
                <AccordionTrigger className="text-muted-foreground hover:text-foreground hover:no-underline">
                  <span className="flex items-center gap-2">
                    <span className="flex size-5 items-center justify-center rounded-full bg-primary text-xs font-bold text-primary-foreground">2</span>
                    {t('step2')}
                  </span>
                </AccordionTrigger>
                <AccordionContent className="text-muted-foreground">
                  <ol className="list-decimal list-inside space-y-1 text-sm">
                    <li>{t('step2_1')}</li>
                    <li>{t('step2_2')}</li>
                    <li>{t('step2_3')}</li>
                  </ol>
                </AccordionContent>
              </AccordionItem>

              <AccordionItem className="border-border">
                <AccordionTrigger className="text-muted-foreground hover:text-foreground hover:no-underline">
                  <span className="flex items-center gap-2">
                    <span className="flex size-5 items-center justify-center rounded-full bg-primary text-xs font-bold text-primary-foreground">3</span>
                    {t('step3')}
                  </span>
                </AccordionTrigger>
                <AccordionContent className="text-muted-foreground">
                  <ol className="list-decimal list-inside space-y-1 text-sm">
                    <li>{t('step3_1')}</li>
                    <li dangerouslySetInnerHTML={{ __html: t.raw('step3_2') }} />
                    <li dangerouslySetInnerHTML={{ __html: t.raw('step3_3') }} />
                    <li dangerouslySetInnerHTML={{ __html: t.raw('step3_4') }} />
                  </ol>
                </AccordionContent>
              </AccordionItem>

              <AccordionItem className="border-border">
                <AccordionTrigger className="text-muted-foreground hover:text-foreground hover:no-underline">
                  <span className="flex items-center gap-2">
                    <span className="flex size-5 items-center justify-center rounded-full bg-primary text-xs font-bold text-primary-foreground">4</span>
                    {t('step4')}
                  </span>
                </AccordionTrigger>
                <AccordionContent className="text-muted-foreground">
                  <ol className="list-decimal list-inside space-y-1 text-sm">
                    <li>{t('step4_1')}</li>
                    <li>{t('step4_2')}</li>
                    <li dangerouslySetInnerHTML={{ __html: t.raw('step4_3') }} />
                    <li dangerouslySetInnerHTML={{ __html: t.raw('step4_4') }} />
                    <li>{t('step4_5')}</li>
                  </ol>
                </AccordionContent>
              </AccordionItem>
            </Accordion>

            <div className="mt-4 pt-4 border-t border-border">
              <a
                href="https://developers.facebook.com/docs/whatsapp/cloud-api/get-started"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 text-sm text-primary hover:text-primary/80 transition-colors"
              >
                <ExternalLink className="size-3.5" />
                {t('metaDocs')}
              </a>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
    </section>
  );
}
