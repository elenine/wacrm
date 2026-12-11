"use client";

import { useEffect, useRef, useState } from "react";
import { useAuth } from "@/hooks/use-auth";
import { useRealtimeContext } from "@/hooks/use-realtime-provider";
import { apiFetch } from "@/lib/api-client";
import { applyUnreadChange, type UnreadChange } from "@/lib/inbox/unread-set";

export function useTotalUnread(): number {
  const { accountId } = useAuth();
  const { subscribe } = useRealtimeContext();
  const [total, setTotal] = useState(0);
  const unreadIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!accountId) return;
    let cancelled = false;
    unreadIdsRef.current.clear();

    (async () => {
      try {
        const res = await apiFetch<{ conversations?: Array<{ id: string }> }>(
          "/api/conversations?unreadOnly=1",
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
      applyUnreadChange(unreadIds, event as unknown as UnreadChange);
      setTotal(unreadIds.size);
    });

    return () => {
      cancelled = true;
      unsub();
    };
  }, [accountId, subscribe]);

  return accountId ? total : 0;
}
