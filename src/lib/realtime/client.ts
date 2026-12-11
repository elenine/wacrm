"use client";

import type { RealtimeBroadcastEvent, RealtimeTable } from "./types";

type Listener = (event: RealtimeBroadcastEvent) => void;
type ConnectionListener = (connected: boolean) => void;

const PING_INTERVAL_MS = 30_000;
const BASE_RECONNECT_MS = 1_000;
const MAX_RECONNECT_MS = 30_000;

/**
 * Browser-side multiplexed WebSocket client connecting once per tab to
 * `/api/realtime/ws` (backed by the account's `AccountRealtimeHub` DO).
 */
export class RealtimeWebSocketClient {
  private ws: WebSocket | null = null;
  private listeners = new Map<RealtimeTable, Set<Listener>>();
  private connectionListeners = new Set<ConnectionListener>();
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempts = 0;
  private active = false;
  private connected = false;

  get isConnected(): boolean {
    return this.connected;
  }

  start(): void {
    if (this.active || typeof window === "undefined") return;
    this.active = true;
    this.connect();
  }

  stop(): void {
    this.active = false;
    this.clearTimers();
    if (this.ws) {
      try {
        this.ws.close(1000, "Client unmounted");
      } catch {
        // Ignore close errors.
      }
      this.ws = null;
    }
    this.setConnected(false);
  }

  subscribe(table: RealtimeTable, listener: Listener): () => void {
    let set = this.listeners.get(table);
    if (!set) {
      set = new Set();
      this.listeners.set(table, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
    };
  }

  onConnectionChange(listener: ConnectionListener): () => void {
    this.connectionListeners.add(listener);
    listener(this.connected);
    return () => {
      this.connectionListeners.delete(listener);
    };
  }

  private setConnected(value: boolean): void {
    if (this.connected === value) return;
    this.connected = value;
    for (const listener of this.connectionListeners) {
      listener(value);
    }
  }

  private clearTimers(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private connect(): void {
    if (!this.active || typeof window === "undefined") return;
    this.clearTimers();

    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const url = `${protocol}//${window.location.host}/api/realtime/ws`;

    const ws = new WebSocket(url);
    this.ws = ws;

    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.reconnectAttempts = 0;
      this.setConnected(true);
      this.pingTimer = setInterval(() => {
        if (this.ws?.readyState === WebSocket.OPEN) {
          this.ws.send("ping");
        }
      }, PING_INTERVAL_MS);
    };

    ws.onmessage = (msg) => {
      if (typeof msg.data !== "string" || msg.data === "pong") return;
      try {
        const event = JSON.parse(msg.data) as RealtimeBroadcastEvent;
        const set = this.listeners.get(event.table);
        if (!set || set.size === 0) return;
        for (const listener of set) {
          listener(event);
        }
      } catch {
        // Ignore malformed frames.
      }
    };

    ws.onclose = () => {
      if (this.ws === ws) {
        this.ws = null;
      }
      this.clearTimers();
      this.setConnected(false);
      if (this.active) {
        this.scheduleReconnect();
      }
    };

    ws.onerror = () => {
      // onclose fires right after onerror.
    };
  }

  private scheduleReconnect(): void {
    const delay = Math.min(
      MAX_RECONNECT_MS,
      BASE_RECONNECT_MS * 2 ** Math.min(this.reconnectAttempts, 5),
    );
    this.reconnectAttempts += 1;
    this.reconnectTimer = setTimeout(() => {
      this.connect();
    }, delay);
  }
}
