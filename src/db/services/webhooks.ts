import { eq, sql } from "drizzle-orm";
import type { Db } from "@/db";
import { webhookEndpoints } from "@/db/schema";

export async function recordWebhookFailure(
  db: Db,
  endpointId: string,
  maxFailures: number,
): Promise<void> {
  await db
    .update(webhookEndpoints)
    .set({
      failureCount: sql`${webhookEndpoints.failureCount} + 1`,
      isActive: sql`CASE WHEN ${webhookEndpoints.failureCount} + 1 >= ${maxFailures} THEN false ELSE ${webhookEndpoints.isActive} END`,
    })
    .where(eq(webhookEndpoints.id, endpointId));
}
