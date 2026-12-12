"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useLocation } from "@tanstack/react-router";
import {
  hasMinClientNumberRole,
  useAuth,
  type AuthNumberSummary,
  type ClientEffectiveNumberRole,
  type ClientNumberRole,
} from "@/hooks/use-auth";
import { useRealtimeContext } from "@/hooks/use-realtime-provider";
import { apiFetch } from "@/lib/api-client";

interface NumberScopeContextValue {
  scope: "all" | string;
  selectedNumber: AuthNumberSummary | null;
  numbers: AuthNumberSummary[];
  setScope: (next: "all" | string) => void;
  clearDenied: () => void;
  refreshNumbers: () => Promise<void>;
  denied: boolean;
  deniedId: string | null;
  queryParam: string;
  appendScope: (url: string) => string;
  activeRole: ClientEffectiveNumberRole | null;
  canActInScope: (min: ClientNumberRole) => boolean;
}

const NumberScopeContext = createContext<NumberScopeContextValue | null>(null);

function storageKeyFor(accountId: string | null): string | null {
  return accountId ? `wacrm:wa-scope:${accountId}` : null;
}

function readStoredScope(accountId: string | null): string | null {
  const key = storageKeyFor(accountId);
  if (!key || typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStoredScope(accountId: string | null, value: string): void {
  const key = storageKeyFor(accountId);
  if (!key || typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore storage quota / privacy mode errors.
  }
}

function replaceUrlWa(next: "all" | string): void {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  if (next === "all") {
    url.searchParams.delete("wa");
  } else {
    url.searchParams.set("wa", next);
  }
  const target = `${url.pathname}${url.search}${url.hash}`;
  window.history.replaceState(window.history.state, "", target);
}

export function NumberScopeProvider({ children }: { children: ReactNode }) {
  const {
    user,
    accountId,
    profileLoading,
    numbers: authNumbers,
    isWorkspaceAdmin,
  } = useAuth();
  const { subscribe } = useRealtimeContext();
  const searchStr = useLocation({ select: (l) => l.searchStr });

  const searchWa = useMemo(() => {
    const raw = new URLSearchParams(searchStr).get("wa")?.trim();
    return raw || null;
  }, [searchStr]);

  const [urlWaOverride, setUrlWaOverride] = useState<string | null | undefined>(
    undefined,
  );
  const [persistedScope, setPersistedScope] = useState<string | null>(() =>
    readStoredScope(accountId),
  );
  const [unreadById, setUnreadById] = useState<Record<string, number>>({});
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setUrlWaOverride(undefined);
  }, [searchStr]);

  useEffect(() => {
    setPersistedScope(readStoredScope(accountId));
  }, [accountId]);

  const refreshNumbers = useCallback(async () => {
    if (!user || !accountId) return;
    try {
      const res = await apiFetch<{ numbers: AuthNumberSummary[] }>(
        "/api/whatsapp/numbers",
        { cache: "no-store" },
      );
      const map: Record<string, number> = {};
      for (const n of res.numbers ?? []) {
        if (typeof n.unread_count === "number") {
          map[n.id] = n.unread_count;
        }
      }
      setUnreadById(map);
    } catch {
      // Non-fatal: unread badges are best-effort.
    }
  }, [user, accountId]);

  useEffect(() => {
    if (!user || !accountId) {
      setUnreadById({});
      return;
    }
    void refreshNumbers();
  }, [user, accountId, authNumbers, refreshNumbers]);

  useEffect(() => {
    if (!user || !accountId) return;
    const scheduleRefresh = () => {
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = setTimeout(() => {
        void refreshNumbers();
      }, 350);
    };
    const u1 = subscribe("conversations", scheduleRefresh);
    const u2 = subscribe("messages", scheduleRefresh);
    return () => {
      u1();
      u2();
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
    };
  }, [user, accountId, subscribe, refreshNumbers]);

  const numbers = useMemo<AuthNumberSummary[]>(
    () =>
      authNumbers.map((n) =>
        unreadById[n.id] !== undefined
          ? { ...n, unread_count: unreadById[n.id] }
          : n,
      ),
    [authNumbers, unreadById],
  );

  const effectiveSearchWa =
    urlWaOverride !== undefined ? urlWaOverride : searchWa;

  const resolved = useMemo<{
    scope: "all" | string;
    denied: boolean;
    deniedId: string | null;
  }>(() => {
    const defaultScope = numbers.length === 1 ? numbers[0].id : "all";
    if (profileLoading || !user) {
      return {
        scope:
          effectiveSearchWa && effectiveSearchWa !== "all"
            ? effectiveSearchWa
            : persistedScope ?? "all",
        denied: false,
        deniedId: null,
      };
    }

    if (effectiveSearchWa && effectiveSearchWa !== "all") {
      if (numbers.some((n) => n.id === effectiveSearchWa)) {
        return { scope: effectiveSearchWa, denied: false, deniedId: null };
      }
      return { scope: "all", denied: true, deniedId: effectiveSearchWa };
    }

    if (effectiveSearchWa === "all") {
      return { scope: defaultScope, denied: false, deniedId: null };
    }

    if (persistedScope === "all" && numbers.length !== 1) {
      return { scope: "all", denied: false, deniedId: null };
    }
    if (
      persistedScope &&
      persistedScope !== "all" &&
      numbers.some((n) => n.id === persistedScope)
    ) {
      return { scope: persistedScope, denied: false, deniedId: null };
    }
    return { scope: defaultScope, denied: false, deniedId: null };
  }, [numbers, profileLoading, user, effectiveSearchWa, persistedScope]);

  const setScope = useCallback(
    (next: "all" | string) => {
      const target =
        next === "all" || numbers.some((n) => n.id === next)
          ? next
          : numbers.length === 1
            ? numbers[0].id
            : "all";
      const normalized =
        target === "all" && numbers.length === 1 ? numbers[0].id : target;
      writeStoredScope(accountId, normalized);
      setPersistedScope(normalized);
      setUrlWaOverride(normalized === "all" ? null : normalized);
      replaceUrlWa(normalized);
    },
    [accountId, numbers],
  );

  const clearDenied = useCallback(() => {
    const defaultScope = numbers.length === 1 ? numbers[0].id : "all";
    writeStoredScope(accountId, defaultScope);
    setPersistedScope(defaultScope);
    setUrlWaOverride(null);
    replaceUrlWa("all");
  }, [accountId, numbers]);

  const selectedNumber = useMemo(
    () =>
      resolved.scope === "all"
        ? null
        : (numbers.find((n) => n.id === resolved.scope) ?? null),
    [numbers, resolved.scope],
  );

  const queryParam =
    resolved.scope === "all" ? "" : `wa=${encodeURIComponent(resolved.scope)}`;

  const appendScope = useCallback(
    (url: string) => {
      if (!queryParam) return url;
      const sep = url.includes("?") ? "&" : "?";
      return `${url}${sep}${queryParam}`;
    },
    [queryParam],
  );

  const activeRole = useMemo<ClientEffectiveNumberRole | null>(() => {
    if (isWorkspaceAdmin) return "admin";
    if (selectedNumber) return selectedNumber.my_role;
    // Across "all", highest role the member holds across visible numbers.
    const roles = numbers.map((n) => n.my_role);
    if (roles.includes("admin")) return "admin";
    if (roles.includes("manager")) return "manager";
    if (roles.includes("agent")) return "agent";
    if (roles.includes("viewer")) return "viewer";
    return null;
  }, [isWorkspaceAdmin, selectedNumber, numbers]);

  const canActInScope = useCallback(
    (min: ClientNumberRole): boolean => {
      if (isWorkspaceAdmin) return true;
      if (selectedNumber) {
        return hasMinClientNumberRole(selectedNumber.my_role, min);
      }
      return numbers.some((n) => hasMinClientNumberRole(n.my_role, min));
    },
    [isWorkspaceAdmin, selectedNumber, numbers],
  );

  const value = useMemo<NumberScopeContextValue>(
    () => ({
      scope: resolved.scope,
      selectedNumber,
      numbers,
      setScope,
      clearDenied,
      refreshNumbers,
      denied: resolved.denied,
      deniedId: resolved.deniedId,
      queryParam,
      appendScope,
      activeRole,
      canActInScope,
    }),
    [
      resolved.scope,
      resolved.denied,
      resolved.deniedId,
      selectedNumber,
      numbers,
      setScope,
      clearDenied,
      refreshNumbers,
      queryParam,
      appendScope,
      activeRole,
      canActInScope,
    ],
  );

  return (
    <NumberScopeContext.Provider value={value}>
      {children}
    </NumberScopeContext.Provider>
  );
}

export function useNumberScope(): NumberScopeContextValue {
  const ctx = useContext(NumberScopeContext);
  if (!ctx) {
    return {
      scope: "all",
      selectedNumber: null,
      numbers: [],
      setScope: () => {},
      clearDenied: () => {},
      refreshNumbers: async () => {},
      denied: false,
      deniedId: null,
      queryParam: "",
      appendScope: (u) => u,
      activeRole: null,
      canActInScope: () => false,
    };
  }
  return ctx;
}
