import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  contacts,
  conversations,
  messageTemplates,
  messages,
  whatsappConfig,
} from "@/db/schema";

const state = vi.hoisted(() => ({
  templateRows: [] as Record<string, unknown>[],
  insertedMessage: null as Record<string, unknown> | null,
  conversationConfigId: null as string | null,
  configs: [
    {
      id: "cfg-1",
      userId: "u-1",
      accountId: "acct-1",
      phoneNumberId: "pn-1",
      wabaId: "waba-1",
      accessToken: "token",
      status: "connected",
      isDefault: true,
      mirrorInboundMedia: true,
      languagePickerEnabled: false,
      createdAt: new Date("2026-01-01T00:00:00Z"),
      updatedAt: new Date("2026-01-01T00:00:00Z"),
    },
  ] as Record<string, unknown>[],
}));

vi.mock("@/lib/whatsapp/encryption", () => ({
  decrypt: (v: string) => v,
}));
vi.mock("@/lib/realtime/publish", () => ({
  publishRealtimeEvent: vi.fn(),
}));
vi.mock("@/db", () => ({
  getDb: () => ({
    select: () => ({
      from: (table: unknown) => {
        const whereResult = {
          limit: async () => {
            if (table === contacts) {
              return [{ id: "ct-1", phone: "15551234567", waUserId: null }];
            }
            if (table === conversations) {
              return [
                {
                  id: "cv-1",
                  whatsappConfigId: state.conversationConfigId,
                },
              ];
            }
            return [];
          },
          then: (resolve: (rows: unknown[]) => unknown) => {
            if (table === whatsappConfig) return Promise.resolve(state.configs).then(resolve);
            if (table === messageTemplates) return Promise.resolve(state.templateRows).then(resolve);
            return Promise.resolve([]).then(resolve);
          },
        };
        return {
          where: () => whereResult,
        };
      },
    }),
    insert: (table: unknown) => ({
      values: (row: Record<string, unknown>) => {
        if (table === messages) state.insertedMessage = row;
        return {
          returning: async () => [
            {
              id: "msg-1",
              createdAt: new Date("2026-01-01T00:00:00Z"),
              ...row,
            },
          ],
        };
      },
    }),
    update: () => ({
      set: () => ({
        where: () =>
          Object.assign(Promise.resolve([]), {
            returning: async () => [
              {
                id: "cv-1",
                userId: "u-1",
                accountId: "acct-1",
                contactId: "ct-1",
                status: "open",
                createdAt: new Date("2026-01-01T00:00:00Z"),
                updatedAt: new Date("2026-01-01T00:00:00Z"),
              },
            ],
          }),
      }),
    }),
  }),
}));

import { engineSendTemplate } from "./meta-send";

type FetchResult = { ok: boolean; json: () => Promise<unknown> };

const fetchMock = vi.fn<
  (url: string, init?: RequestInit) => Promise<FetchResult>
>(async () => ({
  ok: true,
  json: async () => ({ messages: [{ id: "wamid.auto" }] }),
}));

function sentTemplate(): Record<string, unknown> {
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const init = fetchMock.mock.calls[0][1];
  return JSON.parse(String(init?.body)).template;
}

const BASE_ROW = {
  id: "tpl-1",
  userId: "u-1",
  accountId: "acct-1",
  wabaId: "waba-1",
  name: "order_update",
  category: "Utility",
  language: "en_US",
  bodyText: "Your order {{1}} ships on {{2}}",
  createdAt: new Date("2026-01-01T00:00:00Z"),
};

const SEND_ARGS = {
  accountId: "acct-1",
  userId: "u-1",
  conversationId: "cv-1",
  contactId: "ct-1",
  templateName: "order_update",
  language: "en_US",
  params: ["A123", "Friday"],
};

const BODY_COMPONENT = {
  type: "body",
  parameters: [
    { type: "text", text: "A123" },
    { type: "text", text: "Friday" },
  ],
};

beforeEach(() => {
  state.templateRows = [];
  state.insertedMessage = null;
  state.conversationConfigId = null;
  state.configs = [
    {
      id: "cfg-1",
      userId: "u-1",
      accountId: "acct-1",
      phoneNumberId: "pn-1",
      wabaId: "waba-1",
      accessToken: "token",
      status: "connected",
      isDefault: true,
      mirrorInboundMedia: true,
      languagePickerEnabled: false,
      createdAt: new Date("2026-01-01T00:00:00Z"),
      updatedAt: new Date("2026-01-01T00:00:00Z"),
    },
  ];
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("engineSendTemplate — header component", () => {
  it.each(["image", "video", "document"] as const)(
    "sends the stored %s header as a header parameter",
    async (headerType) => {
      state.templateRows = [
        {
          ...BASE_ROW,
          headerType,
          headerMediaUrl: `https://cdn.example.com/header.${headerType}`,
        },
      ];

      await engineSendTemplate(SEND_ARGS);

      expect(sentTemplate()).toEqual({
        name: "order_update",
        language: { code: "en_US" },
        components: [
          {
            type: "header",
            parameters: [
              {
                type: headerType,
                [headerType]: {
                  link: `https://cdn.example.com/header.${headerType}`,
                },
              },
            ],
          },
          BODY_COMPONENT,
        ],
      });
      expect(state.insertedMessage?.mediaUrl).toBe(
        `https://cdn.example.com/header.${headerType}`,
      );
    },
  );

  it("fails before calling Meta when a text header variable has no value", async () => {
    state.templateRows = [
      { ...BASE_ROW, headerType: "text", headerContent: "Hi {{1}}" },
    ];

    await expect(engineSendTemplate(SEND_ARGS)).rejects.toThrow(
      /Header text variable \{\{1\}\} requires a value/,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends no header component for a static text header", async () => {
    state.templateRows = [
      { ...BASE_ROW, headerType: "text", headerContent: "Order update" },
    ];

    await engineSendTemplate(SEND_ARGS);

    expect(sentTemplate().components).toEqual([BODY_COMPONENT]);
  });
});

describe("engineSendTemplate — templates without a header keep their payload", () => {
  it("sends only the body component for a header-less template", async () => {
    state.templateRows = [BASE_ROW];

    await engineSendTemplate(SEND_ARGS);

    expect(sentTemplate()).toEqual({
      name: "order_update",
      language: { code: "en_US" },
      components: [BODY_COMPONENT],
    });
  });

  it("sends no components for a fully static template", async () => {
    state.templateRows = [{ ...BASE_ROW, bodyText: "Thanks for your order" }];

    await engineSendTemplate({ ...SEND_ARGS, params: [] });

    expect(sentTemplate()).toEqual({
      name: "order_update",
      language: { code: "en_US" },
    });
  });

  it("falls back to the body-only payload when the account has no local row", async () => {
    await engineSendTemplate(SEND_ARGS);

    expect(sentTemplate()).toEqual({
      name: "order_update",
      language: { code: "en_US" },
      components: [BODY_COMPONENT],
    });
  });

  it("sends via the conversation whatsapp_config_id when multiple numbers exist", async () => {
    state.conversationConfigId = "cfg-2";
    state.configs = [
      {
        id: "cfg-1",
        userId: "u-1",
        accountId: "acct-1",
        phoneNumberId: "pn-1",
        wabaId: "waba-1",
        accessToken: "tok-1",
        status: "connected",
        isDefault: true,
        mirrorInboundMedia: true,
        languagePickerEnabled: false,
        createdAt: new Date("2026-01-01T00:00:00Z"),
        updatedAt: new Date("2026-01-01T00:00:00Z"),
      },
      {
        id: "cfg-2",
        userId: "u-1",
        accountId: "acct-1",
        phoneNumberId: "pn-2",
        wabaId: "waba-2",
        accessToken: "tok-2",
        status: "connected",
        isDefault: false,
        mirrorInboundMedia: true,
        languagePickerEnabled: false,
        createdAt: new Date("2026-01-02T00:00:00Z"),
        updatedAt: new Date("2026-01-02T00:00:00Z"),
      },
    ];

    await engineSendTemplate(SEND_ARGS);

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("/pn-2/messages"),
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: "Bearer tok-2" }),
      }),
    );
  });
});
