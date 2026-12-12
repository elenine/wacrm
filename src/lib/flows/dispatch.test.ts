import { beforeEach, describe, expect, it, vi } from "vitest";

// ============================================================
// Entry-trigger dispatch (issue #490).
//
// Drives the real `dispatchInboundToFlows` against a fake Supabase so
// the assertion is "a run was actually started", not "a helper returned
// true". The bug was that a button tap never reached the keyword
// matcher at all, so a helper-level test would have missed it.
// ============================================================

import { flowNodes, flowRunEvents, flowRuns, flows } from "@/db/schema";

const h = vi.hoisted(() => ({
  state: {
    /** Rows loadActiveRunForContact sees. Empty = no run in progress. */
    activeRuns: [] as Record<string, unknown>[],
    flows: [] as Record<string, unknown>[],
    nodes: [] as Record<string, unknown>[],
    inserted: [] as { table: string; row: Record<string, unknown> }[],
    /** Set by the flow_runs INSERT; what its .returning() returns. */
    insertedRun: null as Record<string, unknown> | null,
    rpcCalls: [] as string[],
  },
}));

function toDate(v: unknown): Date {
  return v instanceof Date ? v : new Date(String(v ?? "2026-01-01T00:00:00Z"));
}

function toDbFlow(r: Record<string, unknown>) {
  return {
    id: r.id,
    userId: r.user_id ?? "u-1",
    accountId: r.account_id ?? "acct-1",
    name: r.name ?? "Flow",
    description: r.description ?? null,
    status: r.status ?? "active",
    triggerType: r.trigger_type ?? "keyword",
    triggerConfig: r.trigger_config ?? {},
    entryNodeId: r.entry_node_id ?? null,
    appliesToAllNumbers: r.applies_to_all_numbers ?? true,
    whatsappConfigIds: (r.whatsapp_config_ids as string[] | undefined) ?? [],
    fallbackPolicy: r.fallback_policy ?? {},
    executionCount: r.execution_count ?? 0,
    lastExecutedAt: r.last_executed_at ? toDate(r.last_executed_at) : null,
    createdAt: toDate(r.created_at),
    updatedAt: toDate(r.updated_at ?? r.created_at),
  };
}

function toDbNode(r: Record<string, unknown>) {
  return {
    id: r.id ?? "n-1",
    flowId: r.flow_id,
    nodeKey: r.node_key,
    nodeType: r.node_type,
    config: r.config ?? {},
    positionX: r.position_x ?? 0,
    positionY: r.position_y ?? 0,
    createdAt: toDate(r.created_at),
  };
}

function toDbRun(r: Record<string, unknown>) {
  return {
    id: r.id ?? "run-1",
    flowId: r.flow_id ?? r.flowId,
    userId: r.user_id ?? r.userId ?? "u-1",
    accountId: r.account_id ?? r.accountId ?? "acct-1",
    contactId: r.contact_id ?? r.contactId ?? null,
    conversationId: r.conversation_id ?? r.conversationId ?? null,
    status: r.status ?? "active",
    currentNodeKey: r.current_node_key ?? r.currentNodeKey ?? null,
    lastPromptMessageId: r.last_prompt_message_id ?? r.lastPromptMessageId ?? null,
    vars: r.vars ?? {},
    repromptCount: r.reprompt_count ?? r.repromptCount ?? 0,
    transitionSeq: r.transition_seq ?? r.transitionSeq ?? 0,
    startedAt: toDate(r.started_at ?? r.startedAt),
    lastAdvancedAt: toDate(r.last_advanced_at ?? r.lastAdvancedAt),
    endedAt: (r.ended_at ?? r.endedAt) ? toDate(r.ended_at ?? r.endedAt) : null,
    endReason: r.end_reason ?? r.endReason ?? null,
  };
}

vi.mock("@/db/services/flows", () => ({
  incrementFlowExecutionCount: vi.fn(async () => {
    h.state.rpcCalls.push("increment_flow_execution_count");
  }),
}));

vi.mock("@/db", () => {
  function rows(table: unknown): unknown[] {
    if (table === flowRuns) return h.state.activeRuns.map(toDbRun);
    if (table === flows) return h.state.flows.map(toDbFlow);
    if (table === flowNodes) return h.state.nodes.map(toDbNode);
    return [];
  }

  function makeSelectChain(table: unknown) {
    const chain = {
      where: () => chain,
      orderBy: () => chain,
      limit: async () => rows(table),
      then: (resolve: (r: unknown[]) => unknown) => resolve(rows(table)),
    };
    return chain;
  }

  const fakeDb = {
    select: () => ({
      from: (table: unknown) => makeSelectChain(table),
    }),
    insert: (table: unknown) => ({
      values: (row: Record<string, unknown>) => {
        const tableName =
          table === flowRuns
            ? "flow_runs"
            : table === flowRunEvents
              ? "flow_run_events"
              : "other";
        h.state.inserted.push({ table: tableName, row });
        if (table === flowRuns) {
          h.state.insertedRun = toDbRun({
            id: "run-1",
            vars: {},
            repromptCount: 0,
            transitionSeq: 0,
            ...row,
          });
        }
        const insertedRows =
          table === flowRuns && h.state.insertedRun ? [h.state.insertedRun] : [];
        return {
          returning: async () => insertedRows,
          then: (resolve: (r: unknown[]) => unknown) => resolve(insertedRows),
        };
      },
    }),
    update: () => ({
      set: () => ({
        where: () => ({
          returning: async () => [{ id: "run-1" }],
          then: (resolve: (r: unknown[]) => unknown) => resolve([]),
        }),
      }),
    }),
  };

  return { getDb: () => fakeDb };
});

const engineSendText = vi.fn(async () => ({ whatsapp_message_id: "wamid.1" }));

vi.mock("./meta-send", () => ({
  engineSendText: (...a: unknown[]) =>
    (engineSendText as unknown as (...x: unknown[]) => unknown)(...a),
  engineSendMedia: vi.fn(async () => ({ whatsapp_message_id: "wamid.2" })),
  engineSendInteractiveButtons: vi.fn(async () => ({
    whatsapp_message_id: "wamid.3",
  })),
  engineSendInteractiveList: vi.fn(async () => ({
    whatsapp_message_id: "wamid.4",
  })),
}));

import { dispatchInboundToFlows, entryTriggerTexts } from "./engine";
import type { ParsedInbound } from "./types";

const KEYWORD_FLOW = {
  id: "flow-1",
  account_id: "acct-1",
  user_id: "u-1",
  status: "active",
  trigger_type: "keyword",
  trigger_config: { keywords: ["order status"] },
  entry_node_id: "start",
  created_at: "2026-01-01T00:00:00Z",
};

const NODES = [
  {
    id: "n1",
    flow_id: "flow-1",
    node_key: "start",
    node_type: "start",
    config: { next_node_key: "greet" },
  },
  {
    id: "n2",
    flow_id: "flow-1",
    node_key: "greet",
    node_type: "send_message",
    config: { text: "Looking that up…", next_node_key: "done" },
  },
  {
    id: "n3",
    flow_id: "flow-1",
    node_key: "done",
    node_type: "end",
    config: {},
  },
];

function dispatch(message: ParsedInbound) {
  return dispatchInboundToFlows({
    accountId: "acct-1",
    userId: "u-1",
    contactId: "ct-1",
    conversationId: "cv-1",
    message,
    isFirstInboundMessage: false,
  });
}

/** flow_runs INSERTs made during a dispatch. */
function startedRuns() {
  return h.state.inserted.filter((i) => i.table === "flow_runs");
}

beforeEach(() => {
  // No run in progress — the whole point is the entry-trigger path.
  h.state.activeRuns = [];
  h.state.flows = [];
  h.state.nodes = NODES;
  h.state.inserted = [];
  h.state.insertedRun = null;
  h.state.rpcCalls = [];
  engineSendText.mockClear();
});

describe("entryTriggerTexts", () => {
  it("offers the typed text for a text message", () => {
    expect(
      entryTriggerTexts({
        kind: "text",
        text: "order status",
        meta_message_id: "m1",
      }),
    ).toEqual(["order status"]);
  });

  it("offers both the button title and its reply id", () => {
    expect(
      entryTriggerTexts({
        kind: "interactive_reply",
        reply_id: "btn_1",
        reply_title: "Order status",
        meta_message_id: "m1",
      }),
    ).toEqual(["Order status", "btn_1"]);
  });

  it("drops blanks and collapses a title identical to the id", () => {
    expect(
      entryTriggerTexts({
        kind: "interactive_reply",
        reply_id: "btn_1",
        reply_title: "btn_1",
        meta_message_id: "m1",
      }),
    ).toEqual(["btn_1"]);
    expect(
      entryTriggerTexts({
        kind: "interactive_reply",
        reply_id: "btn_1",
        reply_title: "   ",
        meta_message_id: "m1",
      }),
    ).toEqual(["btn_1"]);
  });
});

describe("dispatchInboundToFlows — entry triggers (#490)", () => {
  it("starts a keyword flow when the customer taps a matching button", async () => {
    h.state.flows = [KEYWORD_FLOW];

    const result = await dispatch({
      kind: "interactive_reply",
      reply_id: "btn_1",
      reply_title: "Order status",
      meta_message_id: "m1",
    });

    // Before the fix this returned {consumed: false, outcome: "no_match"}
    // — the tap was rejected before the keyword matcher ever ran.
    expect(result.consumed).toBe(true);
    expect(result.flow_run_id).toBe("run-1");
    expect(
      h.state.inserted.filter((i) => i.table === "flow_runs"),
    ).toHaveLength(1);
    expect(h.state.rpcCalls).toContain("increment_flow_execution_count");
    // The flow really ran, not just got created.
    expect(engineSendText).toHaveBeenCalledTimes(1);
  });

  it("matches on the reply id when the visible title does not", async () => {
    h.state.flows = [
      { ...KEYWORD_FLOW, trigger_config: { keywords: ["order_status"] } },
    ];

    const result = await dispatch({
      kind: "interactive_reply",
      reply_id: "order_status",
      reply_title: "Where is my parcel?",
      meta_message_id: "m1",
    });

    expect(result.consumed).toBe(true);
    expect(result.flow_run_id).toBe("run-1");
    expect(startedRuns()).toHaveLength(1);
  });

  it("still starts the same flow for the typed text (unchanged path)", async () => {
    h.state.flows = [KEYWORD_FLOW];

    const result = await dispatch({
      kind: "text",
      text: "order status please",
      meta_message_id: "m1",
    });

    expect(result.consumed).toBe(true);
    expect(result.flow_run_id).toBe("run-1");
    expect(startedRuns()).toHaveLength(1);
  });

  it("leaves a non-matching tap for the automations dispatcher", async () => {
    h.state.flows = [KEYWORD_FLOW];

    const result = await dispatch({
      kind: "interactive_reply",
      reply_id: "btn_9",
      reply_title: "Talk to a human",
      meta_message_id: "m1",
    });

    // consumed:false is what lets the webhook fire the
    // `interactive_reply` automation trigger instead.
    expect(result.consumed).toBe(false);
    expect(result.outcome).toBe("no_match");
    expect(h.state.inserted.filter((i) => i.table === "flow_runs")).toEqual([]);
  });

  it("does not start a manual-trigger flow from a tap", async () => {
    h.state.flows = [{ ...KEYWORD_FLOW, trigger_type: "manual" }];

    const result = await dispatch({
      kind: "interactive_reply",
      reply_id: "btn_1",
      reply_title: "Order status",
      meta_message_id: "m1",
    });

    expect(result.consumed).toBe(false);
  });

  it("starts a first_inbound_message flow when the first inbound is a tap", async () => {
    h.state.flows = [
      {
        ...KEYWORD_FLOW,
        trigger_type: "first_inbound_message",
        trigger_config: {},
      },
    ];

    const result = await dispatchInboundToFlows({
      accountId: "acct-1",
      userId: "u-1",
      contactId: "ct-1",
      conversationId: "cv-1",
      message: {
        kind: "interactive_reply",
        reply_id: "btn_1",
        reply_title: "Yes, tell me more",
        meta_message_id: "m1",
      },
      isFirstInboundMessage: true,
    });

    // A broadcast template's quick-reply button can genuinely be a
    // contact's first-ever inbound; the automations side already
    // treated it that way.
    expect(result.consumed).toBe(true);
    expect(result.flow_run_id).toBe("run-1");
    expect(startedRuns()).toHaveLength(1);
  });

  it("skips flows that do not run on the inbound conversation number", async () => {
    h.state.flows = [
      {
        ...KEYWORD_FLOW,
        id: "flow-num-a",
        applies_to_all_numbers: false,
        whatsapp_config_ids: ["cfg-a"],
      },
    ];

    const onB = await dispatchInboundToFlows({
      accountId: "acct-1",
      userId: "u-1",
      contactId: "ct-1",
      conversationId: "cv-1",
      whatsappConfigId: "cfg-b",
      message: {
        kind: "text",
        text: "order status",
        meta_message_id: "m-b",
      },
      isFirstInboundMessage: false,
    });
    expect(onB.consumed).toBe(false);

    const onA = await dispatchInboundToFlows({
      accountId: "acct-1",
      userId: "u-1",
      contactId: "ct-1",
      conversationId: "cv-1",
      whatsappConfigId: "cfg-a",
      message: {
        kind: "text",
        text: "order status",
        meta_message_id: "m-a",
      },
      isFirstInboundMessage: false,
    });
    expect(onA.consumed).toBe(true);
  });

  it("prefers number settings welcomeFlowId on first inbound message", async () => {
    h.state.flows = [
      {
        ...KEYWORD_FLOW,
        id: "flow-generic",
        trigger_type: "first_inbound_message",
        trigger_config: {},
      },
      {
        ...KEYWORD_FLOW,
        id: "flow-welcome",
        trigger_type: "manual",
        trigger_config: {},
        applies_to_all_numbers: false,
        whatsapp_config_ids: ["cfg-a"],
      },
    ];

    const res = await dispatchInboundToFlows({
      accountId: "acct-1",
      userId: "u-1",
      contactId: "ct-1",
      conversationId: "cv-1",
      whatsappConfigId: "cfg-a",
      welcomeFlowId: "flow-welcome",
      message: {
        kind: "text",
        text: "hi",
        meta_message_id: "m-welcome",
      },
      isFirstInboundMessage: true,
    });
    expect(res.consumed).toBe(true);
    expect(startedRuns()[0].row.flowId).toBe("flow-welcome");
  });
});
