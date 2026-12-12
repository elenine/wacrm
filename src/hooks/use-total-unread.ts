"use client";

import { useEffect, useRef, useState } from "react";
import { useAuth } from "@/hooks/use-auth";
import { useNumberScope } from "@/hooks/use-number-scope";
import { useRealtimeContext } from "@/hooks/use-realtime-provider";
import { apiFetch } from "@/lib/api-client";
import { applyUnreadChange, type UnreadChange } from "@/lib/inbox/unread-set";

export function useTotalUnread(): number {
  const { accountId, isWorkspaceAdmin, numberRole } = useAuth();
  const { scope, appendScope } = useNumberScope();
  const { subscribe } = useRealtimeContext();
  const [total, setTotal] = useState(0);
  const unreadIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!accountId) return;
    let cancelled = false;
    unreadIdsRef.current.clear();
    setTotal(0);

    (async () => {
      try {
        const res = await apiFetch<{ conversations?: Array<{ id: string }> }>(
          appendScope("/api/conversations?unreadOnly=1"),
        );
        if (cancelled) return;
        const unreadIds = unreadIdsRef.current;
        for (const row of res.conversations ?? []) {
          unreadIds.add(row.id);
        }
        setTotal(unreadIds.size);
      } catch {
        // Non-fatal sidebar badge fetch error.
      }
    })();

    const unsub = subscribe("conversations", (event) => {
      const unreadIds = unreadIdsRef.current;
      if (event.eventType !== "DELETE") {
        const nextRow = event.new as
          | { id?: string; whatsapp_config_id?: string | null }
          | undefined;
        const cfgId = nextRow?.whatsapp_config_id;
        const outOfScope =
          scope !== "all"
            ? cfgId !== undefined && cfgId !== scope
            : !isWorkspaceAdmin && cfgId !== undefined && (!cfgId || !numberRole(cfgId));
        if (outOfScope) {
          if (nextRow?.id && unreadIds.delete(nextRow.id)) {
            setTotal(unreadIds.size);
          }
          return;
        }
      }
      applyUnreadChange(unreadIds, event as unknown as UnreadChange);
      setTotal(unreadIds.size);
    });

    return () => {
      cancelled = true;
      unsub();
    };
  }, [accountId, scope, appendScope, isWorkspaceAdmin, numberRole, subscribe]);

  return accountId ? total : 0;
}
