import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RealtimeBroadcastEvent } from "./types";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class MockDurableObject<TEnv = unknown> {
    protected ctx: unknown;
    protected env: TEnv;
    constructor(ctx: unknown, env: TEnv) {
      this.ctx = ctx;
      this.env = env;
    }
  },
}));

interface MockWebSocket {
  sent: string[];
  closedWith: Array<{ code?: number; reason?: string }>;
  attachment: unknown;
  throwOnSend: boolean;
  send: (data: string) => void;
  close: (code?: number, reason?: string) => void;
  serializeAttachment: (data: unknown) => void;
  deserializeAttachment: () => unknown;
}

function makeSocket(throwOnSend = false): MockWebSocket {
  const ws: MockWebSocket = {
    sent: [],
    closedWith: [],
    attachment: null,
    throwOnSend,
    send(data: string) {
      if (ws.throwOnSend) throw new Error("socket closed");
      ws.sent.push(data);
    },
    close(code?: number, reason?: string) {
      ws.closedWith.push({ code, reason });
    },
    serializeAttachment(data: unknown) {
      ws.attachment = data;
    },
    deserializeAttachment() {
      return ws.attachment;
    },
  };
  return ws;
}

function makeFakeState() {
  const sockets: Array<{ ws: MockWebSocket; tags: string[] }> = [];
  let autoResponsePair: unknown = null;

  const state = {
    sockets,
    get autoResponsePair() {
      return autoResponsePair;
    },
    setWebSocketAutoResponse: vi.fn((pair: unknown) => {
      autoResponsePair = pair;
    }),
    acceptWebSocket: vi.fn((ws: MockWebSocket, tags: string[] = []) => {
      sockets.push({ ws, tags });
    }),
    getWebSockets: vi.fn((tag?: string) =>
      tag
        ? sockets.filter((entry) => entry.tags.includes(tag)).map((e) => e.ws)
        : sockets.map((entry) => entry.ws),
    ),
  };

  return state;
}

const NativeResponse = globalThis.Response;

const { AccountRealtimeHub } = await import("./hub");

beforeEach(() => {
  vi.stubGlobal(
    "WebSocketRequestResponsePair",
    class MockPair {
      request: string;
      response: string;
      constructor(request: string, response: string) {
        this.request = request;
        this.response = response;
      }
    },
  );
  vi.stubGlobal(
    "WebSocketPair",
    class MockWebSocketPair {
      0 = makeSocket();
      1 = makeSocket();
    },
  );
  vi.stubGlobal(
    "Response",
    class MockResponse extends NativeResponse {
      override readonly webSocket: globalThis.WebSocket | null = null;
      constructor(
        body?: BodyInit | null,
        init?: ResponseInit & { webSocket?: globalThis.WebSocket | null },
      ) {
        if (init?.status === 101) {
          super(null, { status: 200, headers: init.headers });
          Object.defineProperty(this, "status", { value: 101 });
          this.webSocket = init.webSocket ?? null;
          return;
        }
        super(body, init);
      }
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("AccountRealtimeHub", () => {
  it("configures ping/pong WebSocket auto-response on construction", () => {
    const state = makeFakeState();
    new AccountRealtimeHub(state as never, {} as never);
    expect(state.setWebSocketAutoResponse).toHaveBeenCalledOnce();
    expect(state.autoResponsePair).toEqual({
      request: "ping",
      response: "pong",
    });
  });

  it("returns 426 when the request is not a WebSocket upgrade", async () => {
    const hub = new AccountRealtimeHub(makeFakeState() as never, {} as never);
    const res = await hub.fetch(new Request("https://hub.internal/ws"));
    expect(res.status).toBe(426);
  });

  it("returns 401 when user or account identity headers are missing", async () => {
    const hub = new AccountRealtimeHub(makeFakeState() as never, {} as never);
    const missingUser = await hub.fetch(
      new Request("https://hub.internal/ws", {
        headers: { upgrade: "websocket", "x-wacrm-account-id": "acct-1" },
      }),
    );
    expect(missingUser.status).toBe(401);

    const missingAccount = await hub.fetch(
      new Request("https://hub.internal/ws", {
        headers: { upgrade: "websocket", "x-wacrm-user-id": "user-1" },
      }),
    );
    expect(missingAccount.status).toBe(401);
  });

  it("accepts valid upgrades with 101, user:<id> tag, and serialized attachment", async () => {
    const state = makeFakeState();
    const hub = new AccountRealtimeHub(state as never, {} as never);

    const res = await hub.fetch(
      new Request("https://hub.internal/ws", {
        headers: {
          Upgrade: "WebSocket",
          "x-wacrm-user-id": "user-42",
          "x-wacrm-account-id": "acct-9",
        },
      }),
    );

    expect(res.status).toBe(101);
    expect((res as unknown as { webSocket: unknown }).webSocket).toBeDefined();
    expect(state.sockets).toHaveLength(1);
    expect(state.sockets[0].tags).toEqual(["user:user-42"]);
    expect(state.sockets[0].ws.attachment).toMatchObject({
      userId: "user-42",
      accountId: "acct-9",
    });
  });

  it("fans out broadcast events to all sockets when targetUserId is omitted", async () => {
    const state = makeFakeState();
    const hub = new AccountRealtimeHub(state as never, {} as never);

    await hub.fetch(
      new Request("https://hub.internal/ws", {
        headers: {
          upgrade: "websocket",
          "x-wacrm-user-id": "user-1",
          "x-wacrm-account-id": "acct-1",
        },
      }),
    );
    await hub.fetch(
      new Request("https://hub.internal/ws", {
        headers: {
          upgrade: "websocket",
          "x-wacrm-user-id": "user-2",
          "x-wacrm-account-id": "acct-1",
        },
      }),
    );

    const event: RealtimeBroadcastEvent = {
      table: "messages",
      eventType: "INSERT",
      new: { id: "msg-1" },
      old: {},
    };

    const delivered = await hub.publish(event);
    expect(delivered).toBe(2);
    expect(state.sockets[0].ws.sent).toEqual([JSON.stringify(event)]);
    expect(state.sockets[1].ws.sent).toEqual([JSON.stringify(event)]);
  });

  it("routes targeted events only to sockets tagged with targetUserId", async () => {
    const state = makeFakeState();
    const hub = new AccountRealtimeHub(state as never, {} as never);

    for (const userId of ["user-1", "user-2"]) {
      await hub.fetch(
        new Request("https://hub.internal/ws", {
          headers: {
            upgrade: "websocket",
            "x-wacrm-user-id": userId,
            "x-wacrm-account-id": "acct-1",
          },
        }),
      );
    }

    const notification: RealtimeBroadcastEvent = {
      table: "notifications",
      eventType: "INSERT",
      targetUserId: "user-2",
      new: { id: "notif-1" },
      old: {},
    };

    const delivered = await hub.publish(notification);
    expect(delivered).toBe(1);
    expect(state.sockets[0].ws.sent).toEqual([]);
    expect(state.sockets[1].ws.sent).toEqual([JSON.stringify(notification)]);
  });

  it("closes failing sockets without dropping delivery to healthy ones", async () => {
    const state = makeFakeState();
    const broken = makeSocket(true);
    const healthy = makeSocket(false);
    state.sockets.push(
      { ws: broken, tags: ["user:user-1"] },
      { ws: healthy, tags: ["user:user-2"] },
    );

    const hub = new AccountRealtimeHub(state as never, {} as never);
    const delivered = await hub.publish({
      table: "conversations",
      eventType: "UPDATE",
      new: { id: "conv-1" },
      old: {},
    });

    expect(delivered).toBe(1);
    expect(broken.closedWith).toEqual([{ code: 1011, reason: "Send failed" }]);
    expect(healthy.sent).toHaveLength(1);
  });

  it("filters number-scoped events to admins and permitted sockets", async () => {
    const state = makeFakeState();
    const hub = new AccountRealtimeHub(state as never, {} as never);

    await hub.fetch(
      new Request("https://hub.internal/ws", {
        headers: {
          upgrade: "websocket",
          "x-wacrm-user-id": "admin-1",
          "x-wacrm-account-id": "acct-1",
          "x-wacrm-admin": "1",
          "x-wacrm-numbers": "cfg-1,cfg-2",
        },
      }),
    );
    await hub.fetch(
      new Request("https://hub.internal/ws", {
        headers: {
          upgrade: "websocket",
          "x-wacrm-user-id": "agent-1",
          "x-wacrm-account-id": "acct-1",
          "x-wacrm-admin": "0",
          "x-wacrm-numbers": "cfg-1",
        },
      }),
    );
    await hub.fetch(
      new Request("https://hub.internal/ws", {
        headers: {
          upgrade: "websocket",
          "x-wacrm-user-id": "agent-2",
          "x-wacrm-account-id": "acct-1",
          "x-wacrm-admin": "0",
          "x-wacrm-numbers": "cfg-2",
        },
      }),
    );

    const cfg1Event: RealtimeBroadcastEvent = {
      table: "messages",
      eventType: "INSERT",
      whatsappConfigId: "cfg-1",
      new: { id: "msg-1" },
      old: {},
    };
    expect(await hub.publish(cfg1Event)).toBe(2);
    expect(state.sockets[0].ws.sent).toHaveLength(1);
    expect(state.sockets[1].ws.sent).toHaveLength(1);
    expect(state.sockets[2].ws.sent).toHaveLength(0);

    const nullConfigEvent: RealtimeBroadcastEvent = {
      table: "conversations",
      eventType: "UPDATE",
      whatsappConfigId: null,
      new: { id: "conv-unknown" },
      old: {},
    };
    expect(await hub.publish(nullConfigEvent)).toBe(1);
    expect(state.sockets[0].ws.sent).toHaveLength(2);
    expect(state.sockets[1].ws.sent).toHaveLength(1);
    expect(state.sockets[2].ws.sent).toHaveLength(0);

    const unscopedEvent: RealtimeBroadcastEvent = {
      table: "member_presence",
      eventType: "UPDATE",
      new: { user_id: "agent-1" },
      old: {},
    };
    expect(await hub.publish(unscopedEvent)).toBe(3);
  });
});
