import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import {
  conversations,
  flowNodes,
  flowRunEvents,
  flowRuns,
  flows,
  messages,
} from "@/db/schema";

const h = vi.hoisted(() => ({
  tables: {} as Record<string, Record<string, unknown>[]>,
  failingTables: new Set<string>(),
  sendText: vi.fn(async () => ({ whatsapp_message_id: "wamid.text" })),
  sendButtons: vi.fn(async () => ({ whatsapp_message_id: "wamid.buttons" })),
}));

const pgDialect = new PgDialect();

function toDate(v: unknown): Date {
  return v instanceof Date ? v : new Date(String(v ?? "2026-01-01T00:00:00Z"));
}

function tableNameOf(table: unknown): string {
  if (table === flows) return "flows";
  if (table === flowNodes) return "flow_nodes";
  if (table === flowRuns) return "flow_runs";
  if (table === flowRunEvents) return "flow_run_events";
  if (table === conversations) return "conversations";
  if (table === messages) return "messages";
  return "other";
}

function toDbRow(tableName: string, r: Record<string, unknown>): Record<string, unknown> {
  if (tableName === "flows") {
    return {
      id: r.id,
      userId: r.user_id ?? "u-1",
      accountId: r.account_id ?? "acct-1",
      name: r.name ?? "Flow",
      description: r.description ?? null,
      status: r.status ?? "active",
      triggerType: r.trigger_type ?? "manual",
      triggerConfig: r.trigger_config ?? {},
      entryNodeId: r.entry_node_id ?? null,
      fallbackPolicy: r.fallback_policy ?? {},
      executionCount: r.execution_count ?? 0,
      lastExecutedAt: r.last_executed_at ? toDate(r.last_executed_at) : null,
      createdAt: toDate(r.created_at),
      updatedAt: toDate(r.updated_at ?? r.created_at),
    };
  }
  if (tableName === "flow_nodes") {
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
  if (tableName === "flow_runs") {
    return {
      id: r.id ?? "run-1",
      flowId: r.flow_id,
      userId: r.user_id ?? "u-1",
      accountId: r.account_id ?? "acct-1",
      contactId: r.contact_id ?? null,
      conversationId: r.conversation_id ?? null,
      status: r.status ?? "active",
      currentNodeKey: r.current_node_key ?? null,
      lastPromptMessageId: r.last_prompt_message_id ?? null,
      vars: r.vars ?? {},
      repromptCount: r.reprompt_count ?? 0,
      transitionSeq: r.transition_seq ?? 0,
      startedAt: toDate(r.started_at),
      lastAdvancedAt: toDate(r.last_advanced_at),
      endedAt: r.ended_at ? toDate(r.ended_at) : null,
      endReason: r.end_reason ?? null,
    };
  }
  if (tableName === "flow_run_events") {
    return {
      id: r.id ?? "evt-1",
      flowRunId: r.flow_run_id,
      eventType: r.event_type,
      nodeKey: r.node_key ?? null,
      payload: r.payload ?? {},
      createdAt: toDate(r.created_at),
    };
  }
  return { ...r };
}

function camelToSnakePatch(patch: Record<string, unknown>): Record<string, unknown> {
  const map: Record<string, string> = {
    flowId: "flow_id",
    userId: "user_id",
    accountId: "account_id",
    contactId: "contact_id",
    conversationId: "conversation_id",
    currentNodeKey: "current_node_key",
    lastPromptMessageId: "last_prompt_message_id",
    repromptCount: "reprompt_count",
    transitionSeq: "transition_seq",
    startedAt: "started_at",
    lastAdvancedAt: "last_advanced_at",
    endedAt: "ended_at",
    endReason: "end_reason",
    flowRunId: "flow_run_id",
    eventType: "event_type",
    nodeKey: "node_key",
    updatedAt: "updated_at",
    createdAt: "created_at",
  };
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(patch)) {
    const snake = map[k] ?? k;
    out[snake] = v instanceof Date ? v.toISOString() : v;
  }
  return out;
}

function matchesWhere(row: Record<string, unknown>, cond: unknown): boolean {
  if (!cond) return true;
  const { sql: sqlStr, params } = pgDialect.sqlToQuery(cond as SQL);
  // Split top-level `and` clauses (all predicates used in flows/engine.ts are `and(...)` or single comparisons).
  const parts = sqlStr
    .replace(/^\(/, "")
    .replace(/\)$/, "")
    .split(/\s+and\s+/i);

  for (const rawClause of parts) {
    const clause = rawClause.replace(/^\(+|\)+$/g, "").trim();
    if (!clause) continue;

    // payload->>'key' = $n
    const jsonEq = clause.match(/"payload"->>'([^']+)'\s*=\s*\$(\d+)/);
    if (jsonEq) {
      const payload = (row.payload ?? {}) as Record<string, unknown>;
      if (payload[jsonEq[1]] !== params[Number(jsonEq[2]) - 1]) return false;
      continue;
    }

    // ("table".)?"col" is null
    const isNullMatch = clause.match(/(?:"[^"]+"\.)?"([^"]+)"\s+is\s+null/i);
    if (isNullMatch) {
      if (row[isNullMatch[1]] != null) return false;
      continue;
    }

    // ("table".)?"col" in ($1, $2, ...)
    const inMatch = clause.match(/(?:"[^"]+"\.)?"([^"]+)"\s+in\s+\(([^)]+)\)/i);
    if (inMatch) {
      const col = inMatch[1];
      const vals = [...inMatch[2].matchAll(/\$(\d+)/g)].map(
        (m) => params[Number(m[1]) - 1],
      );
      if (!vals.includes(row[col])) return false;
      continue;
    }

    // ("table".)?"col" = $n
    const eqMatch = clause.match(/(?:"[^"]+"\.)?"([^"]+)"\s*=\s*\$(\d+)/);
    if (eqMatch) {
      const col = eqMatch[1];
      const expected = params[Number(eqMatch[2]) - 1];
      if (row[col] !== expected) return false;
      continue;
    }
  }
  return true;
}

vi.mock("@/db/services/flows", () => ({
  incrementFlowExecutionCount: vi.fn(async () => undefined),
}));

vi.mock("@/db", () => {
  function listTable(tableName: string) {
    if (h.failingTables.has(tableName)) {
      throw new Error(`simulated DB error on ${tableName}`);
    }
    return h.tables[tableName] ?? [];
  }

  let seqCounter = 100;

  const fakeDb = {
    select: () => ({
      from: (table: unknown) => {
        const tableName = tableNameOf(table);
        let cond: unknown = null;
        let maxLimit: number | null = null;
        const exec = async () => {
          const all = listTable(tableName).filter((r) => matchesWhere(r, cond));
          const sliced = maxLimit !== null ? all.slice(0, maxLimit) : all;
          return sliced.map((r) => toDbRow(tableName, r));
        };
        const chain = {
          where: (c: unknown) => {
            cond = c;
            return chain;
          },
          orderBy: () => chain,
          limit: (n: number) => {
            maxLimit = n;
            return exec();
          },
          then: (
            resolve: (v: Record<string, unknown>[]) => unknown,
            reject?: (e: unknown) => unknown,
          ) => exec().then(resolve, reject),
        };
        return chain;
      },
    }),
    insert: (table: unknown) => ({
      values: (row: Record<string, unknown>) => {
        const tableName = tableNameOf(table);
        const exec = async () => {
          const rows = listTable(tableName);
          const snake = camelToSnakePatch(row);
          if (!snake.id) {
            seqCounter += 1;
            snake.id = `${tableName}-${seqCounter}`;
          }
          if (snake.created_at === undefined) {
            snake.created_at = new Date().toISOString();
          }
          if (tableName === "flow_runs") {
            if (snake.vars === undefined) snake.vars = {};
            if (snake.reprompt_count === undefined) snake.reprompt_count = 0;
            if (snake.transition_seq === undefined) snake.transition_seq = 0;
            if (snake.started_at === undefined) snake.started_at = new Date().toISOString();
            if (snake.last_advanced_at === undefined) snake.last_advanced_at = new Date().toISOString();
            const dup = rows.find(
              (r) =>
                r.account_id === snake.account_id &&
                r.contact_id === snake.contact_id &&
                (r.conversation_id ?? null) === (snake.conversation_id ?? null) &&
                r.status === "active",
            );
            if (dup && snake.status === "active") {
              throw Object.assign(new Error("duplicate key value"), { code: "23505" });
            }
          }
          rows.push(snake);
          return [toDbRow(tableName, snake)];
        };
        return {
          returning: () => exec(),
          then: (
            resolve: (v: Record<string, unknown>[]) => unknown,
            reject?: (e: unknown) => unknown,
          ) => exec().then(resolve, reject),
        };
      },
    }),
    update: (table: unknown) => ({
      set: (patch: Record<string, unknown>) => ({
        where: (cond: unknown) => {
          const tableName = tableNameOf(table);
          const exec = async () => {
            const rows = listTable(tableName);
            const snake = camelToSnakePatch(patch);
            const matched: Record<string, unknown>[] = [];
            for (const r of rows) {
              if (matchesWhere(r, cond)) {
                Object.assign(r, snake);
                matched.push(toDbRow(tableName, r));
              }
            }
            return matched;
          };
          return {
            returning: () => exec(),
            then: (
              resolve: (v: Record<string, unknown>[]) => unknown,
              reject?: (e: unknown) => unknown,
            ) => exec().then(resolve, reject),
          };
        },
      }),
    }),
  };

  return { getDb: () => fakeDb };
});

vi.mock("./meta-send", () => ({
  engineSendText: h.sendText,
  engineSendMedia: vi.fn(async () => ({ whatsapp_message_id: "wamid.media" })),
  engineSendInteractiveButtons: h.sendButtons,
  engineSendInteractiveList: vi.fn(async () => ({ whatsapp_message_id: "wamid.list" })),
}));

import { closureForActiveRun, dispatchInboundToFlows } from "./engine";
import { MAX_AUTO_ADVANCING_CHAIN, type ParsedInbound } from "./types";
import { validateFlowForActivation } from "./validate";

const HOUR = 60 * 60 * 1000;

function menuFlow(status: string, onTimeoutHours = 24) {
  return {
    id: "flow-menu",
    account_id: "acct-1",
    user_id: "u-1",
    status,
    trigger_type: "manual",
    trigger_config: {},
    entry_node_id: "menu",
    fallback_policy: { on_timeout_hours: onTimeoutHours },
    created_at: "2026-01-01T00:00:00Z",
  };
}

const GREETING_FLOW = {
  id: "flow-greet",
  account_id: "acct-1",
  user_id: "u-1",
  status: "active",
  trigger_type: "keyword",
  trigger_config: { keywords: ["hi"] },
  entry_node_id: "greet",
  fallback_policy: {},
  created_at: "2026-01-02T00:00:00Z",
};

const NODES = [
  {
    flow_id: "flow-menu",
    node_key: "menu",
    node_type: "send_buttons",
    config: {
      text: "Pick one",
      buttons: [{ reply_id: "a", title: "A", next_node_key: "thanks" }],
    },
  },
  {
    flow_id: "flow-menu",
    node_key: "thanks",
    node_type: "send_message",
    config: { text: "Thanks", next_node_key: "done" },
  },
  { flow_id: "flow-menu", node_key: "done", node_type: "end", config: {} },
  {
    flow_id: "flow-greet",
    node_key: "greet",
    node_type: "send_message",
    config: { text: "Hello", next_node_key: "bye" },
  },
  { flow_id: "flow-greet", node_key: "bye", node_type: "end", config: {} },
];

function activeRun(overrides: Record<string, unknown> = {}) {
  return {
    id: "run-1",
    flow_id: "flow-menu",
    account_id: "acct-1",
    user_id: "u-1",
    contact_id: "ct-1",
    conversation_id: "cv-1",
    status: "active",
    current_node_key: "menu",
    transition_seq: 0,
    vars: {},
    reprompt_count: 0,
    started_at: new Date().toISOString(),
    last_advanced_at: new Date().toISOString(),
    ...overrides,
  };
}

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

const tap = (id: string): ParsedInbound => ({
  kind: "interactive_reply",
  reply_id: "a",
  reply_title: "A",
  meta_message_id: id,
});

const hi: ParsedInbound = { kind: "text", text: "hi", meta_message_id: "m-hi" };

function run(id: string) {
  return h.tables.flow_runs.find((r) => r.id === id)!;
}

function setup(flowStatus: string, runOverrides: Record<string, unknown> = {}, onTimeoutHours = 24) {
  h.tables = {
    flows: [menuFlow(flowStatus, onTimeoutHours), GREETING_FLOW],
    flow_nodes: structuredClone(NODES),
    flow_runs: [activeRun(runOverrides)],
    flow_run_events: [],
    messages: [],
  };
}

beforeEach(() => {
  h.failingTables.clear();
  h.sendText.mockClear();
  h.sendButtons.mockClear();
});

describe("closureForActiveRun", () => {
  const now = new Date("2026-10-16T12:00:00Z");
  const fresh = { current_node_key: "menu", last_advanced_at: "2026-10-16T11:00:00Z" };
  const keys = new Set(["menu"]);
  const flow = { status: "active" as const, fallback_policy: menuFlow("active").fallback_policy as never };

  it("keeps a healthy run going", () => {
    expect(closureForActiveRun({ run: fresh, flow, nodeKeys: keys, now })).toBeNull();
  });

  it("cancels runs of a flow that is no longer active", () => {
    for (const status of ["draft", "archived"] as const) {
      expect(
        closureForActiveRun({ run: fresh, flow: { ...flow, status }, nodeKeys: keys, now }),
      ).toEqual({ kind: "cancel", reason: "flow_not_active" });
    }
    expect(closureForActiveRun({ run: fresh, flow: null, nodeKeys: keys, now })).toMatchObject({
      kind: "cancel",
    });
  });

  it("times out a run idle past the flow's cutoff", () => {
    const stale = { ...fresh, last_advanced_at: "2026-10-15T11:00:00Z" };
    expect(closureForActiveRun({ run: stale, flow, nodeKeys: keys, now })).toMatchObject({
      kind: "timeout",
    });
  });

  it("cancels a run whose current node was removed by an edit", () => {
    expect(
      closureForActiveRun({ run: fresh, flow, nodeKeys: new Set(["other"]), now }),
    ).toEqual({ kind: "cancel", reason: "current_node_removed" });
  });
});

describe("dispatchInboundToFlows run integrity", () => {
  it("ends a run of an archived flow and lets the inbound start a matching flow", async () => {
    setup("archived");
    const result = await dispatch(hi);
    expect(run("run-1")).toMatchObject({ status: "cancelled", end_reason: "flow_not_active" });
    expect(result).toMatchObject({ consumed: true, outcome: "completed" });
    expect(h.tables.flow_runs.find((r) => r.flow_id === "flow-greet")).toMatchObject({ status: "completed" });
    expect(h.sendText).toHaveBeenCalledTimes(1);
  });

  it("does not advance a paused flow's run on a tap", async () => {
    setup("draft");
    const result = await dispatch(tap("m-1"));
    expect(run("run-1").status).toBe("cancelled");
    expect(result).toEqual({ consumed: false, outcome: "no_match" });
    expect(h.sendText).not.toHaveBeenCalled();
  });

  it("times out a stale run inline and falls through to entry triggers", async () => {
    setup("active", { last_advanced_at: new Date(Date.now() - 2 * HOUR).toISOString() }, 1);
    const result = await dispatch(hi);
    expect(run("run-1")).toMatchObject({ status: "timed_out", end_reason: "timed_out_on_reply" });
    expect(
      h.tables.flow_run_events.filter((e) => e.event_type === "timeout" && e.flow_run_id === "run-1"),
    ).toHaveLength(1);
    expect(result).toMatchObject({ consumed: true, outcome: "completed" });
  });

  it("cancels a run whose current node no longer exists", async () => {
    setup("active", { current_node_key: "deleted_node" });
    const result = await dispatch(tap("m-1"));
    expect(run("run-1")).toMatchObject({ status: "cancelled", end_reason: "current_node_removed" });
    expect(result).toEqual({ consumed: false, outcome: "no_match" });
  });

  it("advances only once when two taps on the same menu arrive together", async () => {
    setup("active");
    const results = await Promise.all([dispatch(tap("m-1")), dispatch(tap("m-2"))]);
    expect(h.sendText).toHaveBeenCalledTimes(1);
    expect(results.map((r) => r.outcome).sort()).toEqual(["completed", "duplicate_inbound_ignored"]);
    expect(run("run-1")).toMatchObject({ status: "completed", transition_seq: 1 });
  });

  it("still advances a single tap normally", async () => {
    setup("active");
    const result = await dispatch(tap("m-1"));
    expect(result).toMatchObject({ consumed: true, outcome: "completed" });
    expect(h.sendText).toHaveBeenCalledTimes(1);
  });
  it("does not re-send the menu when a tap advanced the run first", async () => {
    setup("active");
    const typed: ParsedInbound = { kind: "text", text: "what?", meta_message_id: "m-typed" };
    const results = await Promise.all([dispatch(tap("m-1")), dispatch(typed)]);
    expect(h.sendButtons).not.toHaveBeenCalled();
    expect(h.sendText).toHaveBeenCalledTimes(1);
    expect(results.map((r) => r.outcome).sort()).toEqual(["completed", "duplicate_inbound_ignored"]);
    expect(run("run-1")).toMatchObject({ status: "completed", end_reason: "end_node" });
  });

  it("does not end a run that advanced while an exhausted fallback was deciding", async () => {
    setup("active", { reprompt_count: 5 });
    h.tables.flows[0].fallback_policy = { on_unknown_reply: "reprompt", max_reprompts: 1, on_exhaust: "end" };
    const typed: ParsedInbound = { kind: "text", text: "what?", meta_message_id: "m-typed" };
    await Promise.all([dispatch(tap("m-1")), dispatch(typed)]);
    expect(run("run-1")).toMatchObject({ status: "completed", end_reason: "end_node" });
  });

  it("claims the fallback reprompt so a later stale tap loses", async () => {
    setup("active");
    const typed: ParsedInbound = { kind: "text", text: "what?", meta_message_id: "m-typed" };
    const results = await Promise.all([dispatch(typed), dispatch(tap("m-1"))]);
    expect(h.sendButtons).toHaveBeenCalledTimes(1);
    expect(h.sendText).not.toHaveBeenCalled();
    expect(results.map((r) => r.outcome).sort()).toEqual(["duplicate_inbound_ignored", "fallback_fired"]);
    expect(run("run-1")).toMatchObject({ status: "active", current_node_key: "menu", reprompt_count: 1, transition_seq: 1 });
  });

  it("leaves a healthy run alone when its nodes cannot be read", async () => {
    setup("active");
    h.failingTables.add("flow_nodes");
    const result = await dispatch(tap("m-1"));
    expect(result).toEqual({ consumed: true, flow_run_id: "run-1", outcome: "run_error" });
    expect(run("run-1")).toMatchObject({ status: "active", current_node_key: "menu" });
  });

  it("leaves a healthy run alone when its flow cannot be read", async () => {
    setup("active");
    h.failingTables.add("flows");
    const result = await dispatch(tap("m-1"));
    expect(result).toEqual({ consumed: true, flow_run_id: "run-1", outcome: "run_error" });
    expect(run("run-1")).toMatchObject({ status: "active", current_node_key: "menu" });
  });

  it("leaves the message to other handlers when no run exists and flows cannot be read", async () => {
    setup("active");
    h.tables.flow_runs = [];
    h.failingTables.add("flows");
    const result = await dispatch(tap("m-1"));
    expect(result).toEqual({ consumed: false, outcome: "no_match" });
  });
});

describe("advance cap matches activation validation", () => {
  function chainNodes(autoCount: number) {
    const nodes: Record<string, unknown>[] = [
      { flow_id: "flow-greet", node_key: "n0", node_type: "start", config: { next_node_key: "n1" } },
    ];
    for (let i = 1; i < autoCount; i += 1) {
      nodes.push({
        flow_id: "flow-greet",
        node_key: `n${i}`,
        node_type: "send_message",
        config: { text: `Step ${i}`, next_node_key: i + 1 < autoCount ? `n${i + 1}` : "bye" },
      });
    }
    nodes.push({ flow_id: "flow-greet", node_key: "bye", node_type: "end", config: {} });
    return nodes;
  }

  for (const [autoCount, expectedStatus] of [
    [MAX_AUTO_ADVANCING_CHAIN, "completed"],
    [MAX_AUTO_ADVANCING_CHAIN + 1, "failed"],
  ] as const) {
    it(`runs a ${autoCount}-step chain to "${expectedStatus}" and validation agrees`, async () => {
      const nodes = chainNodes(autoCount);
      h.tables = {
        flows: [{ ...GREETING_FLOW, entry_node_id: "n0" }],
        flow_nodes: nodes,
        flow_runs: [],
        flow_run_events: [],
        messages: [],
      };
      await dispatch(hi);
      expect(h.tables.flow_runs[0]).toMatchObject({ status: expectedStatus });
      const errors = validateFlowForActivation(
        { ...GREETING_FLOW, name: "Greeting", entry_node_id: "n0" } as never,
        nodes as never,
      ).filter((i) => i.severity === "error");
      expect(errors.length === 0).toBe(expectedStatus === "completed");
    });
  }
});

