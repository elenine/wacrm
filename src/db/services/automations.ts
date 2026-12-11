import { eq, sql } from "drizzle-orm";
import type { Db } from "@/db";
import { automations } from "@/db/schema";

export async function incrementAutomationExecutionCount(
  db: Db,
  automationId: string,
): Promise<void> {
  await db
    .update(automations)
    .set({
      executionCount: sql`${automations.executionCount} + 1`,
      lastExecutedAt: sql`NOW()`,
    })
    .where(eq(automations.id, automationId));
}
