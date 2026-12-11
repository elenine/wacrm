import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import type { Db } from '@/db';
import { webhookEndpoints } from '@/db/schema';
import { recordWebhookFailure } from '@/db/services/webhooks';
import { decrypt } from '@/lib/whatsapp/encryption';
import { buildSignatureHeader } from '@/lib/webhooks/sign';
import { isDeliverableUrl } from '@/lib/webhooks/ssrf';
import type { WebhookEvent } from '@/lib/webhooks/events';

/** Per-endpoint HTTP timeout. Kept short — this runs in background. */
export const DELIVERY_TIMEOUT_MS = 5000;

/** Auto-disable an endpoint after this many consecutive failures. */
export const MAX_CONSECUTIVE_FAILURES = 15;

interface EndpointRow {
  id: string;
  url: string;
  secret: string;
}

/**
 * Deliver `event` (+ `data`) to every active endpoint of `accountId`
 * subscribed to it. Never throws.
 */
export async function dispatchWebhookEvent(
  db: Db,
  accountId: string,
  event: WebhookEvent,
  data: unknown,
): Promise<void> {
  try {
    const rows = await db
      .select({
        id: webhookEndpoints.id,
        url: webhookEndpoints.url,
        secret: webhookEndpoints.secret,
      })
      .from(webhookEndpoints)
      .where(
        and(
          eq(webhookEndpoints.accountId, accountId),
          eq(webhookEndpoints.isActive, true),
          sql`${event} = ANY(${webhookEndpoints.events})`,
        ),
      );

    if (!rows || rows.length === 0) return;

    const payload = JSON.stringify({
      id: randomUUID(),
      event,
      occurred_at: new Date().toISOString(),
      account_id: accountId,
      data,
    });
    const tsSeconds = Math.floor(Date.now() / 1000);

    await Promise.allSettled(
      rows.map((row) => deliverOne(db, row, event, payload, tsSeconds)),
    );
  } catch (err) {
    console.error('[webhooks] dispatch failed:', err);
  }
}

async function deliverOne(
  db: Db,
  row: EndpointRow,
  event: WebhookEvent,
  payload: string,
  tsSeconds: number,
): Promise<void> {
  if (!(await isDeliverableUrl(row.url))) {
    console.warn('[webhooks] refusing non-public delivery target for', row.id);
    await recordFailure(db, row);
    return;
  }

  let secret: string;
  try {
    secret = decrypt(row.secret);
  } catch (err) {
    console.error('[webhooks] secret decrypt failed for', row.id, err);
    await recordFailure(db, row);
    return;
  }

  try {
    const res = await fetch(row.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Wacrm-Event': event,
        'X-Wacrm-Webhook-Id': row.id,
        'X-Wacrm-Signature': buildSignatureHeader(payload, secret, tsSeconds),
      },
      body: payload,
      redirect: 'manual',
      signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`endpoint responded ${res.status}`);

    await db
      .update(webhookEndpoints)
      .set({ failureCount: 0, lastDeliveryAt: new Date() })
      .where(eq(webhookEndpoints.id, row.id));
  } catch (err) {
    console.warn(
      `[webhooks] delivery to ${row.id} failed:`,
      err instanceof Error ? err.message : err,
    );
    await recordFailure(db, row);
  }
}

async function recordFailure(db: Db, row: EndpointRow): Promise<void> {
  try {
    await recordWebhookFailure(db, row.id, MAX_CONSECUTIVE_FAILURES);
  } catch (error) {
    console.error('[webhooks] record_webhook_failure failed for', row.id, error);
  }
}
