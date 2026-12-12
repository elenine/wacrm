import { and, eq, sql } from "drizzle-orm";
import type { Db } from "@/db";
import { whatsappNumberSettings } from "@/db/schema";
import { nextNumberColor } from "@/lib/numbers/colors";

/** Create the settings row for a new number, with the next free colour. */
export async function ensureNumberSettings(
  db: Db,
  accountId: string,
  configId: string,
): Promise<void> {
  const used = await db
    .select({ color: whatsappNumberSettings.color })
    .from(whatsappNumberSettings)
    .where(eq(whatsappNumberSettings.accountId, accountId));
  await db
    .insert(whatsappNumberSettings)
    .values({
      whatsappConfigId: configId,
      accountId,
      color: nextNumberColor(used.map((u) => u.color)),
    })
    .onConflictDoNothing();
}

/**
 * Remove a number from every flow / automation "Runs on" list before the
 * number is deleted. Rows left without any number are paused (draft /
 * inactive) instead of silently becoming workspace-wide.
 */
export async function detachNumberFromRunsOn(
  db: Db,
  accountId: string,
  configId: string,
): Promise<void> {
  await db.execute(sql`
    UPDATE flows
    SET whatsapp_config_ids = array_remove(whatsapp_config_ids, ${configId}::uuid),
        status = CASE
          WHEN NOT applies_to_all_numbers
            AND cardinality(array_remove(whatsapp_config_ids, ${configId}::uuid)) = 0
            AND status = 'active'
          THEN 'draft' ELSE status END
    WHERE account_id = ${accountId}::uuid
      AND ${configId}::uuid = ANY(whatsapp_config_ids)
  `);
  await db.execute(sql`
    UPDATE automations
    SET whatsapp_config_ids = array_remove(whatsapp_config_ids, ${configId}::uuid),
        is_active = CASE
          WHEN NOT applies_to_all_numbers
            AND cardinality(array_remove(whatsapp_config_ids, ${configId}::uuid)) = 0
          THEN false ELSE is_active END
    WHERE account_id = ${accountId}::uuid
      AND ${configId}::uuid = ANY(whatsapp_config_ids)
  `);
}

/** Set a number's "settings" row id helper for admin-created rows. */
export async function touchNumberSettings(
  db: Db,
  accountId: string,
  configId: string,
): Promise<void> {
  await db
    .update(whatsappNumberSettings)
    .set({ updatedAt: sql`NOW()` })
    .where(
      and(
        eq(whatsappNumberSettings.whatsappConfigId, configId),
        eq(whatsappNumberSettings.accountId, accountId),
      ),
    );
}
