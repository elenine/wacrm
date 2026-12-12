import { useCallback, useEffect, useState } from 'react';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useLocale, useTranslations } from 'use-intl';
import { apiFetch, ApiClientError } from '@/lib/api-client';
import { getT } from '@/lib/i18n/translate';
import { useAuth } from '@/hooks/use-auth';
import { useNumberScope } from '@/hooks/use-number-scope';
import { useRealtimeContext } from '@/hooks/use-realtime-provider';
import { ScopeGate } from '@/components/numbers/scope-gate';
import type { Notification } from '@/types';
import { Bell, CheckCheck, Loader2, UserPlus } from 'lucide-react';
import { formatDistanceToNow } from 'date-fns';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';
import { getDateLocale } from '@/i18n/date-locale';
import { notificationText } from '@/lib/notifications/notification-text';

const tSidebar = getT('Sidebar');

// Icon per notification type. Only one type exists today
// (conversation_assigned) but this keeps future types a one-line add.
const TYPE_ICON: Record<Notification['type'], typeof Bell> = {
  conversation_assigned: UserPlus,
};

interface NotificationsResponse {
  notifications: Notification[];
  actorNames: Record<string, string>;
  contactNames: Record<string, string>;
}

export const Route = createFileRoute('/_dashboard/notifications')({
  head: () => ({
    meta: [{ title: `${tSidebar('notifications')} | wacrm` }],
  }),
  component: NotificationsPage,
});

function NotificationsPage() {
  const t = useTranslations('Notifications');
  const dateLocale = getDateLocale(useLocale());
  const navigate = useNavigate();
  const { accountId } = useAuth();
  const { scope, appendScope } = useNumberScope();
  const { subscribe } = useRealtimeContext();

  const [notifications, setNotifications] = useState<Notification[] | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [actorNames, setActorNames] = useState<Record<string, string>>({});
  const [contactNames, setContactNames] = useState<Record<string, string>>({});
  const [markingAll, setMarkingAll] = useState(false);

  const load = useCallback(async () => {
    if (!accountId) return;
    try {
      const data = await apiFetch<NotificationsResponse>(
        appendScope('/api/notifications?limit=100'),
      );
      setActorNames(data.actorNames ?? {});
      setContactNames(data.contactNames ?? {});
      setError(null);
      setNotifications(data.notifications ?? []);
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : 'Failed to load notifications',
      );
    }
  }, [accountId, appendScope]);

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (active) void load();
    });
    return () => {
      active = false;
    };
  }, [load, scope]);

  // Realtime — new assignments appear without a refresh, and a
  // "mark all read" fired from another tab/device stays in sync here.
  useEffect(() => {
    if (!accountId) return;

    const unsub = subscribe('notifications', (event) => {
      if (event.eventType === 'INSERT') {
        const row = event.new as unknown as Notification;
        if (row.account_id !== accountId) return;
        setNotifications((prev) => {
          if (!prev) return [row];
          if (prev.some((n) => n.id === row.id)) return prev;
          return [row, ...prev];
        });
        void load();
      } else if (event.eventType === 'UPDATE') {
        const row = event.new as unknown as Notification;
        if (row.account_id && row.account_id !== accountId) return;
        setNotifications(
          (prev) =>
            prev?.map((n) => (n.id === row.id ? { ...n, ...row } : n)) ?? prev,
        );
      } else if (event.eventType === 'DELETE') {
        const oldRow = event.old as unknown as Partial<Notification>;
        setNotifications(
          (prev) => prev?.filter((n) => n.id !== oldRow.id) ?? prev,
        );
      }
    });

    return () => {
      unsub();
    };
  }, [accountId, subscribe, load]);

  const markRead = useCallback(
    async (id: string) => {
      // Optimistic — the row is already visually "read" by the time the
      // request lands, so the UI doesn't wait on the round-trip.
      setNotifications(
        (prev) =>
          prev?.map((n) =>
            n.id === id && !n.read_at
              ? { ...n, read_at: new Date().toISOString() }
              : n,
          ) ?? prev,
      );
      try {
        await apiFetch('/api/notifications', {
          method: 'PATCH',
          body: JSON.stringify({ ids: [id] }),
        });
      } catch {
        toast.error(t('markReadFailed'));
        void load();
      }
    },
    [load, t],
  );

  const handleClick = useCallback(
    (n: Notification) => {
      if (!n.read_at) void markRead(n.id);
      if (n.conversation_id) {
        void navigate({
          to: '/inbox' as never,
          search: { c: n.conversation_id } as never,
        });
      }
    },
    [markRead, navigate],
  );

  const unreadIds =
    notifications?.filter((n) => !n.read_at).map((n) => n.id) ?? [];

  const markAllRead = useCallback(async () => {
    if (unreadIds.length === 0 || !accountId) return;
    setMarkingAll(true);
    const now = new Date().toISOString();
    setNotifications(
      (prev) =>
        prev?.map((n) => (n.read_at ? n : { ...n, read_at: now })) ?? prev,
    );
    try {
      await apiFetch('/api/notifications', {
        method: 'PATCH',
        body: JSON.stringify({ markAll: true }),
      });
    } catch {
      toast.error(t('markAllFailed'));
      void load();
    } finally {
      setMarkingAll(false);
    }
  }, [unreadIds.length, accountId, load, t]);

  if (error) {
    return (
      <ScopeGate>
        <div className="flex h-64 flex-col items-center justify-center gap-2">
          <p className="text-sm text-destructive">{error}</p>
          <Button variant="outline" onClick={() => void load()}>
            {t('retry')}
          </Button>
        </div>
      </ScopeGate>
    );
  }

  if (notifications === null) {
    return (
      <ScopeGate>
        <div className="flex h-64 items-center justify-center">
          <Loader2 className="h-6 w-6 animate-spin text-primary" />
        </div>
      </ScopeGate>
    );
  }

  return (
    <ScopeGate>
      <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">{t('title')}</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {t('description')}
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          disabled={unreadIds.length === 0 || markingAll}
          onClick={markAllRead}
        >
          {markingAll ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <CheckCheck className="h-4 w-4" />
          )}
          {t('markAllRead')}
        </Button>
      </div>

      {notifications.length === 0 ? (
        <div className="flex h-48 flex-col items-center justify-center rounded-xl border border-dashed border-border bg-muted/40">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-primary/10">
            <Bell className="h-6 w-6 text-primary" />
          </div>
          <p className="mt-3 text-sm font-medium text-foreground">
            {t('emptyTitle')}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            {t('emptyDesc')}
          </p>
        </div>
      ) : (
        <ul className="space-y-2">
          {notifications.map((n) => {
            const Icon = TYPE_ICON[n.type] ?? Bell;
            const isUnread = !n.read_at;
            const copy = notificationText(
              n,
              {
                actor: n.actor_user_id
                  ? actorNames[n.actor_user_id]
                  : undefined,
                contact: n.contact_id ? contactNames[n.contact_id] : undefined,
              },
              t,
            );
            return (
              <li key={n.id}>
                <button
                  type="button"
                  onClick={() => handleClick(n)}
                  className={cn(
                    'flex w-full items-start gap-3 rounded-xl border p-4 text-left transition-colors',
                    isUnread
                      ? 'border-primary/30 bg-primary/5 hover:border-primary/50'
                      : 'border-border bg-card hover:border-border/70',
                  )}
                >
                  <div
                    className={cn(
                      'flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg',
                      isUnread ? 'bg-primary/15' : 'bg-muted',
                    )}
                    aria-hidden
                  >
                    <Icon
                      className={cn(
                        'h-5 w-5',
                        isUnread ? 'text-primary' : 'text-muted-foreground',
                      )}
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span
                        className={cn(
                          'truncate text-sm font-semibold',
                          isUnread
                            ? 'text-foreground'
                            : 'text-muted-foreground',
                        )}
                      >
                        {copy.title}
                      </span>
                      {isUnread && (
                        <span
                          aria-label={t('unread')}
                          className="h-2 w-2 flex-shrink-0 rounded-full bg-primary"
                        />
                      )}
                    </div>
                    {copy.body && (
                      <p className="mt-0.5 truncate text-xs text-muted-foreground">
                        {copy.body}
                      </p>
                    )}
                    <p className="mt-1 text-[11px] text-muted-foreground/70">
                      {formatDistanceToNow(new Date(n.created_at), {
                        locale: dateLocale,
                        addSuffix: true,
                      })}
                    </p>
                  </div>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      </div>
    </ScopeGate>
  );
}
