'use client';

// ============================================================
// MembersTab — Settings → Members
//
// Two stacked sections:
//   1. Roster   — every member of the account. Admin+ can change a
//                 teammate's role inline and remove them. Owner row
//                 is non-editable everywhere (transfer is its own
//                 separate flow, deferred to a later PR).
//   2. Pending  — outstanding invite links. Admin+ can revoke. The
//                 plaintext URL is gone after the create dialog
//                 closes, so we surface a "revoke + new link" hint
//                 rather than pretending we can resurface it.
//
// Role-gating
//   The tab itself is reachable by any member, but mutation buttons
//   are wrapped in `<RequireRole min="admin">` / `useCan` so an
//   agent or viewer sees the roster read-only. The server-side
//   RPCs (set_member_role, remove_account_member) double-check
//   the role anyway.
// ============================================================

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import {
  AlertTriangle,
  Loader2,
  Mail,
  MailX,
  Plus,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  UsersRound,
} from 'lucide-react';

import {
  Avatar,
  AvatarBadge,
  AvatarFallback,
  AvatarImage,
} from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { useTranslations } from "use-intl";
import { RequireRole } from '@/components/auth/require-role';
import { useAuth, type ClientNumberRole } from '@/hooks/use-auth';
import { usePresence } from '@/hooks/use-presence';
import { apiFetch, ApiClientError } from '@/lib/api-client';
import type { AccountRole } from '@/lib/auth/roles';
import { presenceLabel, summarize } from '@/lib/presence';
import {
  PRESENCE_DOT_CLASS,
  PresenceDot,
} from '@/components/presence/presence-dot';
import { NumberBadge } from '@/components/numbers/number-badge';
import { AddUserDialog } from './add-user-dialog';
import {
  grantsRecordToArray,
  NumberAccessMatrix,
} from './number-access-matrix';
import { SettingsPanelHead } from './settings-panel-head';
import { ROLE_META } from './role-meta';

interface MemberAccessGrant {
  whatsapp_config_id: string;
  role: ClientNumberRole;
}

interface Member {
  user_id: string;
  full_name: string;
  email: string | null;
  avatar_url: string | null;
  role: AccountRole;
  workspace_role?: 'owner' | 'admin' | 'member';
  number_access?: MemberAccessGrant[];
  joined_at: string;
}

interface Invitation {
  id: string;
  role: 'admin' | 'agent' | 'viewer';
  label: string | null;
  number_access?: MemberAccessGrant[];
  created_at: string;
  expires_at: string;
}

function fmtDate(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

function fmtExpiresIn(iso: string, t: (key: string, values?: Record<string, string | number>) => string): string {
  const ms = new Date(iso).getTime() - Date.now();
  if (ms <= 0) return t('expired');
  const days = Math.floor(ms / (24 * 60 * 60 * 1000));
  if (days >= 1) return t('expiresInDays', { days });
  const hours = Math.max(1, Math.floor(ms / (60 * 60 * 1000)));
  return t('expiresInHours', { hours });
}

export function MembersTab() {
  const t = useTranslations('Settings.members');
  const tRoles = useTranslations('Settings.roles');
  const tAdd = useTranslations('Settings.addUser');
  const { user, canManageMembers, numbers, refreshProfile } = useAuth();
  const { getPresence, getRow, now } = usePresence();

  const [members, setMembers] = useState<Member[]>([]);
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [loading, setLoading] = useState(true);

  const [inviteOpen, setInviteOpen] = useState(false);
  const [removingMember, setRemovingMember] = useState<Member | null>(null);
  const [pendingMemberAction, setPendingMemberAction] = useState<string | null>(
    null,
  );

  // Edit access sheet state
  const [editingMember, setEditingMember] = useState<Member | null>(null);
  const [editWorkspaceRole, setEditWorkspaceRole] = useState<'admin' | 'member'>(
    'member',
  );
  const [editGrants, setEditGrants] = useState<
    Record<string, ClientNumberRole | 'none'>
  >({});
  const [savingAccess, setSavingAccess] = useState(false);

  const numbersById = new Map(numbers.map((n) => [n.id, n]));

  const loadEverything = useCallback(async () => {
    try {
      const [mres, ires] = await Promise.all([
        fetch('/api/account/members', { cache: 'no-store' }),
        canManageMembers
          ? fetch('/api/account/invitations', { cache: 'no-store' })
          : Promise.resolve(null),
      ]);

      if (!mres.ok) {
        const payload = (await mres.json().catch(() => ({}))) as {
          error?: string;
        };
        toast.error(payload.error || t('loadFailed'));
        return;
      }
      const mdata = (await mres.json()) as { members: Member[] };
      setMembers(mdata.members);

      if (ires) {
        if (!ires.ok) {
          const payload = (await ires.json().catch(() => ({}))) as {
            error?: string;
          };
          toast.error(payload.error || t('loadInvitationsFailed'));
          return;
        }
        const idata = (await ires.json()) as { invitations: Invitation[] };
        setInvitations(idata.invitations);
      } else {
        setInvitations([]);
      }
    } catch (err) {
      console.error('[MembersTab] load error:', err);
      toast.error(t('networkError'));
    } finally {
      setLoading(false);
    }
  }, [canManageMembers, t]);

  useEffect(() => {
    void loadEverything();
  }, [loadEverything]);

  function openEditAccess(member: Member) {
    setEditingMember(member);
    const wsRole =
      member.workspace_role === 'admin' || member.role === 'admin'
        ? 'admin'
        : 'member';
    setEditWorkspaceRole(wsRole);
    const map: Record<string, ClientNumberRole | 'none'> = {};
    for (const n of numbers) map[n.id] = 'none';
    for (const g of member.number_access ?? []) {
      map[g.whatsapp_config_id] = g.role;
    }
    setEditGrants(map);
  }

  async function handleSaveAccess() {
    if (!editingMember) return;
    const grantsArr = grantsRecordToArray(editGrants);
    if (editWorkspaceRole === 'member' && grantsArr.length === 0) {
      toast.error(tAdd('memberNeedsOneNumber'));
      return;
    }
    setSavingAccess(true);
    try {
      await apiFetch(`/api/account/member-access/${editingMember.user_id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspace_role: editWorkspaceRole,
          numbers: editWorkspaceRole === 'admin' ? [] : grantsArr,
        }),
      });
      toast.success(
        t('accessSavedToast', {
          name: editingMember.full_name || t('unnamed'),
        }),
      );
      setEditingMember(null);
      await Promise.all([loadEverything(), refreshProfile()]);
    } catch (err) {
      toast.error(
        err instanceof ApiClientError ? err.message : t('updateRoleFailed'),
      );
    } finally {
      setSavingAccess(false);
    }
  }

  async function handleRemove() {
    if (!removingMember) return;
    setPendingMemberAction(removingMember.user_id);
    try {
      const res = await fetch(
        `/api/account/members/${removingMember.user_id}`,
        { method: 'DELETE' },
      );
      if (!res.ok) {
        const payload = (await res.json().catch(() => ({}))) as {
          error?: string;
        };
        toast.error(payload.error || t('removeFailed'));
        return;
      }
      toast.success(t('removedToast', { name: removingMember.full_name || t('unnamed') }));
      setMembers((prev) =>
        prev.filter((m) => m.user_id !== removingMember.user_id),
      );
      setRemovingMember(null);
    } catch (err) {
      console.error('[MembersTab] remove error:', err);
      toast.error(t('networkError'));
    } finally {
      setPendingMemberAction(null);
    }
  }

  async function handleRevoke(invite: Invitation) {
    try {
      const res = await fetch(`/api/account/invitations/${invite.id}`, {
        method: 'DELETE',
      });
      if (!res.ok) {
        const payload = (await res.json().catch(() => ({}))) as {
          error?: string;
        };
        toast.error(payload.error || t('revokeFailed'));
        return;
      }
      toast.success(t('revokedToast'));
      setInvitations((prev) => prev.filter((i) => i.id !== invite.id));
    } catch (err) {
      console.error('[MembersTab] revoke error:', err);
      toast.error(t('networkError'));
    }
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="size-6 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <section className="animate-in fade-in-50 space-y-6 duration-200">
      <SettingsPanelHead
        title={t('title')}
        description={t('description')}
        action={
          <RequireRole min="admin">
            <Button onClick={() => setInviteOpen(true)}>
              <Plus className="size-4" />
              {t('addUserBtn')}
            </Button>
          </RequireRole>
        }
      />

      {members.length > 0 &&
        (() => {
          const counts = summarize(members.map((m) => getPresence(m.user_id)));
          return (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1.5">
                <PresenceDot status="online" />
                {counts.online} {t('online')}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <PresenceDot status="away" />
                {counts.away} {t('away')}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <PresenceDot status="offline" />
                {counts.offline} {t('offline')}
              </span>
              <span className="text-muted-foreground/70">
                · {t('memberCount', { count: members.length })}
              </span>
            </div>
          );
        })()}

      {/* Roster */}
      <Card>
        <CardContent className="p-0">
          <ul className="divide-y divide-border">
            {members.map((member) => {
              const roleMeta = ROLE_META[member.role];
              const RoleIcon = roleMeta.icon;
              const isSelf = member.user_id === user?.id;
              const isOwnerRow = member.role === 'owner';
              const isAdminRow =
                member.workspace_role === 'owner' ||
                member.workspace_role === 'admin' ||
                member.role === 'owner' ||
                member.role === 'admin';
              const isBusy = pendingMemberAction === member.user_id;
              const presence = getPresence(member.user_id);
              const presenceRow = getRow(member.user_id);
              const presenceText = presenceLabel(
                presence,
                presenceRow?.last_seen_at ?? null,
                now,
              );
              const grants = member.number_access ?? [];

              return (
                <li
                  key={member.user_id}
                  className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:gap-4"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-4">
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <Avatar className="size-9 shrink-0">
                            {member.avatar_url ? (
                              <AvatarImage
                                src={member.avatar_url}
                                alt={member.full_name || t('memberAlt')}
                              />
                            ) : null}
                            <AvatarFallback className="bg-primary/10 text-sm font-medium text-primary">
                              {(member.full_name || member.email || 'U')
                                .charAt(0)
                                .toUpperCase()}
                            </AvatarFallback>
                            <AvatarBadge
                              role="img"
                              aria-label={presenceText}
                              className={PRESENCE_DOT_CLASS[presence]}
                            />
                          </Avatar>
                        }
                      />
                      <TooltipContent>{presenceText}</TooltipContent>
                    </Tooltip>

                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-sm font-medium text-foreground">
                          {member.full_name || t('unnamed')}
                        </span>
                        {isSelf && (
                          <Badge className="bg-muted text-muted-foreground border-border text-[10px] uppercase tracking-wide">
                            {t('you')}
                          </Badge>
                        )}
                        <span
                          className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium ${roleMeta.className}`}
                        >
                          <RoleIcon className="size-3" />
                          {isAdminRow ? tRoles(member.role) : t('memberTier')}
                        </span>
                      </div>
                      {member.email && (
                        <p className="truncate text-xs text-muted-foreground">
                          {member.email}
                        </p>
                      )}
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        {isAdminRow ? (
                          <Badge variant="outline" className="gap-1 text-[10px]">
                            <ShieldCheck className="size-3" />
                            {t('allNumbersBadge')}
                          </Badge>
                        ) : grants.length === 0 ? (
                          <span className="text-xs text-muted-foreground">
                            {t('noNumbersGranted')}
                          </span>
                        ) : (
                          grants.map((g) => {
                            const num = numbersById.get(g.whatsapp_config_id) ?? {
                              id: g.whatsapp_config_id,
                              label: g.whatsapp_config_id.slice(0, 6),
                              color: 'slate',
                            };
                            return (
                              <NumberBadge
                                key={g.whatsapp_config_id}
                                number={num}
                                size="xs"
                                showRole
                                role={g.role}
                              />
                            );
                          })
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="hidden sm:block text-right text-xs text-muted-foreground">
                    {t('joined', { date: fmtDate(member.joined_at) })}
                  </div>

                  <div className="flex items-center gap-2 sm:gap-2">
                    {canManageMembers && !isOwnerRow && !isSelf ? (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => openEditAccess(member)}
                        disabled={isBusy}
                      >
                        <SlidersHorizontal className="size-3.5" />
                        {t('editAccess')}
                      </Button>
                    ) : null}

                    {canManageMembers && !isOwnerRow && !isSelf && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setRemovingMember(member)}
                        disabled={isBusy}
                        className="border-red-500/40 bg-red-500/10 text-red-300 hover:bg-red-500/20 hover:border-red-500/60 hover:text-red-200"
                      >
                        <Trash2 className="size-4" />
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </CardContent>
      </Card>

      {/* Pending invitations — admin+ only */}
      <RequireRole min="admin">
        <div>
          <div className="mb-2 flex items-center gap-2">
            <UsersRound className="size-4 text-muted-foreground" />
            <h3 className="text-sm font-semibold text-foreground">
              {t('pendingInvitations')}
            </h3>
            <Badge className="bg-muted text-muted-foreground border-border">
              {invitations.length}
            </Badge>
          </div>
          {invitations.length > 0 ? (
            <p className="mb-3 text-xs text-muted-foreground">
              {t('inviteHint')}
            </p>
          ) : null}

          {invitations.length === 0 ? (
            <Card>
              <CardContent className="flex flex-col items-center justify-center py-8 text-center">
                <Mail className="size-6 text-muted-foreground" />
                <p className="mt-2 text-sm text-muted-foreground">
                  {t('noPendingTitle')}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {t.rich('noPendingDesc', { bold: (chunks) => <strong>{chunks}</strong> })}
                </p>
              </CardContent>
            </Card>
          ) : (
            <Card>
              <CardContent className="p-0">
                <ul className="divide-y divide-border">
                  {invitations.map((inv) => {
                    const inviteRoleMeta = ROLE_META[inv.role];
                    const InviteRoleIcon = inviteRoleMeta.icon;
                    const invGrants = inv.number_access ?? [];
                    return (
                    <li
                      key={inv.id}
                      className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:gap-4"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-medium text-foreground">
                            {inv.label || t('untitledInvite')}
                          </span>
                          <span
                            className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium ${inviteRoleMeta.className}`}
                          >
                            <InviteRoleIcon className="size-3" />
                            {inv.role === 'admin' ? tRoles(inv.role) : t('memberTier')}
                          </span>
                        </div>
                        {inv.role !== 'admin' && invGrants.length > 0 ? (
                          <div className="mt-1.5 flex flex-wrap gap-1.5">
                            {invGrants.map((g) => {
                              const num = numbersById.get(g.whatsapp_config_id) ?? {
                                id: g.whatsapp_config_id,
                                label: g.whatsapp_config_id.slice(0, 6),
                                color: 'slate',
                              };
                              return (
                                <NumberBadge
                                  key={g.whatsapp_config_id}
                                  number={num}
                                  size="xs"
                                  showRole
                                  role={g.role}
                                />
                              );
                            })}
                          </div>
                        ) : null}
                        <p className="mt-1 text-xs text-muted-foreground">
                          {t('created', { date: fmtDate(inv.created_at) })} · {fmtExpiresIn(inv.expires_at, t)}
                        </p>
                      </div>

                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => handleRevoke(inv)}
                        className="border-red-500/40 bg-red-500/10 text-red-300 hover:bg-red-500/20 hover:border-red-500/60 hover:text-red-200"
                      >
                        <MailX className="size-4" />
                        {t('revoke')}
                      </Button>
                    </li>
                    );
                  })}
                </ul>
              </CardContent>
            </Card>
          )}
        </div>
      </RequireRole>

      <AddUserDialog
        open={inviteOpen}
        onOpenChange={setInviteOpen}
        onCreated={loadEverything}
      />

      {/* Edit Access Sheet */}
      <Sheet
        open={editingMember !== null}
        onOpenChange={(open) => {
          if (!open) setEditingMember(null);
        }}
      >
        <SheetContent className="sm:max-w-md overflow-y-auto">
          <SheetHeader>
            <SheetTitle>
              {t('editAccessTitle', {
                name: editingMember?.full_name || t('unnamed'),
              })}
            </SheetTitle>
            <SheetDescription>
              {editingMember?.email || t('editAccessDesc')}
            </SheetDescription>
          </SheetHeader>

          <div className="px-4 py-2">
            <NumberAccessMatrix
              numbers={numbers}
              workspaceRole={editWorkspaceRole}
              onWorkspaceRoleChange={setEditWorkspaceRole}
              grants={editGrants}
              onGrantChange={(id, r) =>
                setEditGrants((prev) => ({ ...prev, [id]: r }))
              }
              onSelectAllAgent={() => {
                const all: Record<string, ClientNumberRole> = {};
                for (const n of numbers) all[n.id] = 'agent';
                setEditGrants(all);
              }}
            />
          </div>

          <SheetFooter className="border-t border-border pt-4">
            <Button
              variant="outline"
              onClick={() => setEditingMember(null)}
              disabled={savingAccess}
            >
              {t('cancel')}
            </Button>
            <Button
              onClick={() => void handleSaveAccess()}
              disabled={
                savingAccess ||
                (editWorkspaceRole === 'member' &&
                  grantsRecordToArray(editGrants).length === 0)
              }
            >
              {savingAccess ? <Loader2 className="size-4 animate-spin" /> : null}
              {t('saveAccess')}
            </Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>

      <Dialog
        open={removingMember !== null}
        onOpenChange={(open) => {
          if (!open) setRemovingMember(null);
        }}
      >
        <DialogContent className="bg-popover border-border sm:max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-popover-foreground">
              <AlertTriangle className="size-4 text-amber-400" />
              {t('removeDialogTitle')}
            </DialogTitle>
            <DialogDescription className="text-muted-foreground">
              {t.rich('removeDialogDesc', { 
                name: removingMember?.full_name || t('unnamed'),
                bold: (chunks: React.ReactNode) => <strong>{chunks}</strong>
              })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="bg-popover border-border">
            <Button
              variant="outline"
              onClick={() => setRemovingMember(null)}
              className="border-border text-muted-foreground hover:bg-muted"
            >
              {t('cancel')}
            </Button>
            <Button
              onClick={handleRemove}
              disabled={!!pendingMemberAction}
              className="bg-red-600 hover:bg-red-700 text-white"
            >
              {pendingMemberAction ? (
                <>
                  <Loader2 className="size-4 animate-spin" />
                  {t('removing')}
                </>
              ) : (
                t('removeBtn')
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
