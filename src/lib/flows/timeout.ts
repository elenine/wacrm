import { and, eq } from "drizzle-orm";
import type { Db } from "@/db";
import { flowRunEvents, flowRuns } from "@/db/schema";
import { resolveFallbackPolicy } from "./fallback";

const MS_PER_HOUR = 1000 * 60 * 60;

export interface RunTimeoutCheck {
  timedOut: boolean;
  ageHours: number;
  policyHours: number;
}

export function checkRunTimeout(
  lastAdvancedAt: string,
  fallbackPolicy: unknown,
  now: Date,
): RunTimeoutCheck {
  const policyHours = resolveFallbackPolicy(fallbackPolicy).on_timeout_hours;
  const lastAdvancedMs = new Date(lastAdvancedAt).getTime();
  const ageHours = Number.isFinite(lastAdvancedMs)
    ? (now.getTime() - lastAdvancedMs) / MS_PER_HOUR
    : 0;
  return { timedOut: ageHours >= policyHours, ageHours, policyHours };
}

export async function markRunTimedOut(
  db: Db,
  runId: string,
  check: RunTimeoutCheck,
  reason: string,
  now: Date,
): Promise<boolean> {
  const updated = await db
    .update(flowRuns)
    .set({
      status: "timed_out",
      endedAt: now,
      endReason: reason,
    })
    .where(and(eq(flowRuns.id, runId), eq(flowRuns.status, "active")))
    .returning({ id: flowRuns.id });

  if (updated.length === 0) return false;

  await db.insert(flowRunEvents).values({
    flowRunId: runId,
    eventType: "timeout",
    payload: {
      age_hours: Math.round(check.ageHours * 10) / 10,
      policy_hours: check.policyHours,
    },
  });
  return true;
}
