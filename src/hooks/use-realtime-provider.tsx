"use client";

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { useAuth } from "@/hooks/use-auth";
import { RealtimeWebSocketClient } from "@/lib/realtime/client";
import type { RealtimeBroadcastEvent, RealtimeTable } from "@/lib/realtime/types";

interface RealtimeContextValue {
  isConnected: boolean;
  subscribe: (
    table: RealtimeTable,
    listener: (event: RealtimeBroadcastEvent) => void,
  ) => () => void;
}

const RealtimeContext = createContext<RealtimeContextValue | null>(null);

export function RealtimeProvider({ children }: { children: ReactNode }) {
  const { user, accountId } = useAuth();
  const [isConnected, setIsConnected] = useState(false);
  const client = useMemo(() => new RealtimeWebSocketClient(), []);

  useEffect(() => {
    const unsubConn = client.onConnectionChange(setIsConnected);
    if (user && accountId) {
      client.start();
    } else {
      client.stop();
    }
    return () => {
      unsubConn();
      client.stop();
    };
  }, [client, user, accountId]);

  const value = useMemo<RealtimeContextValue>(
    () => ({
      isConnected,
      subscribe: (table, listener) => client.subscribe(table, listener),
    }),
    [isConnected, client],
  );

  return (
    <RealtimeContext.Provider value={value}>
      {children}
    </RealtimeContext.Provider>
  );
}

export function useRealtimeContext(): RealtimeContextValue {
  const ctx = useContext(RealtimeContext);
  if (!ctx) {
    return {
      isConnected: false,
      subscribe: () => () => {},
    };
  }
  return ctx;
}
