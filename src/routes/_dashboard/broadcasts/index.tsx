import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { Radio, Plus, Loader2 } from "lucide-react";

import { apiFetch } from "@/lib/api-client";
import { getT } from "@/lib/i18n/translate";
import type { Broadcast, WhatsAppAccountSummary } from "@/types";
import {
  sortWhatsAppConfigs,
} from "@/lib/whatsapp/config-lookup";
import { Button } from "@/components/ui/button";
import { NumberBadge } from "@/components/numbers/number-badge";
import { ScopeGate } from "@/components/numbers/scope-gate";
import { useAuth } from "@/hooks/use-auth";
import { useNumberScope } from "@/hooks/use-number-scope";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useCan } from "@/hooks/use-can";
import { GatedButton } from "@/components/ui/gated-button";
import { getBroadcastStatus } from "@/lib/broadcast-status";

const tSidebar = getT("Sidebar");

/**
 * Poll cadence while any broadcast is sending.
 */
const POLL_INTERVAL_MS = 5_000;

function percent(numerator: number, denominator: number): number {
  if (!denominator) return 0;
  return Math.round((numerator / denominator) * 100);
}

function RateCell({
  value,
  total,
  color,
}: {
  value: number;
  total: number;
  /** Tailwind bg class for the fill, e.g. "bg-primary" */
  color: string;
}) {
  const pct = percent(value, total);
  return (
    <div className="flex items-center gap-2">
      <span className="w-10 text-right text-xs tabular-nums text-muted-foreground">
        {pct}%
      </span>
      <div className="h-1.5 w-20 overflow-hidden rounded-full bg-muted">
        <div
          className={`h-1.5 rounded-full ${color}`}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

export const Route = createFileRoute("/_dashboard/broadcasts/")({
  head: () => ({
    meta: [{ title: `${tSidebar("broadcasts")} | wacrm` }],
  }),
  component: BroadcastsPage,
});

function BroadcastsPage() {
  const navigate = useNavigate();
  const t = useTranslations("Broadcasts.page");
  const tStatus = useTranslations("Broadcasts.status");
  const tGate = useTranslations("GatedButton");
  const canCreateBase = useCan("send-messages");
  const { isWorkspaceAdmin, hasAnyNumberRole, numbers: scopedNumbers } = useAuth();
  const { scope, appendScope, canActInScope } = useNumberScope();
  const canCreate =
    canCreateBase &&
    (scope === "all"
      ? isWorkspaceAdmin || hasAnyNumberRole("agent")
      : canActInScope("agent"));
  const [broadcasts, setBroadcasts] = useState<Broadcast[]>([]);
  const [whatsappAccounts, setWhatsappAccounts] = useState<
    WhatsAppAccountSummary[]
  >([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Used to kick off polling only while something is actively sending.
  const pollTimer = useRef<ReturnType<typeof setInterval> | null>(null);

  const fetchBroadcasts = useCallback(async () => {
    try {
      const [broadcastsRes, configsRes] = await Promise.all([
        apiFetch<{ broadcasts: Broadcast[] }>(appendScope("/api/broadcasts")),
        apiFetch<{ configs: (WhatsAppAccountSummary & { created_at?: string })[] }>(
          "/api/whatsapp/config?list=1",
        ),
      ]);

      setBroadcasts(broadcastsRes.broadcasts ?? []);
      setWhatsappAccounts(sortWhatsAppConfigs(configsRes.configs ?? []));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("errorLoad"));
    } finally {
      setLoading(false);
    }
  }, [t, appendScope]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    void Promise.resolve().then(() => {
      if (active) void fetchBroadcasts();
    });
    return () => {
      active = false;
    };
  }, [fetchBroadcasts, scope]);

  const anySending = useMemo(
    () => broadcasts.some((b) => b.status === "sending"),
    [broadcasts],
  );

  useEffect(() => {
    function startPolling() {
      if (pollTimer.current) return;
      pollTimer.current = setInterval(() => {
        void fetchBroadcasts();
      }, POLL_INTERVAL_MS);
    }
    function stopPolling() {
      if (!pollTimer.current) return;
      clearInterval(pollTimer.current);
      pollTimer.current = null;
    }

    // Pause polling while the tab is hidden — keeps the backend quiet when
    // the user is away, and ensures a fresh fetch the moment they
    // refocus so they don't see stale data on return.
    function handleVisibilityChange() {
      if (!anySending) return;
      if (document.visibilityState === "hidden") {
        stopPolling();
      } else {
        void fetchBroadcasts();
        startPolling();
      }
    }

    if (anySending && document.visibilityState === "visible") {
      startPolling();
    } else {
      stopPolling();
    }
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      stopPolling();
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [anySending, fetchBroadcasts]);

  if (loading) {
    return (
      <ScopeGate>
        <div className="flex h-64 items-center justify-center">
          <Loader2 className="h-6 w-6 animate-spin text-primary" />
        </div>
      </ScopeGate>
    );
  }

  if (error) {
    return (
      <ScopeGate>
        <div className="flex h-64 flex-col items-center justify-center gap-2">
          <p className="text-sm text-red-400">{error}</p>
          <Button variant="outline" onClick={() => window.location.reload()}>
            {t("retry")}
          </Button>
        </div>
      </ScopeGate>
    );
  }

  return (
    <ScopeGate>
      <div className="space-y-6">
      {/* Top indeterminate progress bar: only visible while a broadcast
          is mid-send. Pure CSS animation so no extra deps. */}
      {anySending && (
        <div
          role="progressbar"
          aria-label={t("broadcastInProgress")}
          className="broadcast-indeterminate fixed inset-x-0 top-0 z-40 h-0.5 overflow-hidden bg-muted"
        >
          <div className="broadcast-indeterminate-bar h-0.5 bg-primary" />
          <style>{`
            .broadcast-indeterminate-bar {
              width: 33%;
              transform: translateX(-100%);
              animation: broadcast-slide 1.6s cubic-bezier(0.4, 0, 0.2, 1)
                infinite;
            }
            @keyframes broadcast-slide {
              0% {
                transform: translateX(-100%);
              }
              100% {
                transform: translateX(400%);
              }
            }
          `}</style>
        </div>
      )}

      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">{t("title")}</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {t("subtitle")}
          </p>
        </div>
        <GatedButton
          canAct={canCreate}
          gateReason={tGate("reasons.createBroadcasts")}
          onClick={() => void navigate({ to: "/broadcasts/new" })}
          className="bg-primary text-primary-foreground hover:bg-primary/90"
        >
          <Plus className="h-4 w-4" />
          {t("newBroadcast")}
        </GatedButton>
      </div>

      {broadcasts.length === 0 ? (
        <div className="flex h-64 flex-col items-center justify-center rounded-xl border border-border bg-card">
          <Radio className="mb-3 h-10 w-10 text-muted-foreground" />
          <p className="text-sm font-medium text-foreground">
            {t("noBroadcastsYet")}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            {t("createFirst")}
          </p>
          <GatedButton
            canAct={canCreate}
            gateReason={tGate("reasons.createBroadcasts")}
            onClick={() => void navigate({ to: "/broadcasts/new" })}
            className="mt-4 bg-primary text-primary-foreground hover:bg-primary/90"
          >
            <Plus className="h-4 w-4" />
            {t("newBroadcast")}
          </GatedButton>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border bg-card">
          <Table>
            <TableHeader>
              <TableRow className="border-border hover:bg-transparent">
                <TableHead className="text-muted-foreground">
                  {t("table.name")}
                </TableHead>
                <TableHead className="hidden text-muted-foreground md:table-cell">
                  {t("table.template")}
                </TableHead>
                <TableHead className="hidden text-right text-muted-foreground sm:table-cell">
                  {t("table.recipients")}
                </TableHead>
                <TableHead className="hidden text-muted-foreground lg:table-cell">
                  {t("table.delivery")}
                </TableHead>
                <TableHead className="hidden text-muted-foreground lg:table-cell">
                  {t("table.read")}
                </TableHead>
                <TableHead className="text-muted-foreground">
                  {t("table.status")}
                </TableHead>
                <TableHead className="hidden text-muted-foreground sm:table-cell">
                  {t("table.date")}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {broadcasts.map((broadcast) => {
                const status = getBroadcastStatus(broadcast.status);
                const channel =
                  whatsappAccounts.length > 1 && broadcast.whatsapp_config_id
                    ? (scopedNumbers.find(
                        (a) => a.id === broadcast.whatsapp_config_id,
                      ) ??
                      whatsappAccounts.find(
                        (a) => a.id === broadcast.whatsapp_config_id,
                      ) ??
                      null)
                    : null;
                return (
                  <TableRow
                    key={broadcast.id}
                    className="cursor-pointer border-border hover:bg-muted/50"
                    onClick={() =>
                      void navigate({
                        to: "/broadcasts/$id",
                        params: { id: broadcast.id },
                      })
                    }
                  >
                    <TableCell className="font-medium text-foreground">
                      <div className="flex flex-wrap items-center gap-2">
                        <span>{broadcast.name}</span>
                        {channel && <NumberBadge number={channel} size="xs" />}
                      </div>
                    </TableCell>
                    <TableCell className="hidden text-muted-foreground md:table-cell">
                      {broadcast.template_name}
                    </TableCell>
                    <TableCell className="hidden text-right text-muted-foreground tabular-nums sm:table-cell">
                      {broadcast.total_recipients}
                    </TableCell>
                    <TableCell className="hidden lg:table-cell">
                      <RateCell
                        value={broadcast.delivered_count}
                        total={broadcast.total_recipients}
                        color="bg-primary"
                      />
                    </TableCell>
                    <TableCell className="hidden lg:table-cell">
                      <RateCell
                        value={broadcast.read_count}
                        total={broadcast.total_recipients}
                        color="bg-blue-500"
                      />
                    </TableCell>
                    <TableCell>
                      <span
                        className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium ${status.classes}`}
                      >
                        {status.pulse && (
                          <span className="relative flex h-1.5 w-1.5">
                            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-yellow-400 opacity-75" />
                            <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-yellow-400" />
                          </span>
                        )}
                        {tStatus(status.label)}
                      </span>
                    </TableCell>
                    <TableCell className="hidden text-muted-foreground sm:table-cell">
                      {new Date(broadcast.created_at).toLocaleDateString()}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
      </div>
    </ScopeGate>
  );
}
