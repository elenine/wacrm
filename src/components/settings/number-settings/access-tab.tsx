"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2, Mail, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "use-intl";
import { useAuth, type ClientNumberRole } from "@/hooks/use-auth";
import { apiFetch, ApiClientError } from "@/lib/api-client";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { NumberInviteDto, NumberMemberDto } from "./shared";

export function NumberAccessTab({ numberId }: { numberId: string }) {
  const t = useTranslations("Settings.numbers");
  const tRoles = useTranslations("Numbers.roles");
  const { user, isWorkspaceAdmin, refreshProfile } = useAuth();
  const [members, setMembers] = useState<NumberMemberDto[]>([]);
  const [invitations, setInvitations] = useState<NumberInviteDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyUserId, setBusyUserId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{
        members: NumberMemberDto[];
        invitations: NumberInviteDto[];
      }>(`/api/whatsapp/numbers/${numberId}/members`, { cache: "no-store" });
      setMembers(res.members ?? []);
      setInvitations(res.invitations ?? []);
    } catch (err) {
      toast.error(
        err instanceof ApiClientError ? err.message : t("loadMembersFailed"),
      );
    } finally {
      setLoading(false);
    }
  }, [numberId, t]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleRoleChange(
    member: NumberMemberDto,
    next: ClientNumberRole | "none",
  ) {
    const prevRole = member.role;
    const mapped = next === "none" ? null : next;
    if (prevRole === mapped) return;

    setBusyUserId(member.user_id);
    setMembers((curr) =>
      curr.map((m) =>
        m.user_id === member.user_id ? { ...m, role: mapped } : m,
      ),
    );
    try {
      await apiFetch(`/api/whatsapp/numbers/${numberId}/members`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ user_id: member.user_id, role: mapped }),
      });
      await refreshProfile();
      toast.success(t("access.updatedToast"));
    } catch (err) {
      setMembers((curr) =>
        curr.map((m) =>
          m.user_id === member.user_id ? { ...m, role: prevRole } : m,
        ),
      );
      toast.error(
        err instanceof ApiClientError ? err.message : t("saveFailed"),
      );
    } finally {
      setBusyUserId(null);
    }
  }

  if (loading) {
    return (
      <Card>
        <CardContent className="flex justify-center py-12">
          <Loader2 className="size-6 animate-spin text-primary" />
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>{t("access.title")}</CardTitle>
          <CardDescription>{t("access.desc")}</CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          <div className="divide-y divide-border border-t border-border">
            {members.map((m) => {
              const isSelf = m.user_id === user?.id;
              const disabled =
                busyUserId === m.user_id || (!isWorkspaceAdmin && isSelf);
              const val = m.role && m.role !== "admin" ? m.role : "none";

              return (
                <div
                  key={m.user_id}
                  className="flex flex-col gap-2 px-5 py-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-medium text-foreground">
                        {m.full_name || m.email || m.user_id}
                      </span>
                      {m.workspace_role !== "member" ? (
                        <Badge variant="outline" className="text-[10px]">
                          {m.workspace_role}
                        </Badge>
                      ) : null}
                    </div>
                    {m.email ? (
                      <p className="truncate text-xs text-muted-foreground">
                        {m.email}
                      </p>
                    ) : null}
                  </div>

                  {m.locked ? (
                    <Badge variant="outline" className="w-fit gap-1 text-xs">
                      <ShieldCheck className="size-3" />
                      {t("allNumbersLocked")}
                    </Badge>
                  ) : (
                    <Select
                      value={val}
                      onValueChange={(v) =>
                        v &&
                        void handleRoleChange(
                          m,
                          v as ClientNumberRole | "none",
                        )
                      }
                      disabled={disabled}
                    >
                      <SelectTrigger className="w-40">
                        <SelectValue>
                          {val === "none" ? t("noAccess") : tRoles(val)}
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
              );
            })}
          </div>
        </CardContent>
      </Card>

      {invitations.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Mail className="size-4 text-muted-foreground" />
              {t("access.pendingInvitesTitle")}
            </CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            <div className="divide-y divide-border border-t border-border">
              {invitations.map((inv) => (
                <div
                  key={inv.id}
                  className="flex items-center justify-between gap-3 px-5 py-3 text-sm"
                >
                  <div>
                    <p className="font-medium text-foreground">
                      {inv.label || t("access.untitledInvite")}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {new Date(inv.expires_at).toLocaleDateString()}
                    </p>
                  </div>
                  {inv.role ? (
                    <Badge variant="secondary">
                      {tRoles(inv.role as ClientNumberRole)}
                    </Badge>
                  ) : null}
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
