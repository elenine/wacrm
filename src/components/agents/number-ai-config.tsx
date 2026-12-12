'use client';

import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'use-intl';
import { Loader2, Bot } from 'lucide-react';
import type { AuthNumberSummary } from '@/hooks/use-auth';
import type { AccountMember } from '@/types';
import { fetchAccountMembers, memberLabel } from '@/lib/account/members';
import { apiFetch, ApiClientError } from '@/lib/api-client';
import { NumberBadge } from '@/components/numbers/number-badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

interface NumberAgentPayload {
  configured: boolean;
  enabled: boolean;
  inherit_prompt: boolean;
  system_prompt: string | null;
  auto_reply_enabled: boolean;
  auto_reply_max_per_conversation: number;
  handoff_agent_id: string | null;
}

const HANDOFF_QUEUE = '__queue__';

export function NumberAiConfig({ number }: { number: AuthNumberSummary }) {
  const t = useTranslations('Agents.numberConfig');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [members, setMembers] = useState<AccountMember[]>([]);

  const [enabled, setEnabled] = useState(false);
  const [inheritPrompt, setInheritPrompt] = useState(true);
  const [systemPrompt, setSystemPrompt] = useState('');
  const [autoReplyEnabled, setAutoReplyEnabled] = useState(false);
  const [maxReplies, setMaxReplies] = useState(3);
  const [handoffAgentId, setHandoffAgentId] = useState<string>('');

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    void (async () => {
      try {
        const [res, accountMembers] = await Promise.all([
          apiFetch<{ agent: NumberAgentPayload }>(
            `/api/whatsapp/numbers/${number.id}/ai`,
            { cache: 'no-store' },
          ),
          fetchAccountMembers(),
        ]);
        if (cancelled) return;
        const a = res.agent;
        setEnabled(a.enabled);
        setInheritPrompt(a.inherit_prompt);
        setSystemPrompt(a.system_prompt ?? '');
        setAutoReplyEnabled(a.auto_reply_enabled);
        setMaxReplies(a.auto_reply_max_per_conversation ?? 3);
        setHandoffAgentId(a.handoff_agent_id ?? '');
        setMembers(accountMembers);
      } catch (err) {
        if (!cancelled) {
          toast.error(
            err instanceof ApiClientError ? err.message : t('loadFailed'),
          );
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [number.id, t]);

  const eligibleMembers = useMemo(
    () =>
      members.filter(
        (m) =>
          m.workspace_role === 'owner' ||
          m.workspace_role === 'admin' ||
          m.number_access?.some(
            (g) =>
              g.whatsapp_config_id === number.id &&
              (g.role === 'agent' || g.role === 'manager'),
          ),
      ),
    [members, number.id],
  );

  async function save() {
    setSaving(true);
    try {
      const clampedMax = Math.max(1, Math.min(20, Math.round(maxReplies || 3)));
      await apiFetch(`/api/whatsapp/numbers/${number.id}/ai`, {
        method: 'PUT',
        body: JSON.stringify({
          enabled,
          inherit_prompt: inheritPrompt,
          system_prompt: inheritPrompt ? null : systemPrompt.trim() || null,
          auto_reply_enabled: autoReplyEnabled,
          auto_reply_max_per_conversation: clampedMax,
          handoff_agent_id: handoffAgentId || null,
        }),
      });
      toast.success(t('saved'));
    } catch (err) {
      toast.error(err instanceof ApiClientError ? err.message : t('saveFailed'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Bot className="h-4 w-4 text-primary" />
            <CardTitle className="text-base">{t('title')}</CardTitle>
          </div>
          <NumberBadge number={number} />
        </div>
        <CardDescription>{t('description')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {loading ? (
          <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            {t('loading')}
          </div>
        ) : (
          <>
            <div className="flex items-center justify-between gap-4 rounded-lg border border-border bg-muted/30 p-3">
              <div>
                <div className="text-sm font-medium text-foreground">
                  {t('enabledLabel')}
                </div>
                <p className="text-xs text-muted-foreground">
                  {t('enabledDesc')}
                </p>
              </div>
              <Switch checked={enabled} onCheckedChange={(v) => setEnabled(!!v)} />
            </div>

            <div className="flex items-center justify-between gap-4 rounded-lg border border-border bg-muted/30 p-3">
              <div>
                <div className="text-sm font-medium text-foreground">
                  {t('inheritPromptLabel')}
                </div>
                <p className="text-xs text-muted-foreground">
                  {t('inheritPromptDesc')}
                </p>
              </div>
              <Switch
                checked={inheritPrompt}
                onCheckedChange={(v) => setInheritPrompt(!!v)}
              />
            </div>

            {!inheritPrompt && (
              <div className="space-y-1.5">
                <Label htmlFor="number-ai-prompt">{t('promptLabel')}</Label>
                <Textarea
                  id="number-ai-prompt"
                  rows={5}
                  value={systemPrompt}
                  onChange={(e) => setSystemPrompt(e.target.value)}
                  placeholder={t('promptPlaceholder')}
                />
              </div>
            )}

            <div className="flex items-center justify-between gap-4 rounded-lg border border-border bg-muted/30 p-3">
              <div>
                <div className="text-sm font-medium text-foreground">
                  {t('autoReplyLabel')}
                </div>
                <p className="text-xs text-muted-foreground">
                  {t('autoReplyDesc')}
                </p>
              </div>
              <Switch
                checked={autoReplyEnabled}
                onCheckedChange={(v) => setAutoReplyEnabled(!!v)}
              />
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="number-ai-max">{t('maxRepliesLabel')}</Label>
                <Input
                  id="number-ai-max"
                  type="number"
                  min={1}
                  max={20}
                  disabled={!autoReplyEnabled}
                  value={maxReplies}
                  onChange={(e) => setMaxReplies(Number(e.target.value))}
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="number-ai-handoff">{t('handoffLabel')}</Label>
                <Select
                  value={handoffAgentId || HANDOFF_QUEUE}
                  disabled={!autoReplyEnabled}
                  onValueChange={(v) =>
                    setHandoffAgentId(!v || v === HANDOFF_QUEUE ? '' : v)
                  }
                >
                  <SelectTrigger id="number-ai-handoff">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={HANDOFF_QUEUE}>
                      {t('handoffQueue')}
                    </SelectItem>
                    {eligibleMembers.map((m) => (
                      <SelectItem key={m.user_id} value={m.user_id}>
                        {memberLabel(m)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="flex justify-end">
              <Button onClick={() => void save()} disabled={saving}>
                {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {saving ? t('saving') : t('save')}
              </Button>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
