import { DurableObject } from "cloudflare:workers";
import type { RealtimeBroadcastEvent } from "./types";

interface SocketAttachment {
  userId: string;
  accountId: string;
  isAdmin: boolean;
  numbers: string[];
  connectedAt: number;
}

/**
 * Per-account WebSocket coordinator built on the Durable Objects WebSocket
 * Hibernation API. One instance per `accountId` (`REALTIME_HUB.getByName(accountId)`).
 *
 * Hibernates at zero compute cost when idle; auto-responds `"ping"` -> `"pong"`
 * without waking the isolate.
 */
export class AccountRealtimeHub extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair("ping", "pong"),
    );
  }

  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected WebSocket upgrade", { status: 426 });
    }

    const userId = request.headers.get("x-wacrm-user-id");
    const accountId = request.headers.get("x-wacrm-account-id");
    if (!userId || !accountId) {
      return new Response("Unauthorized", { status: 401 });
    }

    const isAdmin = request.headers.get("x-wacrm-admin") === "1";
    const rawNumbers = request.headers.get("x-wacrm-numbers") ?? "";
    const numbers = rawNumbers
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    // Tag socket by userId so private user events (e.g. notifications) can
    // target only that user without waking or leaking to other account members.
    this.ctx.acceptWebSocket(server, [`user:${userId}`]);
    const attachment: SocketAttachment = {
      userId,
      accountId,
      isAdmin,
      numbers,
      connectedAt: Date.now(),
    };
    server.serializeAttachment(attachment);

    return new Response(null, {
      status: 101,
      webSocket: client,
    });
  }

  /**
   * RPC entrypoint called by Worker server routes & background webhook tasks
   * to broadcast a DB change event to connected tabs in this account.
   */
  async publish(event: RealtimeBroadcastEvent): Promise<number> {
    const sockets = event.targetUserId
      ? this.ctx.getWebSockets(`user:${event.targetUserId}`)
      : this.ctx.getWebSockets();

    if (sockets.length === 0) return 0;

    const payload = JSON.stringify(event);
    let delivered = 0;

    for (const ws of sockets) {
      if (event.whatsappConfigId !== undefined) {
        const att = ws.deserializeAttachment() as Partial<SocketAttachment> | null;
        const canSee =
          att?.isAdmin === true ||
          (event.whatsappConfigId !== null &&
            Array.isArray(att?.numbers) &&
            att.numbers.includes(event.whatsappConfigId));
        if (!canSee) continue;
      }
      try {
        ws.send(payload);
        delivered += 1;
      } catch {
        try {
          ws.close(1011, "Send failed");
        } catch {
          // Socket already closed.
        }
      }
    }

    return delivered;
  }

  override async webSocketMessage(
    ws: WebSocket,
    message: string | ArrayBuffer,
  ): Promise<void> {
    if (typeof message === "string" && message === "ping") {
      ws.send("pong");
    }
  }

  override async webSocketClose(
    ws: WebSocket,
    code: number,
    reason: string,
  ): Promise<void> {
    // Reply to complete the closing handshake; avoid invalid close codes.
    if (code >= 1000 && code < 5000 && ![1004, 1005, 1006, 1015].includes(code)) {
      ws.close(code, reason);
    } else {
      ws.close();
    }
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    try {
      ws.close(1011, "WebSocket error");
    } catch {
      // Ignore already-closed sockets.
    }
  }
}
