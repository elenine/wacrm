import { and, asc, eq, lte } from "drizzle-orm";
import { getDb } from "@/db";
import { automationPendingExecutions } from "@/db/schema";
import { listTimedOutFlowRuns } from "@/db/services/flows";
import {
  claimPendingExecution,
  expireAwaitingReplies,
  requeueStalledExecutions,
  resumePendingExecution,
  type AutomationContext,
} from "@/lib/automations/engine";
import { checkRunTimeout, markRunTimedOut } from "@/lib/flows/timeout";

const TIMEOUT_SWEEP_PAGE_SIZE = 500;
const TIMEOUT_SWEEP_MAX_PAGES = 20;

export async function runAutomationsCron(): Promise<{
  processed: number;
  expired: number;
  requeued: number;
}> {
  const db = getDb();
  const now = new Date();

  const expired = await expireAwaitingReplies(now, db);
  const requeued = await requeueStalledExecutions(now, db);

  const due = await db
    .select()
    .from(automationPendingExecutions)
    .where(
      and(
        eq(automationPendingExecutions.status, "pending"),
        lte(automationPendingExecutions.runAt, now),
      ),
    )
    .orderBy(asc(automationPendingExecutions.runAt))
    .limit(50);

  if (due.length === 0) {
    return { processed: 0, expired, requeued };
  }

  let processed = 0;
  for (const row of due) {
    if (!(await claimPendingExecution(row.id, now, db))) continue;

    await resumePendingExecution(
      {
        id: row.id,
        automation_id: row.automationId,
        account_id: row.accountId,
        user_id: row.userId,
        contact_id: row.contactId ?? null,
        log_id: row.logId ?? null,
        parent_step_id: row.parentStepId ?? null,
        branch: (row.branch as "yes" | "no" | null) ?? null,
        next_step_position: row.nextStepPosition,
        parked_step_id: row.parkedStepId ?? null,
        context: (row.context as AutomationContext | null) ?? {},
      },
      db,
    );
    processed++;
  }

  return { processed, expired, requeued };
}

export async function runFlowsCron(): Promise<{ swept: number }> {
  const db = getDb();
  const now = new Date();

  let swept = 0;
  for (let page = 0; page < TIMEOUT_SWEEP_MAX_PAGES; page += 1) {
    const rows = await listTimedOutFlowRuns(db, now, TIMEOUT_SWEEP_PAGE_SIZE);
    let sweptThisPage = 0;
    for (const r of rows) {
      const check = checkRunTimeout(r.last_advanced_at, r.fallback_policy, now);
      if (!check.timedOut) continue;
      if (await markRunTimedOut(db, r.id, check, "stale_sweep", now)) {
        sweptThisPage += 1;
      }
    }
    swept += sweptThisPage;

    if (rows.length < TIMEOUT_SWEEP_PAGE_SIZE || sweptThisPage === 0) break;
  }

  return { swept };
}
