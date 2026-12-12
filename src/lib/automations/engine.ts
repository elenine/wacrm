import {
  and,
  asc,
  desc,
  eq,
  gte,
  isNull,
  lt,
  lte,
  gt,
} from "drizzle-orm";
import { getDb, type Db } from "@/db";
import {
  accounts,
  automationLogs,
  automationPendingExecutions,
  automations,
  automationSteps,
  contactCustomValues,
  contacts,
  contactTags,
  conversations,
  customFields,
  deals,
  profiles,
  tags,
} from "@/db/schema";
import {
  serializeAutomation,
  serializeAutomationStep,
} from "@/db/serializers";
import { incrementAutomationExecutionCount } from "@/db/services/automations";
import {
  assignConversation,
  serializeConversationRealtime,
} from "@/db/services/conversations";
import { MAX_TAG_CHAIN_DEPTH, getTagChainDepth } from "@/lib/contacts/tag-chain";
import { getT } from "@/lib/i18n/translate";
import { runsOnNumber } from "@/lib/numbers/runs-on";
import { publishRealtimeEvent } from "@/lib/realtime/publish";
import { validateInteractivePayload } from "@/lib/whatsapp/interactive";
import { isDeliverableUrl } from "@/lib/webhooks/ssrf";
import type {
  AssignConversationStepConfig,
  Automation,
  AutomationLogStepResult,
  AutomationStep,
  AutomationTriggerType,
  ConditionStepConfig,
  CreateDealStepConfig,
  InteractiveReplyTriggerConfig,
  KeywordMatchTriggerConfig,
  SendButtonsStepConfig,
  SendListStepConfig,
  SendMessageStepConfig,
  SendTemplateStepConfig,
  SendWebhookStepConfig,
  TagStepConfig,
  TagTriggerConfig,
  UpdateContactFieldStepConfig,
  WaitStepConfig,
} from "@/types";
import {
  engineSendInteractive,
  engineSendTemplate,
  engineSendText,
} from "./meta-send";
import { isWithinTimeWindow } from "./time-of-day";

const tErr = getT("LibErrors.engine");

// ------------------------------------------------------------
// Public API
// ------------------------------------------------------------

export interface AutomationContext {
  message_text?: string;
  conversation_id?: string;
  vars?: Record<string, unknown>;
  tag_id?: string;
  agent_id?: string;
  interactive_reply_id?: string;
}

export interface DispatchInput {
  accountId: string;
  triggerType: AutomationTriggerType;
  contactId?: string | null;
  whatsappConfigId?: string | null;
  context?: AutomationContext;
}

function isInvalidUuidError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const rec = err as { code?: unknown; cause?: unknown };
  if (rec.code === "22P02") return true;
  return (
    typeof rec.cause === "object" &&
    rec.cause !== null &&
    (rec.cause as { code?: unknown }).code === "22P02"
  );
}

/**
 * Fire all active automations matching the given trigger for an account.
 * Must never throw — callers use fire-and-forget from the webhook.
 */
export async function runAutomationsForTrigger(
  input: DispatchInput,
  db: Db = getDb(),
): Promise<void> {
  try {
    if (input.contactId) {
      let owned: { id: string } | undefined;
      try {
        [owned] = await db
          .select({ id: contacts.id })
          .from(contacts)
          .where(
            and(
              eq(contacts.id, input.contactId),
              eq(contacts.accountId, input.accountId),
            ),
          )
          .limit(1);
      } catch (err) {
        if (!isInvalidUuidError(err)) throw err;
      }
      if (!owned) {
        console.warn(
          "[automations] contact not in account, refusing dispatch",
          input.contactId,
        );
        return;
      }
    }

    let convWhatsappConfigId: string | null | undefined;
    if (input.context?.conversation_id) {
      let conv: { id: string; whatsappConfigId?: string | null } | undefined;
      try {
        [conv] = await db
          .select({
            id: conversations.id,
            whatsappConfigId: conversations.whatsappConfigId,
          })
          .from(conversations)
          .where(
            and(
              eq(conversations.id, input.context.conversation_id),
              eq(conversations.accountId, input.accountId),
            ),
          )
          .limit(1);
      } catch (err) {
        if (!isInvalidUuidError(err)) throw err;
      }
      if (!conv) {
        console.warn(
          "[automations] conversation not in account, refusing dispatch",
          input.context.conversation_id,
        );
        return;
      }
      convWhatsappConfigId = conv.whatsappConfigId;
    }

    const rows = await db
      .select()
      .from(automations)
      .where(
        and(
          eq(automations.accountId, input.accountId),
          eq(automations.triggerType, input.triggerType),
          eq(automations.isActive, true),
        ),
      );

    if (rows.length === 0) return;

    let resolvedConfigId: string | null | undefined = input.whatsappConfigId;
    if (
      resolvedConfigId === undefined &&
      rows.some((r) => r.appliesToAllNumbers === false)
    ) {
      if (convWhatsappConfigId !== undefined) {
        resolvedConfigId = convWhatsappConfigId;
      } else if (input.contactId) {
        try {
          const [latestConv] = await db
            .select({ whatsappConfigId: conversations.whatsappConfigId })
            .from(conversations)
            .where(
              and(
                eq(conversations.accountId, input.accountId),
                eq(conversations.contactId, input.contactId),
              ),
            )
            .orderBy(desc(conversations.lastMessageAt))
            .limit(1);
          resolvedConfigId = latestConv?.whatsappConfigId ?? null;
        } catch (err) {
          if (!isInvalidUuidError(err)) throw err;
          resolvedConfigId = null;
        }
      } else {
        resolvedConfigId = null;
      }
    }

    for (const row of rows) {
      const automation = serializeAutomation(row) as unknown as Automation;
      if (!runsOnNumber(automation, resolvedConfigId)) continue;
      if (!triggerMatches(automation, input.context)) continue;
      try {
        await executeAutomation(db, automation, input);
      } catch (err) {
        console.error("[automations] execute failed:", automation.id, err);
      }
    }
  } catch (err) {
    console.error("[automations] dispatch failed:", err);
  }
}

/**
 * Resume a run that was parked at a wait step. Called from the cron
 * runner after it grabs a due `automation_pending_executions` row.
 */
export async function resumePendingExecution(
  pending: {
    id: string;
    automation_id: string;
    user_id: string;
    account_id: string;
    contact_id: string | null;
    log_id: string | null;
    parent_step_id: string | null;
    branch: "yes" | "no" | null;
    next_step_position: number;
    parked_step_id?: string | null;
    context: AutomationContext;
  },
  db: Db = getDb(),
): Promise<void> {
  const [row] = await db
    .select()
    .from(automations)
    .where(eq(automations.id, pending.automation_id))
    .limit(1);

  if (!row) {
    console.error(
      "[automations] resume: missing automation",
      pending.automation_id,
    );
    await markPending(db, pending.id, "failed");
    return;
  }

  const automation = serializeAutomation(row) as unknown as Automation;
  if (!automation.is_active) {
    await markPending(db, pending.id, "expired");
    await setLogError(db, pending.log_id, tErr("pausedWhileWaiting"));
    return;
  }

  try {
    const resumePoint = await resolveResumePoint(
      db,
      pending,
      pending.automation_id,
    );
    if (!resumePoint) {
      await markPending(db, pending.id, "expired");
      await setLogError(db, pending.log_id, tErr("stepRemovedWhileWaiting"));
      return;
    }
    await runResumed(db, {
      automation,
      contactId: pending.contact_id,
      context: pending.context ?? {},
      ...resumePoint,
      logId: pending.log_id,
      triggerEvent: "resumed_wait",
    });
    await markPending(db, pending.id, "done");
  } catch (err) {
    console.error("[automations] resume failed:", err);
    await markPending(db, pending.id, "failed");
  }
}

export const REPLY_WAIT_MS = 24 * 60 * 60 * 1000;

export interface AwaitingReplyInput {
  accountId: string;
  contactId: string;
  context: Pick<
    AutomationContext,
    "message_text" | "conversation_id" | "interactive_reply_id"
  >;
}

/**
 * Hand an inbound message to the contact's automation run that is parked
 * at a `wait_for_reply` step, if there is one.
 */
export async function resumeAwaitingReply(
  input: AwaitingReplyInput,
  db: Db = getDb(),
): Promise<boolean> {
  let claimedId: string | null = null;
  try {
    const candidates = await db
      .select()
      .from(automationPendingExecutions)
      .where(
        and(
          eq(automationPendingExecutions.accountId, input.accountId),
          eq(automationPendingExecutions.contactId, input.contactId),
          eq(automationPendingExecutions.status, "awaiting_reply"),
          gt(automationPendingExecutions.runAt, new Date()),
        ),
      )
      .orderBy(desc(automationPendingExecutions.createdAt))
      .limit(10);

    const targetConvId = input.context.conversation_id;
    const pending = targetConvId
      ? (candidates.find(
          (r) =>
            (r.context as AutomationContext | null)?.conversation_id ===
            targetConvId,
        ) ??
        candidates.find(
          (r) => !(r.context as AutomationContext | null)?.conversation_id,
        ))
      : candidates[0];
    if (!pending) return false;

    const claimed = await db
      .update(automationPendingExecutions)
      .set({ status: "running" })
      .where(
        and(
          eq(automationPendingExecutions.id, pending.id),
          eq(automationPendingExecutions.status, "awaiting_reply"),
        ),
      )
      .returning({ id: automationPendingExecutions.id });

    if (claimed.length === 0) return false;
    claimedId = pending.id;

    const [autoRow] = await db
      .select()
      .from(automations)
      .where(
        and(
          eq(automations.id, pending.automationId),
          eq(automations.accountId, input.accountId),
        ),
      )
      .limit(1);

    if (!autoRow || !autoRow.isActive) {
      await markPending(db, pending.id, "expired");
      await setLogError(db, pending.logId, tErr("pausedWhileWaitingForReply"));
      return false;
    }

    const automation = serializeAutomation(autoRow) as unknown as Automation;
    const resumePoint = await resolveResumePoint(
      db,
      {
        parent_step_id: pending.parentStepId,
        branch: (pending.branch as "yes" | "no" | null) ?? null,
        next_step_position: pending.nextStepPosition,
        parked_step_id: pending.parkedStepId,
      },
      pending.automationId,
    );
    if (!resumePoint) {
      await markPending(db, pending.id, "expired");
      await setLogError(db, pending.logId, tErr("stepRemovedWhileWaiting"));
      return false;
    }

    await runResumed(db, {
      automation,
      contactId: pending.contactId,
      context: {
        ...((pending.context as AutomationContext | null) ?? {}),
        message_text: input.context.message_text ?? "",
        conversation_id: input.context.conversation_id,
        interactive_reply_id: input.context.interactive_reply_id,
      },
      ...resumePoint,
      logId: pending.logId,
      triggerEvent: "resumed_reply",
    });
    await markPending(db, pending.id, "done");
    return true;
  } catch (err) {
    console.error("[automations] awaiting-reply resume failed:", err);
    if (claimedId) {
      await markPending(db, claimedId, "failed").catch(() => {});
      return true;
    }
    return false;
  }
}

export async function expireAwaitingReplies(
  now: Date = new Date(),
  db: Db = getDb(),
): Promise<number> {
  try {
    const rows = await db
      .update(automationPendingExecutions)
      .set({ status: "expired" })
      .where(
        and(
          eq(automationPendingExecutions.status, "awaiting_reply"),
          lte(automationPendingExecutions.runAt, now),
        ),
      )
      .returning({
        id: automationPendingExecutions.id,
        logId: automationPendingExecutions.logId,
      });

    for (const row of rows) {
      await setLogError(db, row.logId, tErr("noReplyWithin24h"));
    }
    return rows.length;
  } catch (err) {
    console.error("[automations] expire awaiting replies failed:", err);
    return 0;
  }
}

interface PendingPoint {
  parent_step_id: string | null;
  branch: "yes" | "no" | null;
  next_step_position: number;
  parked_step_id?: string | null;
}

type ResumePoint = Pick<ExecuteArgs, "parentStepId" | "branch" | "startPosition">;

async function resolveResumePoint(
  db: Db,
  pending: PendingPoint,
  automationId: string,
): Promise<ResumePoint | null> {
  if (pending.parked_step_id) {
    const [step] = await db
      .select({
        id: automationSteps.id,
        parentStepId: automationSteps.parentStepId,
        branch: automationSteps.branch,
        position: automationSteps.position,
      })
      .from(automationSteps)
      .where(
        and(
          eq(automationSteps.id, pending.parked_step_id),
          eq(automationSteps.automationId, automationId),
        ),
      )
      .limit(1);

    if (!step) return null;
    return {
      parentStepId: step.parentStepId ?? null,
      branch: step.parentStepId
        ? ((step.branch as "yes" | "no" | null) ?? "yes")
        : null,
      startPosition: step.position + 1,
    };
  }
  if (pending.branch !== null && pending.parent_step_id === null) return null;
  return {
    parentStepId: pending.parent_step_id,
    branch: pending.branch,
    startPosition: pending.next_step_position,
  };
}

export const STALLED_CLAIM_MS = 15 * 60 * 1000;

export async function claimPendingExecution(
  id: string,
  now: Date = new Date(),
  db: Db = getDb(),
): Promise<boolean> {
  const claimed = await db
    .update(automationPendingExecutions)
    .set({ status: "running", claimedAt: now })
    .where(
      and(
        eq(automationPendingExecutions.id, id),
        eq(automationPendingExecutions.status, "pending"),
      ),
    )
    .returning({ id: automationPendingExecutions.id });
  return claimed.length > 0;
}

export async function requeueStalledExecutions(
  now: Date = new Date(),
  db: Db = getDb(),
): Promise<number> {
  try {
    const cutoff = new Date(now.getTime() - STALLED_CLAIM_MS);
    const rows = await db
      .update(automationPendingExecutions)
      .set({ status: "pending", claimedAt: null })
      .where(
        and(
          eq(automationPendingExecutions.status, "running"),
          lt(automationPendingExecutions.claimedAt, cutoff),
        ),
      )
      .returning({ id: automationPendingExecutions.id });
    return rows.length;
  } catch (err) {
    console.error("[automations] requeue stalled executions failed:", err);
    return 0;
  }
}

// ------------------------------------------------------------
// Internal execution
// ------------------------------------------------------------

async function executeAutomation(
  db: Db,
  automation: Automation,
  input: DispatchInput,
) {
  const [log] = await db
    .insert(automationLogs)
    .values({
      automationId: automation.id,
      accountId: automation.account_id,
      userId: automation.user_id,
      contactId: input.contactId ?? null,
      triggerEvent: input.triggerType,
      stepsExecuted: [],
      status: "failed",
    })
    .returning({ id: automationLogs.id });

  if (!log) {
    console.error("[automations] cannot create log");
    return;
  }

  await executeStepsFrom(db, {
    automation,
    contactId: input.contactId ?? null,
    context: input.context ?? {},
    parentStepId: null,
    branch: null,
    startPosition: 0,
    logId: log.id,
    triggerEvent: input.triggerType,
  });

  try {
    await incrementAutomationExecutionCount(db, automation.id);
  } catch (err) {
    console.error("[automations] increment counter failed:", err);
  }
}

interface ExecuteArgs {
  automation: Automation;
  contactId: string | null;
  context: AutomationContext;
  parentStepId: string | null;
  branch: "yes" | "no" | null;
  startPosition: number;
  logId: string | null;
  triggerEvent: string;
}

type ScopeOutcome = "completed" | "suspended" | "failed";

async function executeStepsFrom(
  db: Db,
  args: ExecuteArgs,
): Promise<ScopeOutcome> {
  let stepRows;
  try {
    const condition =
      args.parentStepId === null
        ? and(
            eq(automationSteps.automationId, args.automation.id),
            gte(automationSteps.position, args.startPosition),
            isNull(automationSteps.parentStepId),
          )
        : and(
            eq(automationSteps.automationId, args.automation.id),
            gte(automationSteps.position, args.startPosition),
            eq(automationSteps.parentStepId, args.parentStepId),
            eq(automationSteps.branch, args.branch ?? "yes"),
          );

    stepRows = await db
      .select()
      .from(automationSteps)
      .where(condition)
      .orderBy(asc(automationSteps.position));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await finalizeLog(db, args.logId, "failed", msg);
    return "failed";
  }

  if (stepRows.length === 0) {
    if (args.parentStepId === null && args.logId) {
      await finalizeLog(db, args.logId, "success", null);
    }
    return "completed";
  }

  const steps = stepRows.map(serializeAutomationStep) as unknown as AutomationStep[];
  const results: AutomationLogStepResult[] = [];
  let status: "success" | "partial" | "failed" = "success";
  let errorMessage: string | null = null;

  for (const step of steps) {
    if (step.step_type === "wait") {
      const cfg = step.step_config as WaitStepConfig;
      const ms = waitMs(cfg);
      try {
        await db.insert(automationPendingExecutions).values({
          automationId: args.automation.id,
          accountId: args.automation.account_id,
          userId: args.automation.user_id,
          contactId: args.contactId,
          logId: args.logId,
          parentStepId: args.parentStepId,
          branch: args.branch,
          nextStepPosition: step.position + 1,
          parkedStepId: step.id,
          context: args.context,
          runAt: new Date(Date.now() + ms),
          status: "pending",
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        errorMessage = tErr("scheduleWaitFailed", { message: msg });
        results.push({
          step_id: step.id,
          step_type: step.step_type,
          status: "failed",
          detail: errorMessage,
        });
        status = "failed";
        break;
      }

      results.push({
        step_id: step.id,
        step_type: step.step_type,
        status: "success",
        detail: `waiting ${cfg.amount} ${cfg.unit}`,
      });
      return suspend(db, args, results, errorMessage);
    }

    try {
      if (step.step_type === "condition") {
        const cfg = step.step_config as ConditionStepConfig;
        const taken = await evaluateCondition(db, cfg, args);
        results.push({
          step_id: step.id,
          step_type: "condition",
          status: "success",
          detail: `branch=${taken ? "yes" : "no"}`,
        });
        const branchOutcome = await executeStepsFrom(db, {
          ...args,
          parentStepId: step.id,
          branch: taken ? "yes" : "no",
          startPosition: 0,
          logId: args.logId,
        });
        if (branchOutcome === "suspended") {
          return suspend(db, args, results, errorMessage);
        }
        if (branchOutcome === "failed") {
          status = "failed";
          break;
        }
        continue;
      }

      const detail = await runStep(db, step, args);
      if (waitsForReply(step)) {
        await parkForReply(db, step, args);
        results.push({
          step_id: step.id,
          step_type: step.step_type,
          status: "success",
          detail: `${detail}; waiting for reply`,
        });
        return suspend(db, args, results, errorMessage);
      }
      results.push({
        step_id: step.id,
        step_type: step.step_type,
        status: "success",
        detail,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      results.push({
        step_id: step.id,
        step_type: step.step_type,
        status: "failed",
        detail: msg,
      });
      status = "failed";
      errorMessage = msg;
      break;
    }
  }

  if (args.parentStepId === null) {
    await appendResults(db, args.logId, results, status, errorMessage);
  } else {
    await appendResults(db, args.logId, results, null, errorMessage);
  }
  return status === "failed" ? "failed" : "completed";
}

async function suspend(
  db: Db,
  args: ExecuteArgs,
  results: AutomationLogStepResult[],
  errorMessage: string | null,
): Promise<ScopeOutcome> {
  await appendResults(
    db,
    args.logId,
    results,
    args.parentStepId === null ? "partial" : null,
    errorMessage,
  );
  return "suspended";
}

async function runResumed(db: Db, args: ExecuteArgs): Promise<void> {
  let outcome = await executeStepsFrom(db, args);
  let owner = args.parentStepId;

  while (outcome === "completed" && owner !== null) {
    const [cond] = await db
      .select({
        id: automationSteps.id,
        parentStepId: automationSteps.parentStepId,
        branch: automationSteps.branch,
        position: automationSteps.position,
      })
      .from(automationSteps)
      .where(
        and(
          eq(automationSteps.id, owner),
          eq(automationSteps.automationId, args.automation.id),
        ),
      )
      .limit(1);

    if (!cond) {
      await setLogStatus(db, args.logId, "success");
      return;
    }
    owner = cond.parentStepId ?? null;
    outcome = await executeStepsFrom(db, {
      ...args,
      parentStepId: owner,
      branch: (cond.branch as "yes" | "no" | null) ?? null,
      startPosition: cond.position + 1,
    });
  }

  if (outcome === "failed" && owner !== null) {
    await setLogStatus(db, args.logId, "failed");
  }
}

function waitsForReply(step: AutomationStep): boolean {
  if (step.step_type !== "send_buttons" && step.step_type !== "send_list") {
    return false;
  }
  return (step.step_config as SendButtonsStepConfig).wait_for_reply === true;
}

async function parkForReply(
  db: Db,
  step: AutomationStep,
  args: ExecuteArgs,
): Promise<void> {
  if (!args.contactId) {
    throw new Error(tErr("needsContact", { step: step.step_type }));
  }
  try {
    await db
      .update(automationPendingExecutions)
      .set({ status: "superseded" })
      .where(
        and(
          eq(automationPendingExecutions.accountId, args.automation.account_id),
          eq(automationPendingExecutions.contactId, args.contactId),
          eq(automationPendingExecutions.status, "awaiting_reply"),
        ),
      );

    await db.insert(automationPendingExecutions).values({
      automationId: args.automation.id,
      accountId: args.automation.account_id,
      userId: args.automation.user_id,
      contactId: args.contactId,
      logId: args.logId,
      parentStepId: args.parentStepId,
      branch: args.branch,
      nextStepPosition: step.position + 1,
      parkedStepId: step.id,
      context: args.context,
      runAt: new Date(Date.now() + REPLY_WAIT_MS),
      status: "awaiting_reply",
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(tErr("parkForReplyFailed", { message: msg }));
  }
}

async function runStep(
  db: Db,
  step: AutomationStep,
  args: ExecuteArgs,
): Promise<string> {
  switch (step.step_type) {
    case "send_message": {
      const cfg = step.step_config as SendMessageStepConfig;
      if (!args.contactId) {
        throw new Error(tErr("needsContact", { step: "send_message" }));
      }
      const text = interpolate(cfg.text, args);
      if (!text.trim()) throw new Error(tErr("emptyText"));
      const conversationId = await resolveConversationId(db, args);
      const { whatsapp_message_id } = await engineSendText({
        accountId: args.automation.account_id,
        userId: args.automation.user_id,
        conversationId,
        contactId: args.contactId,
        text,
        db,
      });
      return `sent via Meta (${whatsapp_message_id})`;
    }

    case "send_buttons":
    case "send_list": {
      const payload = step.step_config as
        | SendButtonsStepConfig
        | SendListStepConfig;
      if (!args.contactId) {
        throw new Error(tErr("needsContact", { step: step.step_type }));
      }
      const check = validateInteractivePayload(payload);
      if (!check.ok) throw new Error(check.error);
      const conversationId = await resolveConversationId(db, args);
      const { whatsapp_message_id } = await engineSendInteractive({
        accountId: args.automation.account_id,
        userId: args.automation.user_id,
        conversationId,
        contactId: args.contactId,
        payload,
        db,
      });
      return `interactive sent via Meta (${whatsapp_message_id})`;
    }

    case "send_template": {
      const cfg = step.step_config as SendTemplateStepConfig;
      if (!args.contactId) {
        throw new Error(tErr("needsContact", { step: "send_template" }));
      }
      if (!cfg.template_name) throw new Error(tErr("needsTemplateName"));
      const conversationId = await resolveConversationId(db, args);
      const params = cfg.variables
        ? Object.keys(cfg.variables)
            .sort((a, b) => {
              const na = Number(a);
              const nb = Number(b);
              const aNum = Number.isFinite(na);
              const bNum = Number.isFinite(nb);
              if (aNum && bNum) return na - nb;
              if (aNum) return -1;
              if (bNum) return 1;
              return a.localeCompare(b);
            })
            .map((k) => String(cfg.variables![k]))
        : [];
      const { whatsapp_message_id } = await engineSendTemplate({
        accountId: args.automation.account_id,
        userId: args.automation.user_id,
        conversationId,
        contactId: args.contactId,
        templateName: cfg.template_name,
        language: cfg.language,
        params,
        db,
      });
      return `template sent via Meta (${whatsapp_message_id})`;
    }

    case "add_tag": {
      const cfg = step.step_config as TagStepConfig;
      if (!args.contactId || !cfg.tag_id) {
        throw new Error(tErr("needsContactAndTag", { step: "add_tag" }));
      }
      const added = await addContactTagIfAbsentDb(db, {
        accountId: args.automation.account_id,
        contactId: args.contactId,
        tagId: cfg.tag_id,
      });
      if (!added) return `tag ${cfg.tag_id} already present`;

      const depth = getTagChainDepth(args.context);
      if (depth >= MAX_TAG_CHAIN_DEPTH) {
        console.warn("[automations] tag_added chain depth limit reached", {
          automationId: args.automation.id,
          contactId: args.contactId,
          tagId: cfg.tag_id,
          depth,
        });
        return `tag ${cfg.tag_id} added; tag_added dispatch skipped at depth ${depth}`;
      }

      await runAutomationsForTrigger(
        {
          accountId: args.automation.account_id,
          triggerType: "tag_added",
          contactId: args.contactId,
          context: {
            ...args.context,
            tag_id: cfg.tag_id,
            vars: {
              ...(args.context.vars ?? {}),
              _tag_chain_depth: depth + 1,
            },
          },
        },
        db,
      );
      return `tag ${cfg.tag_id} added and tag_added dispatched`;
    }

    case "remove_tag": {
      const cfg = step.step_config as TagStepConfig;
      if (!args.contactId || !cfg.tag_id) {
        throw new Error(tErr("needsContactAndTag", { step: "remove_tag" }));
      }
      try {
        await db
          .delete(contactTags)
          .where(
            and(
              eq(contactTags.contactId, args.contactId),
              eq(contactTags.tagId, cfg.tag_id),
            ),
          );
      } catch (err) {
        if (!isInvalidUuidError(err)) throw err;
      }
      return `tag ${cfg.tag_id} removed`;
    }

    case "assign_conversation": {
      const cfg = step.step_config as AssignConversationStepConfig;
      if (!args.contactId) {
        throw new Error(tErr("needsContact", { step: "assign_conversation" }));
      }
      let agentId = cfg.agent_id;
      if (cfg.mode === "round_robin") {
        const [member] = await db
          .select({ userId: profiles.userId })
          .from(profiles)
          .where(eq(profiles.accountId, args.automation.account_id))
          .limit(1);
        agentId = member?.userId;
      }
      if (!agentId) return "no agent resolved";

      if (args.context.conversation_id) {
        await assignConversation(db, {
          accountId: args.automation.account_id,
          conversationId: args.context.conversation_id,
          assigneeUserId: agentId,
        });
      } else {
        const convRows = await db
          .select({ id: conversations.id })
          .from(conversations)
          .where(
            and(
              eq(conversations.accountId, args.automation.account_id),
              eq(conversations.contactId, args.contactId),
            ),
          );
        for (const conv of convRows) {
          await assignConversation(db, {
            accountId: args.automation.account_id,
            conversationId: conv.id,
            assigneeUserId: agentId,
          });
        }
      }
      return `assigned to ${agentId}`;
    }

    case "update_contact_field": {
      const cfg = step.step_config as UpdateContactFieldStepConfig;
      if (!args.contactId) {
        throw new Error(tErr("needsContact", { step: "update_contact_field" }));
      }
      const value = interpolate(cfg.value, args);

      if (cfg.field.startsWith("custom:")) {
        const customFieldId = cfg.field.slice("custom:".length);
        let field: { id: string } | undefined;
        if (customFieldId) {
          try {
            [field] = await db
              .select({ id: customFields.id })
              .from(customFields)
              .where(
                and(
                  eq(customFields.id, customFieldId),
                  eq(customFields.accountId, args.automation.account_id),
                ),
              )
              .limit(1);
          } catch (err) {
            if (!isInvalidUuidError(err)) throw err;
          }
        }
        if (!field) {
          return `field ${cfg.field} not writable from automations`;
        }

        await db
          .insert(contactCustomValues)
          .values({
            contactId: args.contactId,
            customFieldId,
            value,
          })
          .onConflictDoUpdate({
            target: [
              contactCustomValues.contactId,
              contactCustomValues.customFieldId,
            ],
            set: { value },
          });
        return "custom field updated";
      }

      if (
        cfg.field !== "name" &&
        cfg.field !== "email" &&
        cfg.field !== "company"
      ) {
        return `field ${cfg.field} not writable from automations`;
      }

      const patch: Partial<typeof contacts.$inferInsert> = {
        updatedAt: new Date(),
      };
      if (cfg.field === "name") patch.name = value;
      else if (cfg.field === "email") patch.email = value;
      else if (cfg.field === "company") patch.company = value;

      await db
        .update(contacts)
        .set(patch)
        .where(
          and(
            eq(contacts.id, args.contactId),
            eq(contacts.accountId, args.automation.account_id),
          ),
        );
      return `${cfg.field} updated`;
    }

    case "create_deal": {
      const cfg = step.step_config as CreateDealStepConfig;
      if (!cfg.pipeline_id || !cfg.stage_id) {
        throw new Error(tErr("needsPipelineStage"));
      }
      const [acct] = await db
        .select({ defaultCurrency: accounts.defaultCurrency })
        .from(accounts)
        .where(eq(accounts.id, args.automation.account_id))
        .limit(1);

      await db.insert(deals).values({
        accountId: args.automation.account_id,
        userId: args.automation.user_id,
        pipelineId: cfg.pipeline_id,
        stageId: cfg.stage_id,
        contactId: args.contactId,
        title: interpolate(cfg.title, args),
        value: String(cfg.value ?? 0),
        currency: acct?.defaultCurrency ?? "USD",
        status: "open",
      });
      return "deal created";
    }

    case "send_webhook": {
      const cfg = step.step_config as SendWebhookStepConfig;
      if (!cfg.url) throw new Error(tErr("needsUrl"));
      if (!(await isDeliverableUrl(cfg.url))) {
        throw new Error(tErr("destinationNotAllowed"));
      }
      const body = cfg.body_template
        ? interpolate(cfg.body_template, args)
        : JSON.stringify(args.context);
      const res = await fetch(cfg.url, {
        method: "POST",
        headers: { "content-type": "application/json", ...(cfg.headers ?? {}) },
        body,
        redirect: "manual",
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        throw new Error(tErr("webhookStatus", { status: String(res.status) }));
      }
      return `webhook ${res.status}`;
    }

    case "close_conversation": {
      if (!args.contactId) {
        throw new Error(tErr("needsContact", { step: "close_conversation" }));
      }
      const now = new Date();
      const whereClause = args.context.conversation_id
        ? and(
            eq(conversations.accountId, args.automation.account_id),
            eq(conversations.id, args.context.conversation_id),
          )
        : and(
            eq(conversations.accountId, args.automation.account_id),
            eq(conversations.contactId, args.contactId),
          );

      const updated = await db
        .update(conversations)
        .set({ status: "closed", closedAt: now, updatedAt: now })
        .where(whereClause)
        .returning();

      for (const conv of updated) {
        publishRealtimeEvent(args.automation.account_id, {
          table: "conversations",
          eventType: "UPDATE",
          new: serializeConversationRealtime(conv),
          old: { id: conv.id },
        });
      }
      return "conversation closed";
    }

    default:
      return `unknown step: ${step.step_type}`;
  }
}

// ------------------------------------------------------------
// Helpers
// ------------------------------------------------------------

async function addContactTagIfAbsentDb(
  db: Db,
  input: { accountId: string; contactId: string; tagId: string },
): Promise<boolean> {
  let contact: { id: string } | undefined;
  let tag: { id: string } | undefined;
  try {
    [[contact], [tag]] = await Promise.all([
      db
        .select({ id: contacts.id })
        .from(contacts)
        .where(
          and(
            eq(contacts.id, input.contactId),
            eq(contacts.accountId, input.accountId),
          ),
        )
        .limit(1),
      db
        .select({ id: tags.id })
        .from(tags)
        .where(
          and(eq(tags.id, input.tagId), eq(tags.accountId, input.accountId)),
        )
        .limit(1),
    ]);
  } catch (err) {
    if (isInvalidUuidError(err)) {
      throw new Error(tErr("needsContactAndTag", { step: "add_tag" }));
    }
    throw err;
  }

  if (!contact || !tag) {
    throw new Error(tErr("needsContactAndTag", { step: "add_tag" }));
  }

  const inserted = await db
    .insert(contactTags)
    .values({ contactId: input.contactId, tagId: input.tagId })
    .onConflictDoNothing()
    .returning({ id: contactTags.id });

  return inserted.length > 0;
}

async function resolveConversationId(
  db: Db,
  args: ExecuteArgs,
): Promise<string> {
  const fromCtx = args.context.conversation_id;
  if (fromCtx) {
    let data: { id: string } | undefined;
    try {
      [data] = await db
        .select({ id: conversations.id })
        .from(conversations)
        .where(
          and(
            eq(conversations.id, fromCtx),
            eq(conversations.accountId, args.automation.account_id),
          ),
        )
        .limit(1);
    } catch (err) {
      if (!isInvalidUuidError(err)) throw err;
    }
    if (!data?.id) throw new Error(tErr("conversationNotInAccount"));
    return data.id;
  }
  if (!args.contactId) throw new Error(tErr("noContactForConversation"));

  const rows = await db
    .select({ id: conversations.id })
    .from(conversations)
    .where(
      and(
        eq(conversations.accountId, args.automation.account_id),
        eq(conversations.contactId, args.contactId),
      ),
    )
    .orderBy(desc(conversations.lastMessageAt))
    .limit(1);

  const resolvedId = rows[0]?.id;
  if (!resolvedId) {
    throw new Error(
      tErr(
        args.triggerEvent === "tag_added"
          ? "tagAddedNoConversation"
          : "noConversation",
      ),
    );
  }
  return resolvedId;
}

const WORD_CHAR = "[\\p{L}\\p{N}_]";

export function matchesWholeWord(
  text: string,
  keyword: string,
  caseSensitive = false,
): boolean {
  if (!keyword) return false;
  const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(
    `(?<!${WORD_CHAR})${escaped}(?!${WORD_CHAR})`,
    caseSensitive ? "u" : "iu",
  );
  return pattern.test(text);
}

export function triggerMatches(
  automation: Automation,
  ctx: AutomationContext | undefined,
): boolean {
  if (automation.trigger_type === "keyword_match") {
    const cfg = automation.trigger_config as KeywordMatchTriggerConfig;
    if (!cfg?.keywords || cfg.keywords.length === 0) return false;
    const text = (ctx?.message_text ?? "").toString();
    if (!text) return false;
    if (cfg.match_type === "word") {
      return cfg.keywords.some((raw) =>
        matchesWholeWord(text, raw, cfg.case_sensitive),
      );
    }
    const haystack = cfg.case_sensitive ? text : text.toLowerCase();
    return cfg.keywords.some((raw) => {
      const k = cfg.case_sensitive ? raw : raw.toLowerCase();
      return cfg.match_type === "exact" ? haystack === k : haystack.includes(k);
    });
  }

  if (automation.trigger_type === "interactive_reply") {
    const cfg = automation.trigger_config as InteractiveReplyTriggerConfig;
    const replyId = ctx?.interactive_reply_id;
    if (
      !replyId ||
      !Array.isArray(cfg?.reply_ids) ||
      cfg.reply_ids.length === 0
    ) {
      return false;
    }
    return cfg.reply_ids.includes(replyId);
  }

  if (automation.trigger_type === "tag_added") {
    const cfg = automation.trigger_config as TagTriggerConfig;
    const tagId = ctx?.tag_id;
    return Boolean(tagId && cfg?.tag_id && cfg.tag_id === tagId);
  }

  return true;
}

async function evaluateCondition(
  db: Db,
  cfg: ConditionStepConfig,
  args: ExecuteArgs,
): Promise<boolean> {
  switch (cfg.subject) {
    case "tag_presence": {
      if (!args.contactId || !cfg.operand) return false;
      try {
        const rows = await db
          .select({ id: contactTags.id })
          .from(contactTags)
          .where(
            and(
              eq(contactTags.contactId, args.contactId),
              eq(contactTags.tagId, cfg.operand),
            ),
          )
          .limit(1);
        return rows.length > 0;
      } catch (err) {
        if (isInvalidUuidError(err)) return false;
        throw err;
      }
    }
    case "contact_field": {
      if (!args.contactId || !cfg.operand || !(cfg.value ?? "").trim()) {
        return false;
      }
      let contact:
        | {
            name: string | null;
            email: string | null;
            phone: string;
            company: string | null;
          }
        | undefined;
      try {
        [contact] = await db
          .select({
            name: contacts.name,
            email: contacts.email,
            phone: contacts.phone,
            company: contacts.company,
          })
          .from(contacts)
          .where(
            and(
              eq(contacts.id, args.contactId),
              eq(contacts.accountId, args.automation.account_id),
            ),
          )
          .limit(1);
      } catch (err) {
        if (isInvalidUuidError(err)) return false;
        throw err;
      }
      if (!contact) return false;
      const fieldMap: Record<string, string | null> = {
        name: contact.name,
        email: contact.email,
        phone: contact.phone,
        company: contact.company,
      };
      const v = fieldMap[cfg.operand];
      return v != null && String(v) === String(cfg.value);
    }
    case "message_content": {
      const needle = (cfg.value ?? "").trim().toLowerCase();
      if (!needle) return false;
      const text = (args.context.message_text ?? "").toString();
      return text.toLowerCase().includes(needle);
    }
    case "time_of_day":
      return isWithinTimeWindow(cfg.operand, new Date(), cfg.timezone);
    default:
      return false;
  }
}

function waitMs(cfg: WaitStepConfig): number {
  const unitMs =
    cfg.unit === "days"
      ? 86_400_000
      : cfg.unit === "hours"
        ? 3_600_000
        : 60_000;
  return Math.max(1_000, cfg.amount * unitMs);
}

function interpolate(s: string, args: ExecuteArgs): string {
  return s.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, key) => {
    const [ns, prop] = String(key).split(".");
    if (ns === "message" && prop === "text") {
      return String(args.context.message_text ?? "");
    }
    if (ns === "vars" && prop) return String(args.context.vars?.[prop] ?? "");
    return "";
  });
}

async function appendResults(
  db: Db,
  logId: string | null,
  newItems: AutomationLogStepResult[],
  status: "success" | "partial" | "failed" | null,
  errorMessage: string | null,
) {
  if (!logId) return;
  const [existing] = await db
    .select({
      stepsExecuted: automationLogs.stepsExecuted,
      status: automationLogs.status,
    })
    .from(automationLogs)
    .where(eq(automationLogs.id, logId))
    .limit(1);

  const merged = [
    ...((existing?.stepsExecuted as AutomationLogStepResult[] | undefined) ??
      []),
    ...newItems,
  ];
  const update: Partial<typeof automationLogs.$inferInsert> = {
    stepsExecuted: merged,
  };
  if (status !== null) {
    update.status = status;
  }
  if (errorMessage) update.errorMessage = errorMessage;
  await db
    .update(automationLogs)
    .set(update)
    .where(eq(automationLogs.id, logId));
}

async function finalizeLog(
  db: Db,
  logId: string | null,
  status: "success" | "partial" | "failed",
  errorMessage: string | null,
) {
  if (!logId) return;
  await db
    .update(automationLogs)
    .set({ status, errorMessage })
    .where(eq(automationLogs.id, logId));
}

async function setLogStatus(
  db: Db,
  logId: string | null,
  status: "success" | "partial" | "failed",
) {
  if (!logId) return;
  await db
    .update(automationLogs)
    .set({ status })
    .where(eq(automationLogs.id, logId));
}

async function setLogError(
  db: Db,
  logId: string | null,
  errorMessage: string,
) {
  if (!logId) return;
  await db
    .update(automationLogs)
    .set({ errorMessage })
    .where(eq(automationLogs.id, logId));
}

async function markPending(
  db: Db,
  id: string,
  status: "done" | "failed" | "expired",
) {
  await db
    .update(automationPendingExecutions)
    .set({ status })
    .where(eq(automationPendingExecutions.id, id));
}
