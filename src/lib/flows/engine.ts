import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import {
  contacts,
  contactTags,
  conversations,
  flowNodes,
  flowRunEvents,
  flowRuns,
  flows,
  messages,
  tags,
} from "@/db/schema";
import {
  serializeFlow,
  serializeFlowNode,
  serializeFlowRun,
} from "@/db/serializers";
import {
  assignConversation,
  serializeConversationRealtime,
} from "@/db/services/conversations";
import { incrementFlowExecutionCount } from "@/db/services/flows";
import { isUuid } from "@/lib/api/v1/pagination";
import { runAutomationsForTrigger } from "@/lib/automations/engine";
import { MAX_TAG_CHAIN_DEPTH } from "@/lib/contacts/tag-chain";
import { runsOnNumber } from "@/lib/numbers/runs-on";
import { publishRealtimeEvent } from "@/lib/realtime/publish";
import { decideFallback, resolveFallbackPolicy } from "./fallback";
import {
  engineSendInteractiveButtons,
  engineSendInteractiveList,
  engineSendMedia,
  engineSendText,
} from "./meta-send";
import { checkRunTimeout, markRunTimedOut, type RunTimeoutCheck } from "./timeout";
import {
  AUTO_ADVANCING_NODE_TYPES,
  MAX_NODES_PER_ADVANCE,
  type CollectInputNodeConfig,
  type ConditionNodeConfig,
  type DispatchInboundInput,
  type DispatchInboundResult,
  type FlowNodeRow,
  type FlowRow,
  type FlowRunRow,
  type KeywordTriggerConfig,
  type ParsedInbound,
  type SendButtonsNodeConfig,
  type SendListNodeConfig,
  type SendMediaNodeConfig,
  type SendMessageNodeConfig,
  type SetTagNodeConfig,
  type StartNodeConfig,
} from "./types";

// ============================================================
// Pure helpers
// ============================================================

export function matchReplyId(
  node: { node_type: string; config: Record<string, unknown> },
  reply_id: string,
): string | null {
  if (node.node_type === "send_buttons") {
    const cfg = node.config as unknown as SendButtonsNodeConfig;
    const hit = cfg.buttons?.find((b) => b.reply_id === reply_id);
    return hit?.next_node_key ?? null;
  }
  if (node.node_type === "send_list") {
    const cfg = node.config as unknown as SendListNodeConfig;
    for (const section of cfg.sections ?? []) {
      const hit = section.rows?.find((r) => r.reply_id === reply_id);
      if (hit) return hit.next_node_key;
    }
    return null;
  }
  return null;
}

export function matchesKeywordTrigger(
  text: string,
  cfg: KeywordTriggerConfig,
): boolean {
  if (!text || !cfg.keywords?.length) return false;
  const matchType = cfg.match_type ?? "contains";
  const haystack = cfg.case_sensitive ? text : text.toLowerCase();
  for (const raw of cfg.keywords) {
    if (!raw) continue;
    const needle = cfg.case_sensitive ? raw : raw.toLowerCase();
    if (
      matchType === "exact" ? haystack === needle : haystack.includes(needle)
    ) {
      return true;
    }
  }
  return false;
}

export function entryTriggerTexts(message: ParsedInbound): string[] {
  if (message.kind === "text") return [message.text];
  return [...new Set([message.reply_title, message.reply_id])].filter(
    (v): v is string => Boolean(v && v.trim()),
  );
}

export function isAutoAdvancing(node_type: string): boolean {
  return AUTO_ADVANCING_NODE_TYPES.has(node_type);
}

export type ActiveRunClosure =
  | { kind: "cancel"; reason: "flow_not_active" | "current_node_removed" }
  | { kind: "fail"; reason: "active_run_missing_current_node" }
  | { kind: "timeout"; check: RunTimeoutCheck };

export function closureForActiveRun(args: {
  run: Pick<FlowRunRow, "current_node_key" | "last_advanced_at">;
  flow: Pick<FlowRow, "status" | "fallback_policy"> | null;
  nodeKeys: ReadonlySet<string> | { has(key: string): boolean };
  now: Date;
}): ActiveRunClosure | null {
  if (!args.flow || args.flow.status !== "active") {
    return { kind: "cancel", reason: "flow_not_active" };
  }
  const check = checkRunTimeout(
    args.run.last_advanced_at,
    args.flow.fallback_policy,
    args.now,
  );
  if (check.timedOut) return { kind: "timeout", check };
  if (!args.run.current_node_key) {
    return { kind: "fail", reason: "active_run_missing_current_node" };
  }
  if (!args.nodeKeys.has(args.run.current_node_key)) {
    return { kind: "cancel", reason: "current_node_removed" };
  }
  return null;
}

export function isSuspending(node_type: string): boolean {
  return (
    node_type === "send_buttons" ||
    node_type === "send_list" ||
    node_type === "collect_input"
  );
}

export function isTerminal(node_type: string): boolean {
  return node_type === "handoff" || node_type === "end";
}

export function evaluateConditionPredicate(args: {
  operator: ConditionNodeConfig["operator"];
  subjectValue: string | undefined;
  configValue: string | undefined;
}): boolean {
  switch (args.operator) {
    case "present":
      return args.subjectValue !== undefined && args.subjectValue !== "";
    case "absent":
      return args.subjectValue === undefined || args.subjectValue === "";
    case "equals":
      if (args.subjectValue === undefined) return false;
      return args.subjectValue === (args.configValue ?? "");
    case "contains":
      if (args.subjectValue === undefined) return false;
      return args.subjectValue.includes(args.configValue ?? "");
  }
}

// ============================================================
// DB I/O
// ============================================================

async function loadActiveRunForContact(
  db: Db,
  accountId: string,
  contactId: string,
  conversationId?: string,
): Promise<FlowRunRow | null> {
  try {
    const conditions = [
      eq(flowRuns.accountId, accountId),
      eq(flowRuns.contactId, contactId),
      eq(flowRuns.status, "active"),
    ];
    if (conversationId) {
      conditions.push(eq(flowRuns.conversationId, conversationId));
    }

    const rows = await db
      .select()
      .from(flowRuns)
      .where(and(...conditions))
      .orderBy(desc(flowRuns.startedAt))
      .limit(1);

    return rows[0] ? (serializeFlowRun(rows[0]) as unknown as FlowRunRow) : null;
  } catch (err) {
    console.error(
      "[flows] loadActiveRunForContact error:",
      err instanceof Error ? err.message : err,
    );
    return null;
  }
}

async function loadFlow(db: Db, flowId: string): Promise<FlowRow | null> {
  const [row] = await db
    .select()
    .from(flows)
    .where(eq(flows.id, flowId))
    .limit(1);
  return row ? (serializeFlow(row) as unknown as FlowRow) : null;
}

async function loadAllNodes(
  db: Db,
  flowId: string,
): Promise<Map<string, FlowNodeRow>> {
  const rows = await db
    .select()
    .from(flowNodes)
    .where(eq(flowNodes.flowId, flowId));

  const map = new Map<string, FlowNodeRow>();
  for (const row of rows) {
    const serialized = serializeFlowNode(row) as unknown as FlowNodeRow;
    map.set(serialized.node_key, serialized);
  }
  return map;
}

async function logEvent(
  db: Db,
  flowRunId: string,
  event_type:
    | "started"
    | "node_entered"
    | "message_sent"
    | "reply_received"
    | "fallback_fired"
    | "handoff"
    | "timeout"
    | "error"
    | "completed",
  node_key: string | null,
  payload: Record<string, unknown> = {},
): Promise<void> {
  try {
    await db.insert(flowRunEvents).values({
      flowRunId,
      eventType: event_type,
      nodeKey: node_key,
      payload,
    });
  } catch (err) {
    console.error(
      "[flows] logEvent error:",
      err instanceof Error ? err.message : err,
    );
  }
}

async function isDuplicateInbound(
  db: Db,
  accountId: string,
  contactId: string,
  metaMessageId: string,
): Promise<boolean> {
  const runs = await db
    .select({ id: flowRuns.id })
    .from(flowRuns)
    .where(
      and(eq(flowRuns.accountId, accountId), eq(flowRuns.contactId, contactId)),
    );
  if (runs.length === 0) return false;
  const runIds = runs.map((r) => r.id);

  const hits = await db
    .select({ id: flowRunEvents.id })
    .from(flowRunEvents)
    .where(
      and(
        inArray(flowRunEvents.flowRunId, runIds),
        eq(flowRunEvents.eventType, "reply_received"),
        sql`${flowRunEvents.payload}->>'meta_message_id' = ${metaMessageId}`,
      ),
    )
    .limit(1);

  return hits.length > 0;
}

async function findEntryFlow(
  db: Db,
  accountId: string,
  message: ParsedInbound,
  isFirstInbound: boolean,
  opts?: {
    whatsappConfigId?: string | null;
    welcomeFlowId?: string | null;
  },
): Promise<FlowRow | null> {
  const candidates = entryTriggerTexts(message);

  const rows = await db
    .select()
    .from(flows)
    .where(and(eq(flows.accountId, accountId), eq(flows.status, "active")))
    .orderBy(asc(flows.createdAt));

  const eligible = rows
    .map((r) => serializeFlow(r) as unknown as FlowRow)
    .filter((f) => runsOnNumber(f, opts?.whatsappConfigId));

  if (isFirstInbound && opts?.welcomeFlowId) {
    const welcome = eligible.find((f) => f.id === opts.welcomeFlowId);
    if (welcome) return welcome;
  }

  for (const flow of eligible) {
    if (flow.trigger_type === "keyword") {
      const cfg = flow.trigger_config as KeywordTriggerConfig;
      if (candidates.some((text) => matchesKeywordTrigger(text, cfg))) {
        return flow;
      }
    } else if (
      flow.trigger_type === "first_inbound_message" &&
      isFirstInbound
    ) {
      return flow;
    }
  }
  return null;
}

// ============================================================
// Node executors
// ============================================================

async function sendButtonsAndSuspend(
  db: Db,
  run: FlowRunRow,
  node: FlowNodeRow,
): Promise<{ outcome: "advanced"; node_key: string }> {
  const cfg = node.config as unknown as SendButtonsNodeConfig;
  const { whatsapp_message_id } = await engineSendInteractiveButtons({
    accountId: run.account_id,
    userId: run.user_id,
    conversationId: run.conversation_id!,
    contactId: run.contact_id!,
    bodyText: interpolateVars(cfg.text, run.vars),
    headerText: interpolateOptionalVars(cfg.header_text, run.vars),
    footerText: interpolateOptionalVars(cfg.footer_text, run.vars),
    buttons: cfg.buttons.map((b) => ({
      id: b.reply_id,
      title: interpolateVars(b.title, run.vars),
    })),
    db,
  });
  await logEvent(db, run.id, "message_sent", node.node_key, {
    node_type: "send_buttons",
    whatsapp_message_id,
  });

  const [msg] = await db
    .select({ id: messages.id })
    .from(messages)
    .where(eq(messages.messageId, whatsapp_message_id))
    .limit(1);
  await db
    .update(flowRuns)
    .set({ lastPromptMessageId: msg?.id ?? null })
    .where(eq(flowRuns.id, run.id));

  return { outcome: "advanced", node_key: node.node_key };
}

async function sendListAndSuspend(
  db: Db,
  run: FlowRunRow,
  node: FlowNodeRow,
): Promise<{ outcome: "advanced"; node_key: string }> {
  const cfg = node.config as unknown as SendListNodeConfig;
  const { whatsapp_message_id } = await engineSendInteractiveList({
    accountId: run.account_id,
    userId: run.user_id,
    conversationId: run.conversation_id!,
    contactId: run.contact_id!,
    bodyText: interpolateVars(cfg.text, run.vars),
    buttonLabel: interpolateVars(cfg.button_label, run.vars),
    headerText: interpolateOptionalVars(cfg.header_text, run.vars),
    footerText: interpolateOptionalVars(cfg.footer_text, run.vars),
    sections: cfg.sections.map((s) => ({
      title: interpolateOptionalVars(s.title, run.vars),
      rows: s.rows.map((r) => ({
        id: r.reply_id,
        title: interpolateVars(r.title, run.vars),
        description: interpolateOptionalVars(r.description, run.vars),
      })),
    })),
    db,
  });
  await logEvent(db, run.id, "message_sent", node.node_key, {
    node_type: "send_list",
    whatsapp_message_id,
  });

  const [msg] = await db
    .select({ id: messages.id })
    .from(messages)
    .where(eq(messages.messageId, whatsapp_message_id))
    .limit(1);
  await db
    .update(flowRuns)
    .set({ lastPromptMessageId: msg?.id ?? null })
    .where(eq(flowRuns.id, run.id));

  return { outcome: "advanced", node_key: node.node_key };
}

async function executeHandoff(
  db: Db,
  run: FlowRunRow,
  node: FlowNodeRow,
): Promise<void> {
  const cfg = node.config as { assign_to?: string; note?: string };
  if (run.conversation_id) {
    if (cfg.assign_to) {
      await assignConversation(db, {
        accountId: run.account_id,
        conversationId: run.conversation_id,
        assigneeUserId: cfg.assign_to,
        status: "pending",
      });
    } else {
      const [updatedConv] = await db
        .update(conversations)
        .set({ status: "pending", updatedAt: new Date() })
        .where(
          and(
            eq(conversations.id, run.conversation_id),
            eq(conversations.accountId, run.account_id),
          ),
        )
        .returning();

      if (updatedConv) {
        publishRealtimeEvent(run.account_id, {
          table: "conversations",
          eventType: "UPDATE",
          new: serializeConversationRealtime(updatedConv),
          old: { id: updatedConv.id },
        });
      }
    }
  }
  await logEvent(db, run.id, "handoff", node.node_key, {
    note: cfg.note ?? null,
    assigned_to: cfg.assign_to ?? null,
  });
  await endRun(db, run.id, "handed_off", "handoff_node");
}

async function evaluateConditionNode(
  db: Db,
  run: FlowRunRow,
  cfg: ConditionNodeConfig,
): Promise<boolean> {
  let subjectValue: string | undefined;
  if (cfg.subject === "var") {
    const v = run.vars[cfg.subject_key];
    subjectValue =
      typeof v === "string" ? v : v === undefined ? undefined : String(v);
  } else if (cfg.subject === "tag") {
    if (
      run.contact_id &&
      isUuid(run.contact_id) &&
      isUuid(cfg.subject_key)
    ) {
      const hits = await db
        .select({ id: contactTags.id })
        .from(contactTags)
        .where(
          and(
            eq(contactTags.contactId, run.contact_id),
            eq(contactTags.tagId, cfg.subject_key),
          ),
        )
        .limit(1);
      subjectValue = hits.length > 0 ? cfg.subject_key : undefined;
    }
  } else {
    const ALLOWED = ["name", "email", "phone", "company"] as const;
    type AllowedField = (typeof ALLOWED)[number];
    if (!ALLOWED.includes(cfg.subject_key as AllowedField)) {
      throw new Error(`unsupported contact_field: ${cfg.subject_key}`);
    }
    if (run.contact_id && isUuid(run.contact_id)) {
      const [contact] = await db
        .select({
          name: contacts.name,
          email: contacts.email,
          phone: contacts.phone,
          company: contacts.company,
        })
        .from(contacts)
        .where(
          and(
            eq(contacts.id, run.contact_id),
            eq(contacts.accountId, run.account_id),
          ),
        )
        .limit(1);
      if (contact) {
        const raw = contact[cfg.subject_key as AllowedField];
        subjectValue =
          typeof raw === "string" && raw.length > 0 ? raw : undefined;
      }
    }
  }
  return evaluateConditionPredicate({
    operator: cfg.operator,
    subjectValue,
    configValue: cfg.value,
  });
}

function interpolateVars(
  template: string,
  vars: Record<string, unknown>,
): string {
  if (!template) return "";
  return template.replace(/\{\{vars\.([a-zA-Z0-9_]+)\}\}/g, (_, key) => {
    const v = vars[key];
    return v === undefined || v === null ? "" : String(v);
  });
}

function interpolateOptionalVars(
  template: string | undefined,
  vars: Record<string, unknown>,
): string | undefined {
  return template === undefined || template === null
    ? undefined
    : interpolateVars(template, vars);
}

async function endRun(
  db: Db,
  runId: string,
  status: "completed" | "handed_off" | "cancelled" | "failed",
  reason: string,
): Promise<void> {
  await db
    .update(flowRuns)
    .set({
      status,
      endedAt: new Date(),
      endReason: reason,
    })
    .where(and(eq(flowRuns.id, runId), eq(flowRuns.status, "active")));
}

async function applyFlowSetTag(
  db: Db,
  run: FlowRunRow,
  cfg: SetTagNodeConfig,
): Promise<void> {
  if (!run.contact_id || !isUuid(run.contact_id) || !isUuid(cfg.tag_id)) {
    throw new Error("Invalid contact or tag id");
  }
  const [[contact], [tag]] = await Promise.all([
    db
      .select({ id: contacts.id })
      .from(contacts)
      .where(
        and(
          eq(contacts.id, run.contact_id),
          eq(contacts.accountId, run.account_id),
        ),
      )
      .limit(1),
    db
      .select({ id: tags.id })
      .from(tags)
      .where(and(eq(tags.id, cfg.tag_id), eq(tags.accountId, run.account_id)))
      .limit(1),
  ]);
  if (!contact || !tag) {
    throw new Error("Contact or tag not found in account");
  }

  if (cfg.mode === "add") {
    const inserted = await db
      .insert(contactTags)
      .values({ contactId: run.contact_id, tagId: cfg.tag_id })
      .onConflictDoNothing()
      .returning({ id: contactTags.id });

    if (inserted.length > 0 && MAX_TAG_CHAIN_DEPTH > 0) {
      await runAutomationsForTrigger(
        {
          accountId: run.account_id,
          triggerType: "tag_added",
          contactId: run.contact_id,
          context: {
            conversation_id: run.conversation_id ?? undefined,
            vars: { ...run.vars, _tag_chain_depth: 1 },
            tag_id: cfg.tag_id,
          },
        },
        db,
      );
    }
  } else {
    await db
      .delete(contactTags)
      .where(
        and(
          eq(contactTags.contactId, run.contact_id),
          eq(contactTags.tagId, cfg.tag_id),
        ),
      );
  }
}

// ============================================================
// The synchronous advance loop
// ============================================================

async function advanceFromNodeKey(
  db: Db,
  run: FlowRunRow,
  startNodeKey: string,
  nodes: Map<string, FlowNodeRow>,
): Promise<{ outcome: "advanced" | "completed" | "handed_off" }> {
  let currentKey: string | null = startNodeKey;
  for (let safety = 0; safety < MAX_NODES_PER_ADVANCE; safety += 1) {
    if (!currentKey) {
      await logEvent(db, run.id, "error", null, {
        reason: "next_node_key was null mid-advance",
      });
      await endRun(db, run.id, "failed", "missing_next_node");
      return { outcome: "completed" };
    }
    const node: FlowNodeRow | null = nodes.get(currentKey) ?? null;
    if (!node) {
      await logEvent(db, run.id, "error", currentKey, {
        reason: "node_not_found",
      });
      await endRun(db, run.id, "failed", "node_not_found");
      return { outcome: "completed" };
    }
    await logEvent(db, run.id, "node_entered", node.node_key, {
      node_type: node.node_type,
    });

    if (node.node_type === "start") {
      currentKey = (node.config as unknown as StartNodeConfig).next_node_key;
      continue;
    }
    if (node.node_type === "send_message") {
      const cfg = node.config as unknown as SendMessageNodeConfig;
      try {
        const { whatsapp_message_id } = await engineSendText({
          accountId: run.account_id,
          userId: run.user_id,
          conversationId: run.conversation_id!,
          contactId: run.contact_id!,
          text: interpolateVars(cfg.text, run.vars),
          db,
        });
        await logEvent(db, run.id, "message_sent", node.node_key, {
          node_type: "send_message",
          whatsapp_message_id,
        });
      } catch (err) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "send_text_failed",
          detail: err instanceof Error ? err.message : String(err),
        });
        await endRun(db, run.id, "failed", "send_text_failed");
        return { outcome: "completed" };
      }
      currentKey = cfg.next_node_key;
      continue;
    }
    if (node.node_type === "send_media") {
      const cfg = node.config as unknown as SendMediaNodeConfig;
      try {
        const { whatsapp_message_id } = await engineSendMedia({
          accountId: run.account_id,
          userId: run.user_id,
          conversationId: run.conversation_id!,
          contactId: run.contact_id!,
          kind: cfg.media_type,
          link: cfg.media_url,
          caption: cfg.caption
            ? interpolateVars(cfg.caption, run.vars)
            : undefined,
          filename: cfg.filename,
          db,
        });
        await logEvent(db, run.id, "message_sent", node.node_key, {
          node_type: "send_media",
          media_type: cfg.media_type,
          whatsapp_message_id,
        });
      } catch (err) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "send_media_failed",
          detail: err instanceof Error ? err.message : String(err),
        });
        await endRun(db, run.id, "failed", "send_media_failed");
        return { outcome: "completed" };
      }
      currentKey = cfg.next_node_key;
      continue;
    }
    if (node.node_type === "collect_input") {
      const cfg = node.config as unknown as CollectInputNodeConfig;
      try {
        const { whatsapp_message_id } = await engineSendText({
          accountId: run.account_id,
          userId: run.user_id,
          conversationId: run.conversation_id!,
          contactId: run.contact_id!,
          text: interpolateVars(cfg.prompt_text, run.vars),
          db,
        });
        await logEvent(db, run.id, "message_sent", node.node_key, {
          node_type: "collect_input",
          whatsapp_message_id,
        });
        const [msg] = await db
          .select({ id: messages.id })
          .from(messages)
          .where(eq(messages.messageId, whatsapp_message_id))
          .limit(1);
        await db
          .update(flowRuns)
          .set({ lastPromptMessageId: msg?.id ?? null })
          .where(eq(flowRuns.id, run.id));
      } catch (err) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "collect_input_prompt_failed",
          detail: err instanceof Error ? err.message : String(err),
        });
        await endRun(db, run.id, "failed", "collect_input_prompt_failed");
        return { outcome: "completed" };
      }
      const advanced = await advanceCurrentNodeKey(
        db,
        run.id,
        run.current_node_key,
        node.node_key,
      );
      if (!advanced) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "lost_race_during_advance",
        });
      }
      return { outcome: "advanced" };
    }
    if (node.node_type === "condition") {
      const cfg = node.config as unknown as ConditionNodeConfig;
      let branch: "true" | "false";
      try {
        branch = (await evaluateConditionNode(db, run, cfg))
          ? "true"
          : "false";
      } catch (err) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "condition_evaluation_failed",
          detail: err instanceof Error ? err.message : String(err),
        });
        await endRun(db, run.id, "failed", "condition_evaluation_failed");
        return { outcome: "completed" };
      }
      currentKey = branch === "true" ? cfg.true_next : cfg.false_next;
      await logEvent(db, run.id, "node_entered", node.node_key, {
        condition_result: branch,
        advancing_to: currentKey,
      });
      continue;
    }
    if (node.node_type === "set_tag") {
      const cfg = node.config as unknown as SetTagNodeConfig;
      try {
        await applyFlowSetTag(db, run, cfg);
      } catch (err) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "set_tag_failed",
          detail: err instanceof Error ? err.message : String(err),
        });
      }
      currentKey = cfg.next_node_key;
      continue;
    }
    if (node.node_type === "send_buttons") {
      try {
        await sendButtonsAndSuspend(db, run, node);
      } catch (err) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "send_buttons_failed",
          detail: err instanceof Error ? err.message : String(err),
        });
        await endRun(db, run.id, "failed", "send_buttons_failed");
        return { outcome: "completed" };
      }
      const advanced = await advanceCurrentNodeKey(
        db,
        run.id,
        run.current_node_key,
        node.node_key,
      );
      if (!advanced) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "lost_race_during_advance",
        });
      }
      return { outcome: "advanced" };
    }
    if (node.node_type === "send_list") {
      try {
        await sendListAndSuspend(db, run, node);
      } catch (err) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "send_list_failed",
          detail: err instanceof Error ? err.message : String(err),
        });
        await endRun(db, run.id, "failed", "send_list_failed");
        return { outcome: "completed" };
      }
      const advanced = await advanceCurrentNodeKey(
        db,
        run.id,
        run.current_node_key,
        node.node_key,
      );
      if (!advanced) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "lost_race_during_advance",
        });
      }
      return { outcome: "advanced" };
    }
    if (node.node_type === "handoff") {
      await executeHandoff(db, run, node);
      return { outcome: "handed_off" };
    }
    if (node.node_type === "end") {
      await logEvent(db, run.id, "completed", node.node_key);
      await endRun(db, run.id, "completed", "end_node");
      return { outcome: "completed" };
    }
    await logEvent(db, run.id, "error", node.node_key, {
      reason: `unknown_node_type:${node.node_type}`,
    });
    await endRun(db, run.id, "failed", "unknown_node_type");
    return { outcome: "completed" };
  }
  await logEvent(db, run.id, "error", currentKey, {
    reason: "advance_loop_safety_break",
  });
  await endRun(db, run.id, "failed", "advance_loop_overflow");
  return { outcome: "completed" };
}

async function advanceCurrentNodeKey(
  db: Db,
  runId: string,
  expectedOldKey: string | null,
  newKey: string,
): Promise<boolean> {
  try {
    const keyCond =
      expectedOldKey === null
        ? isNull(flowRuns.currentNodeKey)
        : eq(flowRuns.currentNodeKey, expectedOldKey);

    const updated = await db
      .update(flowRuns)
      .set({
        currentNodeKey: newKey,
        lastAdvancedAt: new Date(),
      })
      .where(
        and(eq(flowRuns.id, runId), eq(flowRuns.status, "active"), keyCond),
      )
      .returning({ id: flowRuns.id });

    return updated.length > 0;
  } catch (err) {
    console.error(
      "[flows] advanceCurrentNodeKey error:",
      err instanceof Error ? err.message : err,
    );
    return false;
  }
}

async function claimReplyTransition(
  db: Db,
  run: FlowRunRow,
  nextNodeKey: string,
  extra: { vars?: Record<string, unknown> } = {},
): Promise<boolean> {
  const fromKey = run.current_node_key;
  if (fromKey === null) return false;
  const nextSeq = (run.transition_seq ?? 0) + 1;
  try {
    const patch: Partial<typeof flowRuns.$inferInsert> = {
      currentNodeKey: nextNodeKey,
      transitionSeq: nextSeq,
      repromptCount: 0,
      lastAdvancedAt: new Date(),
    };
    if (extra.vars !== undefined) {
      patch.vars = extra.vars;
    }

    const updated = await db
      .update(flowRuns)
      .set(patch)
      .where(
        and(
          eq(flowRuns.id, run.id),
          eq(flowRuns.status, "active"),
          eq(flowRuns.currentNodeKey, fromKey),
          eq(flowRuns.transitionSeq, run.transition_seq ?? 0),
        ),
      )
      .returning({ id: flowRuns.id });

    if (updated.length !== 1) return false;
    run.current_node_key = nextNodeKey;
    run.transition_seq = nextSeq;
    run.reprompt_count = 0;
    return true;
  } catch (err) {
    console.error(
      "[flows] claimReplyTransition error:",
      err instanceof Error ? err.message : err,
    );
    return false;
  }
}

async function closeActiveRun(
  db: Db,
  run: FlowRunRow,
  closure: ActiveRunClosure,
  now: Date,
): Promise<void> {
  if (closure.kind === "timeout") {
    await markRunTimedOut(db, run.id, closure.check, "timed_out_on_reply", now);
    return;
  }
  await endRun(
    db,
    run.id,
    closure.kind === "cancel" ? "cancelled" : "failed",
    closure.reason,
  );
}

// ============================================================
// Public entry point
// ============================================================

export async function dispatchInboundToFlows(
  input: DispatchInboundInput & { isFirstInboundMessage: boolean },
  db: Db = getDb(),
): Promise<DispatchInboundResult> {
  let ownedRunId: string | null = null;
  try {
    const activeRun = await loadActiveRunForContact(
      db,
      input.accountId,
      input.contactId,
      input.conversationId,
    );

    if (activeRun) {
      ownedRunId = activeRun.id;
      const dupe = await isDuplicateInbound(
        db,
        input.accountId,
        input.contactId,
        input.message.meta_message_id,
      );
      if (dupe) {
        return {
          consumed: true,
          flow_run_id: activeRun.id,
          outcome: "duplicate_inbound_ignored",
        };
      }
      const [runFlow, nodes] = await Promise.all([
        loadFlow(db, activeRun.flow_id),
        loadAllNodes(db, activeRun.flow_id),
      ]);
      const now = new Date();
      const closure = closureForActiveRun({
        run: activeRun,
        flow: runFlow,
        nodeKeys: nodes,
        now,
      });
      if (!closure) {
        return handleReplyForActiveRun(
          db,
          activeRun,
          runFlow!,
          input.message,
          nodes,
        );
      }
      await closeActiveRun(db, activeRun, closure, now);
      ownedRunId = null;
    }

    const flow = await findEntryFlow(
      db,
      input.accountId,
      input.message,
      input.isFirstInboundMessage,
      {
        whatsappConfigId: input.whatsappConfigId,
        welcomeFlowId: input.welcomeFlowId,
      },
    );
    if (!flow || !flow.entry_node_id) {
      return { consumed: false, outcome: "no_match" };
    }
    const nodes = await loadAllNodes(db, flow.id);
    return startNewRun(db, flow, input, nodes);
  } catch (err) {
    console.error(
      "[flows] dispatchInboundToFlows threw:",
      err instanceof Error ? err.message : err,
    );
    if (ownedRunId) {
      return { consumed: true, flow_run_id: ownedRunId, outcome: "run_error" };
    }
    return { consumed: false, outcome: "no_match" };
  }
}

async function handleReplyForActiveRun(
  db: Db,
  run: FlowRunRow,
  flow: FlowRow,
  message: ParsedInbound,
  nodes: Map<string, FlowNodeRow>,
): Promise<DispatchInboundResult> {
  await logEvent(db, run.id, "reply_received", run.current_node_key, {
    meta_message_id: message.meta_message_id,
    reply_kind: message.kind,
    reply_id: message.kind === "interactive_reply" ? message.reply_id : null,
    text_length: message.kind === "text" ? message.text.length : null,
  });

  const currentNode = nodes.get(run.current_node_key!)!;

  let matched: string | null = null;
  if (
    message.kind === "interactive_reply" &&
    (currentNode.node_type === "send_buttons" ||
      currentNode.node_type === "send_list")
  ) {
    matched = matchReplyId(currentNode, message.reply_id);
  } else if (
    message.kind === "text" &&
    currentNode.node_type === "collect_input"
  ) {
    const cfg = currentNode.config as unknown as CollectInputNodeConfig;
    const captured = message.text.trim();
    if (captured.length > 0 && cfg.var_key && cfg.next_node_key) {
      const newVars = { ...run.vars, [cfg.var_key]: captured };
      if (
        !(await claimReplyTransition(db, run, cfg.next_node_key, {
          vars: newVars,
        }))
      ) {
        return lostReplyRace(db, run, currentNode.node_key);
      }
      run.vars = newVars;
      await logEvent(db, run.id, "node_entered", currentNode.node_key, {
        captured_key: cfg.var_key,
        captured_length: captured.length,
      });
      const outcome = await advanceFromNodeKey(
        db,
        run,
        cfg.next_node_key,
        nodes,
      );
      return { consumed: true, flow_run_id: run.id, outcome: outcome.outcome };
    }
  }

  if (matched) {
    if (!(await claimReplyTransition(db, run, matched))) {
      return lostReplyRace(db, run, currentNode.node_key);
    }
    const outcome = await advanceFromNodeKey(db, run, matched, nodes);
    return {
      consumed: true,
      flow_run_id: run.id,
      outcome: outcome.outcome,
    };
  }

  const policy = resolveFallbackPolicy(flow.fallback_policy);
  const newReprompts = run.reprompt_count + 1;
  const action = decideFallback({ policy, reprompt_count: newReprompts });
  if (action.type === "ignore") {
    await logEvent(db, run.id, "fallback_fired", run.current_node_key, {
      action: action.type,
      reprompt_count: newReprompts,
    });
    return { consumed: false, flow_run_id: run.id, outcome: "no_match" };
  }

  const fallbackClaim: Partial<typeof flowRuns.$inferInsert> =
    action.type === "reprompt"
      ? { repromptCount: newReprompts }
      : {
          repromptCount: newReprompts,
          status: action.type === "handoff" ? "handed_off" : "completed",
          endedAt: new Date(),
          endReason:
            action.type === "handoff"
              ? "fallback_exhausted"
              : "fallback_exhausted_end",
        };

  if (!(await claimFallbackTransition(db, run, fallbackClaim))) {
    return lostReplyRace(db, run, currentNode.node_key);
  }
  await logEvent(db, run.id, "fallback_fired", currentNode.node_key, {
    action: action.type,
    reprompt_count: newReprompts,
  });

  if (action.type === "reprompt") {
    try {
      if (currentNode.node_type === "send_buttons") {
        await sendButtonsAndSuspend(db, run, currentNode);
      } else if (currentNode.node_type === "send_list") {
        await sendListAndSuspend(db, run, currentNode);
      } else if (currentNode.node_type === "collect_input") {
        const cfg = currentNode.config as unknown as CollectInputNodeConfig;
        await engineSendText({
          accountId: run.account_id,
          userId: run.user_id,
          conversationId: run.conversation_id!,
          contactId: run.contact_id!,
          text: interpolateVars(cfg.prompt_text, run.vars),
          db,
        });
      }
    } catch (err) {
      await logEvent(db, run.id, "error", currentNode.node_key, {
        reason: "reprompt_send_failed",
        detail: err instanceof Error ? err.message : String(err),
      });
    }
    return { consumed: true, flow_run_id: run.id, outcome: "fallback_fired" };
  }

  if (action.type === "handoff") {
    if (run.conversation_id) {
      const [updatedConv] = await db
        .update(conversations)
        .set({ status: "pending", updatedAt: new Date() })
        .where(
          and(
            eq(conversations.id, run.conversation_id),
            eq(conversations.accountId, run.account_id),
          ),
        )
        .returning();

      if (updatedConv) {
        publishRealtimeEvent(run.account_id, {
          table: "conversations",
          eventType: "UPDATE",
          new: serializeConversationRealtime(updatedConv),
          old: { id: updatedConv.id },
        });
      }
    }
    await logEvent(db, run.id, "handoff", run.current_node_key, {
      reason: "fallback_exhausted",
    });
    return { consumed: true, flow_run_id: run.id, outcome: "handed_off" };
  }
  return { consumed: true, flow_run_id: run.id, outcome: "completed" };
}

async function claimFallbackTransition(
  db: Db,
  run: FlowRunRow,
  update: Partial<typeof flowRuns.$inferInsert>,
): Promise<boolean> {
  const fromKey = run.current_node_key;
  if (fromKey === null) return false;
  const nextSeq = (run.transition_seq ?? 0) + 1;
  try {
    const updated = await db
      .update(flowRuns)
      .set({ ...update, transitionSeq: nextSeq })
      .where(
        and(
          eq(flowRuns.id, run.id),
          eq(flowRuns.status, "active"),
          eq(flowRuns.currentNodeKey, fromKey),
          eq(flowRuns.transitionSeq, run.transition_seq ?? 0),
        ),
      )
      .returning({ id: flowRuns.id });

    if (updated.length !== 1) return false;
    run.transition_seq = nextSeq;
    run.reprompt_count = update.repromptCount ?? run.reprompt_count;
    return true;
  } catch (err) {
    console.error(
      "[flows] claimFallbackTransition error:",
      err instanceof Error ? err.message : err,
    );
    return false;
  }
}

async function lostReplyRace(
  db: Db,
  run: FlowRunRow,
  nodeKey: string,
): Promise<DispatchInboundResult> {
  await logEvent(db, run.id, "error", nodeKey, {
    reason: "lost_race_during_reply",
  });
  return {
    consumed: true,
    flow_run_id: run.id,
    outcome: "duplicate_inbound_ignored",
  };
}

function isPgUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const rec = err as { code?: unknown; cause?: unknown; message?: unknown };
  if (rec.code === "23505") return true;
  if (rec.cause && typeof rec.cause === "object") {
    if ((rec.cause as { code?: unknown }).code === "23505") return true;
  }
  const msg = typeof rec.message === "string" ? rec.message : "";
  return msg.includes("23505") || msg.includes("duplicate key");
}

async function startNewRun(
  db: Db,
  flow: FlowRow,
  input: DispatchInboundInput,
  nodes: Map<string, FlowNodeRow>,
): Promise<DispatchInboundResult> {
  let inserted;
  try {
    const [row] = await db
      .insert(flowRuns)
      .values({
        flowId: flow.id,
        accountId: flow.account_id,
        userId: flow.user_id,
        contactId: input.contactId,
        conversationId: input.conversationId,
        status: "active",
        currentNodeKey: flow.entry_node_id,
      })
      .returning();
    inserted = row;
  } catch (err) {
    if (isPgUniqueViolation(err)) {
      return { consumed: true, outcome: "duplicate_inbound_ignored" };
    }
    console.error(
      "[flows] startNewRun insert error:",
      err instanceof Error ? err.message : err,
    );
    return { consumed: false, outcome: "no_match" };
  }

  if (!inserted) {
    return { consumed: false, outcome: "no_match" };
  }

  const run = serializeFlowRun(inserted) as unknown as FlowRunRow;
  await logEvent(db, run.id, "started", flow.entry_node_id, {
    flow_id: flow.id,
    trigger_type: flow.trigger_type,
    meta_message_id: input.message.meta_message_id,
  });

  try {
    await incrementFlowExecutionCount(db, flow.id);
  } catch (err) {
    console.error(
      "[flows] execution_count increment error:",
      err instanceof Error ? err.message : err,
    );
  }

  const outcome = await advanceFromNodeKey(
    db,
    run,
    flow.entry_node_id!,
    nodes,
  );
  return {
    consumed: true,
    flow_run_id: run.id,
    outcome: outcome.outcome === "advanced" ? "started" : outcome.outcome,
  };
}
