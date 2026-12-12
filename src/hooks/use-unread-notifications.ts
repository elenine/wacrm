"use client";

import { useEffect, useState } from "react";
import { useAuth } from "@/hooks/use-auth";
import { useNumberScope } from "@/hooks/use-number-scope";
import { useRealtimeContext } from "@/hooks/use-realtime-provider";
import { apiFetch } from "@/lib/api-client";
import { unreadCountChange } from "@/lib/notifications/unread-count";
import type { Notification } from "@/types";

export function useUnreadNotifications(): number {
  const { accountId, isWorkspaceAdmin } = useAuth();
  const { scope, appendScope } = useNumberScope();
  const { subscribe } = useRealtimeContext();
  const [count, setCount] = useState(0);

  useEffect(() => {
    if (!accountId) return;
    let cancelled = false;

    const loadCount = async () => {
      try {
        const res = await apiFetch<{ count?: number }>(
          appendScope("/api/notifications?countOnly=1"),
        );
        if (!cancelled) {
          setCount(res.count ?? 0);
        }
      } catch {
        // Non-fatal badge fetch error.
      }
    };

    void loadCount();

    const unsub = subscribe("notifications", (event) => {
      const change = unreadCountChange(
        {
          eventType: event.eventType,
          new: event.new as Partial<Notification>,
          old: event.old as Partial<Notification>,
        },
        accountId,
      );
      if (change.kind === "refetch") {
        void loadCount();
      } else if (change.delta !== 0) {
        if (scope !== "all" || !isWorkspaceAdmin) {
          void loadCount();
        } else {
          setCount((n) => Math.max(0, n + change.delta));
        }
      }
    });

    return () => {
      cancelled = true;
      unsub();
    };
  }, [accountId, scope, appendScope, isWorkspaceAdmin, subscribe]);

  return accountId ? count : 0;
}
