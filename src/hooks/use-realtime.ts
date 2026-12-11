"use client";

import { useEffect, useRef, useCallback } from "react";
import type { Message, Conversation } from "@/types";
import { useRealtimeContext } from "@/hooks/use-realtime-provider";

interface RealtimeEvent<T> {
  eventType: "INSERT" | "UPDATE" | "DELETE";
  new: T;
  old: Partial<T>;
}

interface UseRealtimeOptions {
  channelName: string;
  onMessageEvent?: (event: RealtimeEvent<Message>) => void;
  onConversationEvent?: (event: RealtimeEvent<Conversation>) => void;
  enabled?: boolean;
}

export function useRealtime({
  channelName: _channelName,
  onMessageEvent,
  onConversationEvent,
  enabled = true,
}: UseRealtimeOptions) {
  const { isConnected, subscribe } = useRealtimeContext();

  const onMessageRef = useRef(onMessageEvent);
  const onConversationRef = useRef(onConversationEvent);
  useEffect(() => {
    onMessageRef.current = onMessageEvent;
    onConversationRef.current = onConversationEvent;
  });

  useEffect(() => {
    if (!enabled) return;

    const unsubMsg = subscribe("messages", (event) => {
      onMessageRef.current?.({
        eventType: event.eventType,
        new: event.new as unknown as Message,
        old: event.old as unknown as Partial<Message>,
      });
    });

    const unsubConv = subscribe("conversations", (event) => {
      onConversationRef.current?.({
        eventType: event.eventType,
        new: event.new as unknown as Conversation,
        old: event.old as unknown as Partial<Conversation>,
      });
    });

    return () => {
      unsubMsg();
      unsubConv();
    };
  }, [enabled, subscribe]);

  const unsubscribe = useCallback(() => {
    // Lifecycle managed by useEffect / RealtimeProvider.
  }, []);

  return { isConnected: enabled ? isConnected : false, unsubscribe };
}
