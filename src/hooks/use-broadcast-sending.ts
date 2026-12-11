import { useState } from 'react';
import { apiFetch } from '@/lib/api-client';
import { useAuth } from '@/hooks/use-auth';
import {
  BATCH_SEND_ATTEMPTS,
  batchRetryDelayMs,
} from '@/lib/broadcast-retry';
import {
  resolveAudienceContacts,
  type AudienceConfig,
} from '@/lib/broadcast-audience';
import {
  acquireWizardDeliveryLease,
  renewWizardDeliveryLease,
  type DeliveryLeaseResult,
} from '@/lib/whatsapp/broadcast-delivery-lease';
import type {
  Broadcast,
  BroadcastRecipient,
  Contact,
  MessageTemplate,
} from '@/types';
import { getT } from '@/lib/i18n/translate';

export type {
  AudienceConfig,
  CustomFieldFilter,
  CustomFieldOperator,
} from '@/lib/broadcast-audience';

/**
 * Variable mapping — each template placeholder (by key, usually "1",
 * "2", …) is resolved at send time. `field` maps to a built-in contact
 * field (name/phone/email/company); `custom_field` maps to a
 * contact_custom_values.value row keyed by the custom_fields.id stored
 * in `value`.
 */
export type VariableMapping =
  | { type: 'static'; value: string }
  | { type: 'field'; value: string }
  | { type: 'custom_field'; value: string };

interface BroadcastPayload {
  name: string;
  template: MessageTemplate;
  whatsappConfigId?: string | null;
  audience: AudienceConfig;
  variables: Record<string, VariableMapping>;
  /**
   * Media URL for an IMAGE/VIDEO/DOCUMENT header. Required at send
   * time for media-header templates — Meta rejects the send without
   * it. Passed through as `messageParams.headerMediaUrl`; the builder
   * falls back to the template's stored URL only when this is empty.
   */
  headerMediaUrl?: string;
}

export type BroadcastSendInterruption = 'lease_lost' | 'lease_error';

export interface BroadcastSendOutcome {
  broadcastId: string;
  interruption: BroadcastSendInterruption | null;
}

interface UseBroadcastSendingReturn {
  createAndSendBroadcast: (payload: BroadcastPayload) => Promise<BroadcastSendOutcome>;
  isProcessing: boolean;
  progress: number;
}

/**
 * Meta rate-limit buffer. 10 per batch + 1 s pause matches the spec
 * and keeps us comfortably under Meta's per-phone-number messaging
 * rate so a large broadcast never trips the upstream limiter.
 *
 * Note this shape when touching `RATE_LIMITS.broadcast`: a campaign is
 * many calls to `/api/whatsapp/broadcast`, not one. A 1 000-recipient
 * send is ~100 calls over several minutes, and a bucket sized for
 * "one call per campaign" throttles most of it away (issue #472).
 */
const SEND_BATCH_SIZE = 10;
const SEND_BATCH_DELAY_MS = 1000;

/** `broadcast_recipients` inserts are independent of the send rate. */
const INSERT_BATCH_SIZE = 200;

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class DeliveryLeaseInterrupted extends Error {
  constructor(readonly interruption: BroadcastSendInterruption) {
    super(interruption);
  }
}

function heldLeaseOrThrow(result: DeliveryLeaseResult): string {
  if (result.status === 'held') return result.lease;
  if (result.status === 'error') {
    console.error('[broadcast] delivery lease renewal failed:', result.message);
  }
  throw new DeliveryLeaseInterrupted(
    result.status === 'lost' ? 'lease_lost' : 'lease_error',
  );
}

interface BroadcastApiResult {
  phone: string;
  status: 'sent' | 'failed';
  whatsapp_message_id?: string;
  error?: string;
}

interface RecipientUpdateItem {
  id: string;
  status: 'sent' | 'failed';
  sent_at?: string;
  whatsapp_message_id?: string | null;
  error_message?: string | null;
}

/** contactId → (customFieldId → value). */
type CustomValueIndex = Map<string, Map<string, string>>;

/**
 * Per-contact resolution of custom-field placeholders. Static and
 * built-in-field mappings resolve synchronously; custom fields read
 * from a pre-built index to avoid N+1 queries during the send loop.
 */
export function resolveVariables(
  variables: Record<string, VariableMapping>,
  contact: Contact,
  customValues?: Map<string, string>,
): string[] {
  // Keys are typically "1","2",... — numeric-aware sort keeps
  // {{1}} before {{10}}.
  const keys = Object.keys(variables).sort((a, b) => {
    const an = Number(a);
    const bn = Number(b);
    if (Number.isFinite(an) && Number.isFinite(bn)) return an - bn;
    return a.localeCompare(b);
  });

  return keys.map((key) => {
    const v = variables[key];
    if (v.type === 'static') return v.value;

    if (v.type === 'field') {
      const fieldMap: Record<string, string | undefined> = {
        name: contact.name,
        phone: contact.phone,
        email: contact.email,
        company: contact.company,
      };
      return fieldMap[v.value] ?? '';
    }

    // custom_field
    return customValues?.get(v.value) ?? '';
  });
}

function buildCustomValueIndexFromMap(
  raw: Record<string, Record<string, string>>,
): CustomValueIndex {
  const index: CustomValueIndex = new Map();
  for (const [contactId, fields] of Object.entries(raw)) {
    const bucket = new Map<string, string>();
    for (const [fieldId, val] of Object.entries(fields)) {
      bucket.set(fieldId, val ?? '');
    }
    index.set(contactId, bucket);
  }
  return index;
}

async function fetchCustomValueIndex(
  contactIds: string[],
): Promise<CustomValueIndex> {
  const index: CustomValueIndex = new Map();
  const CHUNK_SIZE = 100;
  for (let i = 0; i < contactIds.length; i += CHUNK_SIZE) {
    const slice = contactIds.slice(i, i + CHUNK_SIZE);
    const res = await apiFetch<{
      values: Array<{
        contact_id: string;
        custom_field_id: string;
        value: string | null;
      }>;
    }>(`/api/custom-values?contactIds=${encodeURIComponent(slice.join(','))}`);
    for (const row of res.values ?? []) {
      const bucket = index.get(row.contact_id) ?? new Map<string, string>();
      bucket.set(row.custom_field_id, row.value ?? '');
      index.set(row.contact_id, bucket);
    }
  }
  return index;
}

export function useBroadcastSending(): UseBroadcastSendingReturn {
  const t = getT('Broadcasts.sending');
  const { user, accountId } = useAuth();
  const [isProcessing, setIsProcessing] = useState(false);
  const [progress, setProgress] = useState(0);

  async function createAndSendBroadcast(
    payload: BroadcastPayload,
  ): Promise<BroadcastSendOutcome> {
    setIsProcessing(true);
    setProgress(0);

    try {
      // ── Step 0: Verify authenticated account ──────────────────────
      if (!user) {
        throw new Error(t('notSignedIn'));
      }
      if (!accountId) {
        throw new Error(t('notLinkedToAccount'));
      }

      // ── Step 1: Resolve audience contacts ─────────────────────────
      setProgress(5);
      const resolved = await resolveAudienceContacts(payload.audience);
      const contacts = resolved.contacts ?? [];

      if (contacts.length === 0) {
        throw new Error(t('noContactsForAudience'));
      }

      // ── Step 2: Create broadcast row ──────────────────────────────
      setProgress(10);
      let broadcast: Broadcast;
      try {
        const created = await apiFetch<{ broadcast: Broadcast }>(
          '/api/broadcasts',
          {
            method: 'POST',
            body: JSON.stringify({
              ...(payload.whatsappConfigId
                ? { whatsapp_config_id: payload.whatsappConfigId }
                : {}),
              name: payload.name,
              template_name: payload.template.name,
              template_language: payload.template.language ?? 'en_US',
              template_variables: payload.variables,
              audience_filter: {
                type: payload.audience.type,
                tagIds: payload.audience.tagIds,
                customField: payload.audience.customField,
                excludeTagIds: payload.audience.excludeTagIds,
              },
              status: 'sending',
              total_recipients: contacts.length,
            }),
          },
        );
        broadcast = created.broadcast;
      } catch (err) {
        throw new Error(
          t('createBroadcastFailed', {
            error: err instanceof Error ? err.message : t('unknownErrorLower'),
          }),
        );
      }

      // ── Step 3: Insert recipient rows ─────────────────────────────
      setProgress(20);
      const customValueIndex = resolved.customValues
        ? buildCustomValueIndexFromMap(resolved.customValues)
        : await fetchCustomValueIndex(contacts.map((c) => c.id));

      const paramsByContact = new Map(
        contacts.map((contact) => [
          contact.id,
          resolveVariables(
            payload.variables,
            contact,
            customValueIndex.get(contact.id),
          ),
        ]),
      );
      const recipientRows = contacts.map((contact) => ({
        contact_id: contact.id,
        status: 'pending' as const,
        template_params: paramsByContact.get(contact.id) ?? [],
      }));

      const recipients: BroadcastRecipient[] = [];
      for (let i = 0; i < recipientRows.length; i += INSERT_BATCH_SIZE) {
        const batch = recipientRows.slice(i, i + INSERT_BATCH_SIZE);
        try {
          const inserted = await apiFetch<{ recipients: BroadcastRecipient[] }>(
            `/api/broadcasts/${encodeURIComponent(broadcast.id)}/recipients`,
            {
              method: 'POST',
              body: JSON.stringify({ recipients: batch }),
            },
          );
          recipients.push(...(inserted.recipients ?? []));
        } catch (err) {
          await apiFetch(
            `/api/broadcasts/${encodeURIComponent(broadcast.id)}`,
            {
              method: 'PATCH',
              body: JSON.stringify({
                status: 'failed',
                delivery_lease_until: null,
              }),
            },
          ).catch(() => {});
          throw new Error(
            t('insertRecipientBatchFailed', {
              batch: i / INSERT_BATCH_SIZE + 1,
              error: err instanceof Error ? err.message : t('unknownErrorLower'),
            }),
          );
        }
      }

      // ── Step 4: Send in batches under a delivery lease ────────────
      setProgress(30);
      let failedCount = 0;
      const totalRecipients = recipients.length;

      const headerType = payload.template.header_type;
      const isMediaHeader =
        headerType === 'image' ||
        headerType === 'video' ||
        headerType === 'document';
      const headerMediaUrl = payload.headerMediaUrl?.trim();
      const messageParams =
        isMediaHeader && headerMediaUrl ? { headerMediaUrl } : undefined;

      let heldLease: string | null = null;
      const keepDeliveryLease = async () => {
        heldLease = heldLeaseOrThrow(
          heldLease === null
            ? await acquireWizardDeliveryLease(broadcast.id)
            : await renewWizardDeliveryLease(broadcast.id, heldLease),
        );
      };
      let interruption: BroadcastSendInterruption | null = null;

      for (let i = 0; i < recipients.length; i += SEND_BATCH_SIZE) {
        const batch = recipients.slice(i, i + SEND_BATCH_SIZE);

        const apiRecipients = batch
          .filter((r) => r.contact?.phone)
          .map((r) => ({
            phone: r.contact!.phone as string,
            params: Array.isArray(r.template_params) ? r.template_params : [],
            ...(messageParams ? { messageParams } : {}),
          }));

        if (apiRecipients.length === 0) continue;

        try {
          await keepDeliveryLease();
        } catch (err) {
          if (!(err instanceof DeliveryLeaseInterrupted)) throw err;
          interruption = err.interruption;
          break;
        }

        const updates: RecipientUpdateItem[] = [];

        try {
          let data: { error?: string; results?: BroadcastApiResult[] } = {};
          for (let attempt = 1; ; attempt++) {
            const res = await fetch('/api/whatsapp/broadcast', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              credentials: 'same-origin',
              body: JSON.stringify({
                recipients: apiRecipients,
                ...(payload.whatsappConfigId
                  ? { whatsapp_config_id: payload.whatsappConfigId }
                  : {}),
                template_name: payload.template.name,
                template_language: payload.template.language ?? 'en_US',
              }),
            });

            data = await res.json();
            if (res.ok) break;

            const retryIn =
              attempt < BATCH_SEND_ATTEMPTS
                ? batchRetryDelayMs(res.status, res.headers.get('Retry-After'))
                : null;
            if (retryIn === null) {
              throw new Error(data.error || t('apiRequestFailed'));
            }
            await sleep(retryIn);
            await keepDeliveryLease();
          }

          const resultsByPhone = new Map<string, BroadcastApiResult>();
          for (const r of (data.results ?? []) as BroadcastApiResult[]) {
            resultsByPhone.set(r.phone, r);
          }

          for (const recipient of batch) {
            const phone = recipient.contact?.phone;
            const result = phone ? resultsByPhone.get(phone) : undefined;

            if (!result) {
              failedCount++;
              updates.push({
                id: recipient.id,
                status: 'failed',
                error_message: t('noPhoneOnContact'),
              });
              continue;
            }

            if (result.status === 'sent') {
              updates.push({
                id: recipient.id,
                status: 'sent',
                sent_at: new Date().toISOString(),
                whatsapp_message_id: result.whatsapp_message_id ?? null,
                error_message: null,
              });
            } else {
              failedCount++;
              updates.push({
                id: recipient.id,
                status: 'failed',
                error_message: result.error ?? t('unknownError'),
              });
            }
          }
        } catch (err) {
          if (err instanceof DeliveryLeaseInterrupted) {
            interruption = err.interruption;
            break;
          }
          for (const recipient of batch) {
            failedCount++;
            updates.push({
              id: recipient.id,
              status: 'failed',
              error_message:
                err instanceof Error ? err.message : t('unknownError'),
            });
          }
        }

        if (updates.length > 0) {
          await apiFetch(
            `/api/broadcasts/${encodeURIComponent(broadcast.id)}/recipients`,
            {
              method: 'PATCH',
              body: JSON.stringify({ updates }),
            },
          ).catch(() => {});
        }

        const progressPct =
          30 + Math.round(((i + batch.length) / totalRecipients) * 60);
        setProgress(progressPct);

        if (i + SEND_BATCH_SIZE < recipients.length) {
          await sleep(SEND_BATCH_DELAY_MS);
        }
      }

      // ── Step 5: Finalize status ───────────────────────────────────
      setProgress(95);
      if (!interruption) {
        const finalStatus = failedCount === totalRecipients ? 'failed' : 'sent';
        await apiFetch(
          `/api/broadcasts/${encodeURIComponent(broadcast.id)}`,
          {
            method: 'PATCH',
            body: JSON.stringify({
              status: finalStatus,
              delivery_lease_until: null,
            }),
          },
        );
      }

      setProgress(100);
      return { broadcastId: broadcast.id, interruption };
    } finally {
      setIsProcessing(false);
    }
  }

  return { createAndSendBroadcast, isProcessing, progress };
}
