"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { useRealtimeContext } from "@/hooks/use-realtime-provider";
import { apiFetch } from "@/lib/api-client";
import type { Message } from "@/types";
import {
  DEFAULT_NOTIFICATION_LABELS,
  buildNotificationContent,
  getNotificationPermission,
  pickContactDisplayName,
  readBrowserNotifyPref,
  shouldNotifyForMessage,
  subscribeBrowserNotifyPref,
  viewedConversationFromLocation,
  type NotificationLabels,
} from "@/lib/notifications/browser-notify";

const serverSnapshot = () => false;

export function useBrowserNotifyPref(): boolean {
  return useSyncExternalStore(
    subscribeBrowserNotifyPref,
    readBrowserNotifyPref,
    serverSnapshot,
  );
}

export function useBrowserNotifications(): void {
  const enabled = useBrowserNotifyPref();
  const navigate = useNavigate();
  const { subscribe } = useRealtimeContext();
  const t = useTranslations("Settings.browserNotifications.labels");

  const labelsRef = useRef<NotificationLabels>(DEFAULT_NOTIFICATION_LABELS);
  useEffect(() => {
    labelsRef.current = {
      fallbackTitle: t("fallbackTitle"),
      image: t("image"),
      audio: t("audio"),
      video: t("video"),
      document: t("document"),
      location: t("location"),
      template: t("template"),
    };
  });

  const seenRef = useRef<Map<string, number>>(new Map());

  useEffect(() => {
    if (!enabled) return;
    if (getNotificationPermission() === "unsupported") return;

    let cancelled = false;

    const notify = async (msg: Message) => {
      let contact: {
        name?: string | null;
        wa_username?: string | null;
        phone?: string | null;
      } | null = null;

      try {
        const res = await apiFetch<{
          conversation?: {
            contact?: {
              name?: string | null;
              wa_username?: string | null;
              phone?: string | null;
            } | null;
          };
        }>(`/api/conversations/${encodeURIComponent(msg.conversation_id)}`);
        contact = res.conversation?.contact ?? null;
      } catch {
        // Fallback to generic title.
      }
      if (cancelled) return;

      const { title, body } = buildNotificationContent(
        msg,
        pickContactDisplayName(contact),
        labelsRef.current,
      );

      try {
        const notification = new Notification(title, {
          body,
          tag: msg.conversation_id,
          icon: "/icon.svg",
        });
        notification.onclick = () => {
          window.focus();
          void navigate({
            to: "/inbox",
            search: { c: msg.conversation_id },
          });
          notification.close();
        };
      } catch (err) {
        console.error("[useBrowserNotifications] failed to show:", err);
      }
    };

    const unsub = subscribe("messages", (event) => {
      if (event.eventType !== "INSERT") return;
      if (getNotificationPermission() !== "granted") return;
      const msg = event.new as unknown as Message;
      const shouldNotify = shouldNotifyForMessage(msg, {
        documentVisible: document.visibilityState === "visible",
        viewingConversationId: viewedConversationFromLocation(
          window.location.pathname,
          window.location.search,
        ),
        seen: seenRef.current,
      });
      if (!shouldNotify) return;
      void notify(msg);
    });

    return () => {
      cancelled = true;
      unsub();
    };
  }, [enabled, navigate, subscribe]);
}
