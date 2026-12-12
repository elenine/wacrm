import { useState, useCallback, useEffect, useRef } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { apiFetch } from "@/lib/api-client";
import { getT } from "@/lib/i18n/translate";
import { useAuth } from "@/hooks/use-auth";
import { useNumberScope } from "@/hooks/use-number-scope";
import { ScopeGate } from "@/components/numbers/scope-gate";
import type {
  Conversation,
  Message,
  Contact,
  ConversationStatus,
  WhatsAppAccountSummary,
} from "@/types";
import { sortWhatsAppConfigs } from "@/lib/whatsapp/config-lookup";
import { useRealtime } from "@/hooks/use-realtime";
import { ConversationList } from "@/components/inbox/conversation-list";
import { parseInboxFilter } from "@/lib/inbox/inbox-filters";
import { MessageThread } from "@/components/inbox/message-thread";
import { ContactSidebar } from "@/components/inbox/contact-sidebar";
import { WifiOff } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  applyMessageUpdate,
  applyRealtimeInsert,
  mergeFetchedPage,
  prependOlderMessages,
} from "@/lib/inbox/optimistic-messages";

const tSidebar = getT("Sidebar");

// Remembers the agent's show/hide choice for the desktop contact panel
// across reloads and sessions (device-scoped, like the theme prefs).
const CONTACT_PANEL_STORAGE_KEY = "wacrm:inbox:contact-panel-open";

// The width at which the contact panel fits beside the thread, matching the
// `lg:` prefix on its wrapper below (Tailwind's `lg` is 64rem). Kept next to
// the wrapper's breakpoint so the two can't quietly drift apart.
const CONTACT_PANEL_MEDIA_QUERY = "(min-width: 64rem)";

interface InboxSearch {
  c?: string;
  conversation?: string;
  filter?: string;
}

export const Route = createFileRoute("/_dashboard/inbox")({
  validateSearch: (search: Record<string, unknown>): InboxSearch => ({
    c: typeof search.c === "string" && search.c ? search.c : undefined,
    conversation:
      typeof search.conversation === "string" && search.conversation
        ? search.conversation
        : undefined,
    filter:
      typeof search.filter === "string" && search.filter
        ? search.filter
        : undefined,
  }),
  head: () => ({
    meta: [{ title: `${tSidebar("inbox")} | wacrm` }],
  }),
  component: InboxPage,
});

function InboxPage() {
  const t = useTranslations("Inbox.page");
  const navigate = useNavigate();
  const search = Route.useSearch();
  const { accountId, accountStatus } = useAuth();
  const { scope, selectedNumber } = useNumberScope();
  const scopeRef = useRef(scope);
  useEffect(() => {
    scopeRef.current = scope;
  }, [scope]);
  /**
   * `?c=<id>` (or `?conversation=<id>`) deep-link support. Used when landing
   * here from the dashboard's recent-conversations list so the right thread
   * opens automatically instead of showing the empty center panel.
   */
  const deepLinkConvId = search.c ?? search.conversation ?? null;

  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeConversation, setActiveConversation] =
    useState<Conversation | null>(null);
  const [activeContact, setActiveContact] = useState<Contact | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [whatsappConnected, setWhatsappConnected] = useState<boolean | null>(
    null,
  );
  const [whatsappAccounts, setWhatsappAccounts] = useState<
    WhatsAppAccountSummary[]
  >([]);
  /**
   * Bumped whenever we want children (ConversationList, MessageThread)
   * to refetch from the DB — used as a safety net against missed
   * realtime events. Bumped on WS reconnect and on tab visibility →
   * visible. The initial mount fetches don't depend on this; they fire
   * once on conversationId-change as usual.
   */
  const [resyncToken, setResyncToken] = useState(0);

  /**
   * Whether the desktop contact sidebar (tags / deals / notes) is shown.
   * Defaults to `true` (the historical behaviour) and is restored from
   * localStorage after mount. We deliberately do NOT read localStorage in
   * the initializer: the server renders with `true`, so reading a stored
   * `false` synchronously would produce a hydration mismatch. The effect
   * below reconciles to the stored value right after mount instead.
   */
  const [contactPanelOpen, setContactPanelOpen] = useState(true);
  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (!active) return;
      try {
        const stored = localStorage.getItem(CONTACT_PANEL_STORAGE_KEY);
        if (stored !== null) setContactPanelOpen(stored === "true");
      } catch {
        // localStorage can throw in private-browsing / sandboxed contexts.
      }
    });
    return () => {
      active = false;
    };
  }, []);

  /**
   * Whether the viewport is wide enough to show the panel at all. The
   * wrapper's `hidden lg:block` only hides it: below `lg` the sidebar still
   * mounted and ran its deals / notes / tags fetches on every phone, for a
   * panel nobody can see. Starts `true` to match the server render and
   * reconciles after mount, for the same hydration reason as the flag above.
   */
  const [panelFits, setPanelFits] = useState(true);
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia(CONTACT_PANEL_MEDIA_QUERY);
    const apply = () => setPanelFits(mq.matches);
    apply();
    mq.addEventListener?.("change", apply);
    return () => mq.removeEventListener?.("change", apply);
  }, []);

  const handleToggleContactPanel = useCallback(() => {
    setContactPanelOpen((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(CONTACT_PANEL_STORAGE_KEY, String(next));
      } catch {
        // Persistence is best-effort; ignore storage failures.
      }
      return next;
    });
  }, []);

  // Fire the deep-link auto-select exactly once per URL — subsequent
  // list refreshes (realtime, manual refetch) must not snap the user
  // back to the deep-linked conversation if they've already clicked
  // elsewhere.
  const autoSelectedForDeepLinkRef = useRef<string | null>(null);

  // Tracks conversations whose hydrate fetch is currently in flight. The
  // conv-INSERT and the first-message-INSERT events both call into
  // hydrateConversation; the dedupe here keeps it at one refetch per
  // new conversation even when both events arrive within milliseconds.
  const hydratingConvIdsRef = useRef<Set<string>>(new Set());

  /**
   * Synchronous mirror of the conversation ids currently in `conversations`
   * state. Event handlers need to know "do we already have this conv?"
   * without waiting for a setState updater to run — updaters fire during
   * reconciliation, *after* the synchronous handler code returns, so a
   * `let foundInList = false; setState(p => { foundInList = ...; return ... })`
   * flag reads as `false` in the same tick. The ref is kept in sync via the
   * effect below.
   */
  const knownConvIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    const next = new Set<string>();
    for (const c of conversations) next.add(c.id);
    knownConvIdsRef.current = next;
  }, [conversations]);

  // Pull the conversation row with its `contact` joined and merge it
  // into state. Needed because realtime payloads only carry the row's
  // own columns — a brand-new conversation arrives without a contact,
  // which surfaced as "Unknown" names, empty avatars, and conversations
  // stuck on "No messages yet" until the user reloaded. Also self-heals
  // if a realtime event was missed: callers can invoke this whenever
  // they reference a conversation id they don't recognise.
  const hydrateConversation = useCallback(async (convId: string) => {
    if (hydratingConvIdsRef.current.has(convId)) return;
    hydratingConvIdsRef.current.add(convId);
    try {
      const data = await apiFetch<{ conversation?: Conversation }>(
        `/api/conversations/${convId}`,
      );
      const fetched = data.conversation;
      if (!fetched) return;
      if (
        scopeRef.current !== "all" &&
        fetched.whatsapp_config_id !== scopeRef.current
      ) {
        return;
      }
      setConversations((prev) => {
        const existing = prev.find((c) => c.id === fetched.id);
        if (existing) {
          // Already in state — keep its fields (a realtime UPDATE may
          // have landed while the fetch was in flight and patched
          // last_message_text / unread_count to fresher values than
          // the row we just read). Only backfill `contact`, which the
          // realtime payloads never carry.
          return prev.map((c) =>
            c.id === fetched.id
              ? { ...c, contact: c.contact ?? fetched.contact }
              : c,
          );
        }
        return [fetched, ...prev];
      });
    } catch (error) {
      console.error("Failed to hydrate conversation:", error);
    } finally {
      hydratingConvIdsRef.current.delete(convId);
    }
  }, []);

  // Check WhatsApp connection status on mount / account load
  useEffect(() => {
    if (accountStatus === "loading" || !accountId) return;

    let cancelled = false;
    (async () => {
      try {
        const data = await apiFetch<{
          configs?: (WhatsAppAccountSummary & { created_at?: string })[];
        }>("/api/whatsapp/config?list=1");
        if (cancelled) return;
        const sorted = sortWhatsAppConfigs(data.configs ?? []);
        setWhatsappAccounts(sorted);
        setWhatsappConnected(sorted.some((c) => c.status === "connected"));
      } catch (err) {
        if (!cancelled) {
          console.error("Failed to load WhatsApp configs:", err);
          setWhatsappConnected(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [accountId, accountStatus]);

  const effectiveWhatsappConnected =
    accountStatus !== "loading" && !accountId
      ? false
      : selectedNumber
        ? selectedNumber.status === "connected"
        : whatsappConnected;

  // Handle realtime message events
  const handleMessageEvent = useCallback(
    (event: { eventType: string; new: Message; old: Partial<Message> }) => {
      const newMsg = event.new;

      if (event.eventType === "INSERT") {
        // Add to messages if it belongs to active conversation
        if (
          activeConversation &&
          newMsg.conversation_id === activeConversation.id
        ) {
          setMessages((prev) => applyRealtimeInsert(prev, newMsg));
        }

        // Update conversation list preview. We need to know *synchronously*
        // whether the conv is already in state to decide between patching
        // the preview and triggering a hydrate — see the comment on
        // knownConvIdsRef for why a closure flag inside the updater would
        // always read false here.
        if (knownConvIdsRef.current.has(newMsg.conversation_id)) {
          setConversations((prev) =>
            prev.map((c) =>
              c.id === newMsg.conversation_id
                ? {
                    ...c,
                    last_message_text: newMsg.content_text ?? "",
                    last_message_at: newMsg.created_at,
                    unread_count:
                      activeConversation?.id === newMsg.conversation_id
                        ? 0
                        : c.unread_count + 1,
                  }
                : c,
            ),
          );
        } else {
          // First time we're seeing this conv: the conv-INSERT event
          // hasn't landed yet, or was missed. Hydrate from the DB so
          // the row surfaces with its `contact` joined; the conv-UPDATE
          // event the webhook emits right after the message INSERT will
          // converge state when it arrives.
          void hydrateConversation(newMsg.conversation_id);
        }
      }

      if (event.eventType === "UPDATE") {
        // Update message status
        setMessages((prev) =>
          prev.map((m) => (m.id === newMsg.id ? { ...m, ...newMsg } : m)),
        );
      }
    },
    [activeConversation, hydrateConversation],
  );

  // Handle realtime conversation events
  const handleConversationEvent = useCallback(
    (event: {
      eventType: string;
      new: Conversation;
      old: Partial<Conversation>;
    }) => {
      const conv = event.new;
      if (
        scope !== "all" &&
        conv.whatsapp_config_id &&
        conv.whatsapp_config_id !== scope
      ) {
        return;
      }

      if (event.eventType === "INSERT") {
        // Prepend immediately for snappy UX so the new conv shows in the
        // list right away, then hydrate to fill in the `contact` join
        // (realtime payloads never include joins). Skip both if we
        // already have the row — that shouldn't happen normally, but
        // out-of-order delivery would have us prepending a duplicate.
        if (!knownConvIdsRef.current.has(conv.id)) {
          setConversations((prev) => {
            if (prev.some((c) => c.id === conv.id)) return prev;
            return [conv, ...prev];
          });
          void hydrateConversation(conv.id);
        }
      }

      if (event.eventType === "UPDATE") {
        if (knownConvIdsRef.current.has(conv.id)) {
          // If this UPDATE is for the conv the user is currently viewing,
          // suppress the incoming unread_count — the user is reading it
          // RIGHT NOW, so any positive value would just flicker the badge
          // back on for the ~100ms it takes for the reset effect's server
          // UPDATE to round-trip. Non-active convs take the value as-is.
          const isActive = activeConversation?.id === conv.id;
          setConversations((prev) =>
            prev.map((c) =>
              c.id === conv.id
                ? {
                    ...c,
                    ...conv,
                    assigned_agent_id: conv.assigned_agent_id ?? undefined,
                    unread_count: isActive ? 0 : conv.unread_count,
                  }
                : c,
            ),
          );
        } else {
          // UPDATE arrived before the INSERT (or after a missed INSERT)
          // — fetch the row so it surfaces with its contact joined. The
          // patch contained in `conv` will already be reflected in what
          // the hydrate fetch returns.
          void hydrateConversation(conv.id);
        }

        // Update active conversation if it changed
        if (activeConversation && conv.id === activeConversation.id) {
          setActiveConversation((prev) =>
            prev
              ? {
                  ...prev,
                  ...conv,
                  assigned_agent_id: conv.assigned_agent_id ?? undefined,
                }
              : prev,
          );
        }
      }
    },
    [activeConversation, hydrateConversation, scope],
  );

  // Subscribe to realtime. The `isConnected` flag below feeds the
  // reconnect resync: realtime is best-effort and events sent while the
  // WS was disconnected (laptop sleep, network blip, background-tab
  // throttle) are simply lost. We need a way to catch up.
  const { isConnected } = useRealtime({
    channelName: "inbox-realtime",
    onMessageEvent: handleMessageEvent,
    onConversationEvent: handleConversationEvent,
    enabled: true,
  });

  /**
   * Bump `resyncToken` whenever the realtime channel transitions from
   * disconnected → connected *after* the initial connect. The initial
   * connect is covered by the children's on-mount fetches; only later
   * reconnects need a manual refetch to fill the gap.
   *
   * Tracked via a `was-connected` ref rather than a count so that React
   * strict-mode's dev-only effect double-fire doesn't read as a
   * reconnect.
   */
  const wasConnectedRef = useRef(false);
  const initialConnectDoneRef = useRef(false);
  useEffect(() => {
    if (isConnected && !wasConnectedRef.current) {
      // false → true transition
      if (initialConnectDoneRef.current) {
        setResyncToken((n) => n + 1);
      } else {
        initialConnectDoneRef.current = true;
      }
    }
    wasConnectedRef.current = isConnected;
  }, [isConnected]);

  /**
   * Refetch when the tab regains focus. Background tabs may have their
   * WS throttled by the browser even without a full disconnect, so a
   * visibilitychange → visible is a reliable signal that we may have
   * missed events. Cheap to fire; the children dedupe on their own.
   */
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        setResyncToken((n) => n + 1);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  /**
   * Manual refresh trigger for the thread-header refresh button.
   * Bumps the same resyncToken the reconnect / visibility paths use,
   * so it goes through the existing dedupe & refetch plumbing — no
   * separate code path to keep in sync.
   */
  const handleManualRefresh = useCallback(() => {
    setResyncToken((n) => n + 1);
  }, []);

  const handleConversationsLoaded = useCallback(
    (loaded: Conversation[]) => {
      setConversations(loaded);
      // Resolve a pending deep-link here rather than in an effect — this
      // is an event handler, so the setState calls below are allowed by
      // react-hooks/set-state-in-effect. Runs once per ?c=<id> URL value
      // via the ref, so realtime refreshes of the list can't snap the
      // user back to the deep-linked thread after they've navigated.
      if (
        deepLinkConvId &&
        autoSelectedForDeepLinkRef.current !== deepLinkConvId &&
        loaded.length > 0
      ) {
        autoSelectedForDeepLinkRef.current = deepLinkConvId;
        // If the deep-linked conversation is already the active one
        // (e.g. because the user clicked it in the list and we
        // navigate()'d the URL, which made the ConversationList
        // refetch and land us back here), do NOT re-apply it. Doing so
        // would setMessages([]) on a thread whose messages have
        // already been loaded by MessageThread — and because
        // conversationId didn't change, MessageThread wouldn't
        // refetch. The thread would read "No messages yet" until a
        // full page reload rehydrated state from scratch.
        if (activeConversation?.id === deepLinkConvId) return;
        const match = loaded.find((c) => c.id === deepLinkConvId);
        if (match) {
          setActiveConversation(match);
          setActiveContact(match.contact ?? null);
          setMessages([]);
          // Mirror the optimistic unread reset that handleSelectConversation
          // does — the user just deep-linked into this conv, treat that the
          // same as a click. Leaves activeConversation.unread_count alone so
          // the MessageThread reset effect still fires the server UPDATE.
          if (match.unread_count > 0) {
            setConversations((prev) =>
              prev.map((c) =>
                c.id === match.id ? { ...c, unread_count: 0 } : c,
              ),
            );
          }
        }
      }
    },
    [deepLinkConvId, activeConversation?.id],
  );

  const handleSelectConversation = useCallback(
    (conv: Conversation) => {
      // Re-clicking the already-active conversation would clear the
      // messages array, but the fetch effect in MessageThread only re-runs
      // when conversationId changes — so messages would stay empty until
      // the user navigated away and back. Bail out early instead.
      if (activeConversation?.id === conv.id) return;
      setActiveConversation(conv);
      setActiveContact(conv.contact ?? null);
      setMessages([]);
      // Optimistically clear the unread badge for this conv. The
      // server-side reset is fired by the unread-reset effect inside
      // MessageThread (which reads activeConversation.unread_count, not
      // the list copy — so we deliberately leave that intact below to
      // keep the effect firing), and the realtime UPDATE that comes
      // back will sync to 0 again as a no-op. Zeroing the list copy
      // here means the user sees the badge disappear the instant they
      // click instead of waiting for the round-trip — and it persists
      // even if the realtime UPDATE is dropped.
      setConversations((prev) =>
        prev.map((c) =>
          c.id === conv.id && c.unread_count > 0
            ? { ...c, unread_count: 0 }
            : c,
        ),
      );
      // Record the selection on the deep-link ref BEFORE we change the
      // URL. The navigate below flips `deepLinkConvId`, which can
      // in turn cause ConversationList to refetch and eventually call
      // handleConversationsLoaded again. Without this line, the ref
      // still points at the previous value, the auto-select block
      // sees `ref !== deepLinkConvId`, fires a second time, and
      // clobbers the messages MessageThread just fetched.
      autoSelectedForDeepLinkRef.current = conv.id;
      // Reflect the selection in the URL so a refresh lands the user
      // back in the same thread, and so copy-paste links work. Use
      // replace: true to avoid polluting browser history with every click.
      void navigate({
        to: "/inbox",
        search: { c: conv.id },
        replace: true,
        resetScroll: false,
      });
    },
    [activeConversation?.id, navigate],
  );

  const handleConversationStarted = useCallback(
    async (convId: string) => {
      try {
        const data = await apiFetch<{ conversation?: Conversation }>(
          `/api/conversations/${convId}`,
        );
        const fetched = data.conversation;
        if (!fetched) {
          await hydrateConversation(convId);
          return;
        }

        setConversations((prev) => {
          const exists = prev.some((c) => c.id === fetched.id);
          return exists
            ? prev.map((c) => (c.id === fetched.id ? fetched : c))
            : [fetched, ...prev];
        });
        handleSelectConversation(fetched);
      } catch {
        await hydrateConversation(convId);
      }
    },
    [hydrateConversation, handleSelectConversation],
  );

  // Mobile "back" — deselect the conversation so the list pane comes
  // back. Also clears the ?c= param so a refresh lands on the list
  // instead of re-opening the thread the user just backed out of.
  const handleCloseConversation = useCallback(() => {
    setActiveConversation(null);
    setActiveContact(null);
    setMessages([]);
    // Clearing the ref lets the deep-link auto-selector fire again if
    // the user later visits /inbox?c=<same-id> — desirable UX.
    autoSelectedForDeepLinkRef.current = null;
    void navigate({
      to: "/inbox",
      search: {},
      replace: true,
      resetScroll: false,
    });
  }, [navigate]);

  const handleMessagesLoaded = useCallback(
    (loaded: Message[], conversationId: string) => {
      setMessages((prev) => mergeFetchedPage(prev, loaded, conversationId));
    },
    [],
  );

  const handleOlderMessagesLoaded = useCallback((older: Message[]) => {
    setMessages((prev) => prependOlderMessages(prev, older));
  }, []);

  const handleNewMessage = useCallback((msg: Message) => {
    setMessages((prev) => {
      if (prev.some((m) => m.id === msg.id)) return prev;
      return [...prev, msg];
    });
  }, []);

  const handleUpdateMessage = useCallback(
    (id: string, updates: Partial<Message>) => {
      setMessages((prev) => applyMessageUpdate(prev, id, updates));
    },
    [],
  );

  const handleStatusChange = useCallback(
    (conversationId: string, status: ConversationStatus) => {
      setConversations((prev) =>
        prev.map((c) => (c.id === conversationId ? { ...c, status } : c)),
      );
      if (activeConversation?.id === conversationId) {
        setActiveConversation((prev) => (prev ? { ...prev, status } : prev));
      }
    },
    [activeConversation],
  );

  const handleAssignChange = useCallback(
    (conversationId: string, assignedAgentId: string | null) => {
      setConversations((prev) =>
        prev.map((c) =>
          c.id === conversationId
            ? { ...c, assigned_agent_id: assignedAgentId ?? undefined }
            : c,
        ),
      );
      if (activeConversation?.id === conversationId) {
        setActiveConversation((prev) =>
          prev
            ? { ...prev, assigned_agent_id: assignedAgentId ?? undefined }
            : prev,
        );
      }
    },
    [activeConversation],
  );

  // On mobile (<lg) we show a SINGLE pane — either the list or the
  // thread — rather than cramming both side-by-side. Selecting a
  // conversation slides the thread in; the thread's back button pops
  // it back to the list. On lg+ both panes render side-by-side as
  // before, unchanged.
  const visibleActiveConversation =
    activeConversation &&
    (scope === "all" || activeConversation.whatsapp_config_id === scope)
      ? activeConversation
      : null;
  const visibleActiveContact = visibleActiveConversation ? activeContact : null;
  const visibleMessages = visibleActiveConversation ? messages : [];
  const hasActiveConv = !!visibleActiveConversation;

  return (
    <ScopeGate>
      <div className="-m-4 flex h-[calc(100vh-3.5rem)] flex-col overflow-hidden sm:-m-6">
        {/* WhatsApp connection banner — in the flex column, not absolute,
            so it pushes the panels down instead of overlapping them. */}
        {effectiveWhatsappConnected === false && (
          <div className="flex shrink-0 items-center justify-center gap-2 border-b border-amber-500/20 bg-amber-500/10 px-4 py-2">
            <WifiOff className="h-4 w-4 text-amber-400" />
            <p className="text-xs text-amber-400">
              {t("whatsappNotConnected")}
            </p>
          </div>
        )}

        <div className="flex flex-1 overflow-hidden">
          {/* Left panel: Conversation list.
              Hidden on mobile when a conversation is selected so the
              thread can occupy the full width. Always visible on lg+. */}
          <div
            className={cn(
              "flex h-full min-w-0 flex-1 lg:flex-none",
              hasActiveConv ? "hidden lg:flex" : "flex",
            )}
          >
            <ConversationList
              activeConversationId={visibleActiveConversation?.id ?? null}
              onSelect={handleSelectConversation}
              conversations={conversations}
              onConversationsLoaded={handleConversationsLoaded}
              resyncToken={resyncToken}
              initialFilter={parseInboxFilter(search.filter)}
              whatsappAccounts={whatsappAccounts}
              onConversationStarted={handleConversationStarted}
            />
          </div>

          {/* Center panel: Message thread.
              Hidden on mobile when no conversation is selected so the
              list can occupy the full width. Always visible on lg+
              (shows its own empty-state if no thread is picked yet).

              `min-w-0` is load-bearing: without it, a single wide piece
              of content inside the thread (long quote preview, very
              long URL in a message body) forces the flex child past
              its share and pushes the contact-sidebar panel off-screen
              on the right. Issue #165. */}
          <div
            className={cn(
              "flex h-full min-w-0 flex-1 lg:flex",
              hasActiveConv ? "flex" : "hidden lg:flex",
            )}
          >
            <MessageThread
              conversation={visibleActiveConversation}
              contact={visibleActiveContact}
              messages={visibleMessages}
              onMessagesLoaded={handleMessagesLoaded}
              onOlderMessagesLoaded={handleOlderMessagesLoaded}
              onNewMessage={handleNewMessage}
              onUpdateMessage={handleUpdateMessage}
              onStatusChange={handleStatusChange}
              onAssignChange={handleAssignChange}
              onBack={handleCloseConversation}
              resyncToken={resyncToken}
              onRefresh={handleManualRefresh}
              contactPanelOpen={contactPanelOpen}
              onToggleContactPanel={handleToggleContactPanel}
              whatsappAccounts={whatsappAccounts}
            />
          </div>

          {/* Right panel: Contact sidebar — desktop only, and only when the
              agent hasn't collapsed it via the thread-header toggle (#258).
              Below `lg` it isn't rendered at all (`panelFits`), so the
              toggle — which is itself desktop-only — never affects it. */}
          {contactPanelOpen && panelFits && (
            <div className="hidden lg:block">
              <ContactSidebar contact={visibleActiveContact} />
            </div>
          )}
        </div>
      </div>
    </ScopeGate>
  );
}
