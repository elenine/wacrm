import { describe, expect, it, vi } from 'vitest';
import type { Db } from '@/db';
import {
  broadcastRecipients,
  broadcasts,
  messageTemplates,
  whatsappConfig,
} from '@/db/schema';

vi.mock('drizzle-orm', async (importOriginal) => {
  const actual = await importOriginal<typeof import('drizzle-orm')>();
  return {
    ...actual,
    eq: (col: { name?: string }, val: unknown) => ({ __op: 'eq', col: col?.name ?? String(col), val }),
    inArray: (col: { name?: string }, vals: unknown[]) => ({
      __op: 'inArray',
      col: col?.name ?? String(col),
      vals,
    }),
    isNull: (col: { name?: string }) => ({ __op: 'isNull', col: col?.name ?? String(col) }),
    lt: (col: { name?: string }, val: unknown) => ({ __op: 'lt', col: col?.name ?? String(col), val }),
    and: (...args: unknown[]) => ({ __op: 'and', args }),
    or: (...args: unknown[]) => ({ __op: 'or', args }),
    asc: (col: { name?: string }) => ({ __op: 'asc', col: col?.name ?? String(col) }),
  };
});

vi.mock('@/db/serializers', () => ({
  serializeWhatsappConfig: (r: unknown) => r,
  serializeTemplate: (r: unknown) => r,
}));

import { BroadcastError } from './broadcast-core';
import {
  claimBroadcastDelivery,
  planBroadcastResume,
  releaseBroadcastDelivery,
  RESUME_MAX_PER_REQUEST,
  RESUME_MAX_SCAN_PAGES,
} from './broadcast-resume';

vi.mock('@/lib/whatsapp/encryption', () => ({
  decrypt: (v: string) => `decrypted:${v}`,
}));

interface ClaimCall {
  update: Record<string, unknown>;
  filters: Record<string, unknown>;
  conds: unknown;
}

function extractEqs(cond: unknown, out: Record<string, unknown> = {}): Record<string, unknown> {
  if (!cond || typeof cond !== 'object') return out;
  const c = cond as { __op?: string; col?: string; val?: unknown; args?: unknown[] };
  if (c.__op === 'eq' && c.col) out[c.col] = c.val;
  if (c.__op === 'and' && Array.isArray(c.args)) {
    for (const arg of c.args) extractEqs(arg, out);
  }
  return out;
}

function claimDb(returnedRows: unknown[], calls: ClaimCall[]): Db {
  return {
    update: () => ({
      set: (row: Record<string, unknown>) => ({
        where: (cond: unknown) => {
          const call: ClaimCall = {
            update: row,
            filters: extractEqs(cond),
            conds: cond,
          };
          calls.push(call);
          return {
            returning: async () => returnedRows,
            then: (resolve: (v: unknown[]) => unknown) => Promise.resolve([]).then(resolve),
          };
        },
      }),
    }),
  } as unknown as Db;
}

describe('claimBroadcastDelivery', () => {
  it('claims when the conditional UPDATE matched a row', async () => {
    const calls: ClaimCall[] = [];
    const now = new Date('2026-08-11T12:00:00Z');
    const ok = await claimBroadcastDelivery(
      claimDb([{ id: 'bc-1' }], calls),
      'acct-1',
      'bc-1',
      now,
    );

    expect(ok).toBe(true);
    expect(calls[0].filters).toEqual({ id: 'bc-1', account_id: 'acct-1' });
    expect(calls[0].update.deliveryLockedAt).toEqual(now);
  });

  it('refuses when another pass already holds the lock', async () => {
    const ok = await claimBroadcastDelivery(
      claimDb([], []),
      'acct-1',
      'bc-1',
    );
    expect(ok).toBe(false);
  });

  it('treats a lock older than the staleness window as abandoned', async () => {
    const calls: ClaimCall[] = [];
    await claimBroadcastDelivery(
      claimDb([{ id: 'bc-1' }], calls),
      'acct-1',
      'bc-1',
      new Date('2026-08-11T12:00:00Z'),
    );
    // 30 minutes before "now" — a pass whose process died is recoverable.
    const serialized = JSON.stringify(calls[0].conds);
    expect(serialized).toContain('"col":"delivery_locked_at"');
    expect(serialized).toContain('2026-08-11T11:30:00.000Z');
    expect(serialized).toContain('"col":"delivery_lease_until"');
    expect(serialized).toContain('2026-08-11T12:00:00.000Z');
  });

  it('waits out a live wizard send and revokes its lease when taking over', async () => {
    const calls: ClaimCall[] = [];
    await claimBroadcastDelivery(
      claimDb([{ id: 'bc-1' }], calls),
      'acct-1',
      'bc-1',
      new Date('2026-08-11T12:00:00Z'),
    );
    expect(JSON.stringify(calls[0].conds)).toContain('2026-08-11T12:00:00.000Z');
    expect(calls[0].update.deliveryLeaseUntil).toBeNull();
  });

  it('is scoped to the account, so another tenant cannot claim it', async () => {
    const calls: ClaimCall[] = [];
    await claimBroadcastDelivery(claimDb([], calls), 'acct-9', 'bc-1');
    expect(calls[0].filters.account_id).toBe('acct-9');
  });
});

describe('releaseBroadcastDelivery', () => {
  it('clears the lock', async () => {
    const calls: ClaimCall[] = [];
    await releaseBroadcastDelivery(claimDb([], calls), 'bc-1');
    expect(calls[0].update).toEqual({ deliveryLockedAt: null });
    expect(calls[0].filters).toEqual({ id: 'bc-1' });
  });
});

interface PlanFixture {
  broadcast?: Record<string, unknown> | null;
  recipients?: { id: string; templateParams: unknown; contactPhone: string | null }[];
  recipientCount?: number;
  config?: Record<string, unknown> | null;
  configs?: Record<string, unknown>[];
  templates?: Record<string, unknown>[];
}

interface PlanWrites {
  statusFilter?: unknown;
  failedIds?: unknown;
  failedIdBatches?: unknown[];
  failedUpdate?: Record<string, unknown>;
  ranges?: [number, number][];
}

function findInArray(cond: unknown, colName: string): unknown[] | undefined {
  if (!cond || typeof cond !== 'object') return undefined;
  const c = cond as { __op?: string; col?: string; vals?: unknown[]; args?: unknown[] };
  if (c.__op === 'inArray' && c.col === colName) return c.vals;
  if (c.__op === 'and' && Array.isArray(c.args)) {
    for (const arg of c.args) {
      const found = findInArray(arg, colName);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

function planDb(fx: PlanFixture, writes: PlanWrites = {}): Db {
  return {
    select: (fields?: Record<string, unknown>) => ({
      from: (table: unknown) => {
        if (table === broadcasts) {
          return {
            where: () => ({
              limit: async () =>
                fx.broadcast ? [fx.broadcast] : [],
            }),
          };
        }
        if (table === broadcastRecipients) {
          const all = fx.recipients ?? [];
          if (fields && 'value' in fields) {
            return {
              where: async (cond: unknown) => {
                const statusVals = findInArray(cond, 'status');
                if (statusVals) writes.statusFilter = statusVals;
                return [{ value: fx.recipientCount ?? all.length }];
              },
            };
          }
          return {
            leftJoin: () => ({
              where: (cond: unknown) => {
                const statusVals = findInArray(cond, 'status');
                if (statusVals) writes.statusFilter = statusVals;
                return {
                  orderBy: () => ({
                    limit: (lim: number) => ({
                      offset: async (off: number) => {
                        writes.ranges = [...(writes.ranges ?? []), [off, off + lim - 1]];
                        return all.slice(off, off + lim);
                      },
                    }),
                  }),
                };
              },
            }),
          };
        }
        if (table === whatsappConfig) {
          const list = fx.configs ?? (fx.config ? [fx.config] : []);
          return {
            where: async () => list,
          };
        }
        if (table === messageTemplates) {
          return {
            where: async () => fx.templates ?? [],
          };
        }
        return {
          where: async () => [],
        };
      },
    }),
    update: () => ({
      set: (row: Record<string, unknown>) => ({
        where: async (cond: unknown) => {
          writes.failedUpdate = row;
          const ids = findInArray(cond, 'id');
          if (ids) {
            writes.failedIds = ids;
            writes.failedIdBatches = [...(writes.failedIdBatches ?? []), ids];
          }
          return [];
        },
      }),
    }),
  } as unknown as Db;
}

const BROADCAST = {
  id: 'bc-1',
  templateName: 'order_update',
  templateLanguage: 'en_US',
  whatsappConfigId: null,
};

const CONFIG = { id: 'cfg-1', phone_number_id: 'pn-1', waba_id: 'waba-1', access_token: 'tok', is_default: true };

function recipient(
  id: string,
  phone: string | null,
  params: unknown = ['A123'],
) {
  return {
    id,
    templateParams: params,
    contactPhone: phone,
  };
}

describe('planBroadcastResume', () => {
  it('plans the outstanding recipients with their frozen params', async () => {
    const writes: PlanWrites = {};
    const { plan, remaining, unsendable } = await planBroadcastResume(
      planDb(
        {
          broadcast: BROADCAST,
          config: CONFIG,
          recipients: [
            recipient('r1', '+15551234567', ['A123', 'Friday']),
            recipient('r2', '+15559876543', ['B456', 'Monday']),
          ],
        },
        writes,
      ),
      'acct-1',
      'bc-1',
      'pending',
    );

    expect(writes.statusFilter).toEqual(['pending']);
    // Phones are stored sanitized (no leading '+'), same as the shape
    // createBroadcast plans — deliverBroadcast feeds them to
    // phoneVariants from here.
    expect(plan.planned).toEqual([
      {
        recipientRowId: 'r1',
        phone: '15551234567',
        params: ['A123', 'Friday'],
      },
      {
        recipientRowId: 'r2',
        phone: '15559876543',
        params: ['B456', 'Monday'],
      },
    ]);
    expect(plan.accessToken).toBe('decrypted:tok');
    expect(remaining).toBe(0);
    expect(unsendable).toBe(0);
  });

  it('scopes to failed rows when retrying, and to both for "all"', async () => {
    const failedWrites: PlanWrites = {};
    await planBroadcastResume(
      planDb(
        {
          broadcast: BROADCAST,
          config: CONFIG,
          recipients: [recipient('r1', '+15551234567')],
        },
        failedWrites,
      ),
      'acct-1',
      'bc-1',
      'failed',
    );
    expect(failedWrites.statusFilter).toEqual(['failed']);

    const allWrites: PlanWrites = {};
    await planBroadcastResume(
      planDb(
        {
          broadcast: BROADCAST,
          config: CONFIG,
          recipients: [recipient('r1', '+15551234567')],
        },
        allWrites,
      ),
      'acct-1',
      'bc-1',
      'all',
    );
    expect(allWrites.statusFilter).toEqual(['pending', 'failed']);
  });

  it('treats a missing or malformed params column as no params', async () => {
    const { plan } = await planBroadcastResume(
      planDb({
        broadcast: BROADCAST,
        config: CONFIG,
        recipients: [
          // Rows created before migration 038 carry NULL.
          recipient('r1', '+15551234567', null),
          recipient('r2', '+15559876543', 'not-an-array'),
        ],
      }),
      'acct-1',
      'bc-1',
      'pending',
    );
    expect(plan.planned.map((p) => p.params)).toEqual([[], []]);
  });

  it('fails unsendable rows up front so they stop blocking the status', async () => {
    const writes: PlanWrites = {};
    const { plan, unsendable } = await planBroadcastResume(
      planDb(
        {
          broadcast: BROADCAST,
          config: CONFIG,
          recipients: [
            recipient('r1', '+15551234567'),
            recipient('r2', null),
            recipient('r3', 'nonsense'),
          ],
        },
        writes,
      ),
      'acct-1',
      'bc-1',
      'pending',
    );

    // Left 'pending', these would keep the broadcast in 'sending'
    // forever — the exact symptom being fixed.
    expect(unsendable).toBe(2);
    expect(writes.failedIds).toEqual(['r2', 'r3']);
    expect(writes.failedUpdate?.status).toBe('failed');
    expect(plan.planned).toHaveLength(1);
  });

  it('caps one pass and reports the leftover', async () => {
    const many = Array.from({ length: RESUME_MAX_PER_REQUEST + 25 }, (_, i) =>
      recipient(`r${i}`, '+1555000' + String(i).padStart(4, '0')),
    );
    const { plan, remaining } = await planBroadcastResume(
      planDb({ broadcast: BROADCAST, config: CONFIG, recipients: many }),
      'acct-1',
      'bc-1',
      'pending',
    );
    expect(plan.planned).toHaveLength(RESUME_MAX_PER_REQUEST);
    // Surfaced to the caller rather than silently dropped.
    expect(remaining).toBe(25);
  });

  it('counts the backlog the 1000-row page did not load', async () => {
    const firstPage = Array.from({ length: RESUME_MAX_PER_REQUEST }, (_, i) =>
      recipient(`r${i}`, '+1555000' + String(i).padStart(4, '0')),
    );
    const { plan, remaining } = await planBroadcastResume(
      planDb({
        broadcast: BROADCAST,
        config: CONFIG,
        recipients: firstPage,
        recipientCount: 2812,
      }),
      'acct-1',
      'bc-1',
      'pending',
    );
    expect(plan.planned).toHaveLength(RESUME_MAX_PER_REQUEST);
    expect(remaining).toBe(2812 - RESUME_MAX_PER_REQUEST);
  });

  it('reads past a first page filled with unsendable rows', async () => {
    const writes: PlanWrites = {};
    const rows = [
      ...Array.from({ length: RESUME_MAX_PER_REQUEST }, (_, i) =>
        recipient(`bad${i}`, null),
      ),
      recipient('ok1', '+15551234567'),
      recipient('ok2', '+15559876543'),
    ];
    const { plan, remaining, unsendable } = await planBroadcastResume(
      planDb({ broadcast: BROADCAST, config: CONFIG, recipients: rows }, writes),
      'acct-1',
      'bc-1',
      'failed',
    );
    expect(plan.planned.map((p) => p.recipientRowId)).toEqual(['ok1', 'ok2']);
    expect(remaining).toBe(0);
    expect(unsendable).toBe(RESUME_MAX_PER_REQUEST);
    expect(writes.ranges).toEqual([
      [0, RESUME_MAX_PER_REQUEST - 1],
      [RESUME_MAX_PER_REQUEST, 2 * RESUME_MAX_PER_REQUEST - 1],
    ]);
  });

  it('fills the cap from later pages and counts what it left unread', async () => {
    const rows = [
      ...Array.from({ length: 600 }, (_, i) => recipient(`bad${i}`, null)),
      ...Array.from({ length: RESUME_MAX_PER_REQUEST + 400 }, (_, i) =>
        recipient(`ok${i}`, '+1555000' + String(i).padStart(4, '0')),
      ),
    ];
    const { plan, remaining, unsendable } = await planBroadcastResume(
      planDb({ broadcast: BROADCAST, config: CONFIG, recipients: rows }),
      'acct-1',
      'bc-1',
      'pending',
    );
    expect(plan.planned).toHaveLength(RESUME_MAX_PER_REQUEST);
    expect(plan.planned[0].recipientRowId).toBe('ok0');
    expect(unsendable).toBe(600);
    expect(remaining).toBe(400);
  });

  it('returns an empty plan with the remainder when the scan budget runs out', async () => {
    const scanLimit = RESUME_MAX_SCAN_PAGES * RESUME_MAX_PER_REQUEST;
    const rows = [
      ...Array.from({ length: scanLimit }, (_, i) => recipient(`bad${i}`, null)),
      recipient('ok', '+15551234567'),
    ];
    const { plan, remaining, unsendable } = await planBroadcastResume(
      planDb({ broadcast: BROADCAST, config: CONFIG, recipients: rows }),
      'acct-1',
      'bc-1',
      'all',
    );
    expect(plan.planned).toEqual([]);
    expect(unsendable).toBe(scanLimit);
    expect(remaining).toBe(1);
  });

  it('refuses when every outstanding row is unsendable', async () => {
    const writes: PlanWrites = {};
    await expect(
      planBroadcastResume(
        planDb(
          {
            broadcast: BROADCAST,
            config: CONFIG,
            recipients: [recipient('bad1', null), recipient('bad2', 'nonsense')],
          },
          writes,
        ),
        'acct-1',
        'bc-1',
        'failed',
      ),
    ).rejects.toMatchObject({ code: 'nothing_to_resume' });
    expect(writes.failedIds).toEqual(['bad1', 'bad2']);
  });

  it('stamps many unsendable rows in bounded batches', async () => {
    const writes: PlanWrites = {};
    const rows = [
      recipient('ok', '+15551234567'),
      ...Array.from({ length: 250 }, (_, i) => recipient(`bad${i}`, null)),
    ];
    const { unsendable } = await planBroadcastResume(
      planDb({ broadcast: BROADCAST, config: CONFIG, recipients: rows }, writes),
      'acct-1',
      'bc-1',
      'pending',
    );
    expect(unsendable).toBe(250);
    const batches = (writes.failedIdBatches ?? []) as string[][];
    expect(batches.map((b) => b.length)).toEqual([200, 50]);
    expect(batches.flat()).toHaveLength(250);
  });

  it('404s a broadcast that is not on this account', async () => {
    await expect(
      planBroadcastResume(
        planDb({ broadcast: null }),
        'acct-1',
        'bc-1',
        'pending',
      ),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('refuses when there is nothing outstanding', async () => {
    await expect(
      planBroadcastResume(
        planDb({ broadcast: BROADCAST, config: CONFIG, recipients: [] }),
        'acct-1',
        'bc-1',
        'failed',
      ),
    ).rejects.toBeInstanceOf(BroadcastError);
  });

  it('resolves the template row for header + button components', async () => {
    const { plan } = await planBroadcastResume(
      planDb({
        broadcast: { ...BROADCAST, templateLanguage: 'en_US' },
        config: CONFIG,
        recipients: [recipient('r1', '+15551234567')],
        templates: [
          {
            id: 'tpl-1',
            user_id: 'u-1',
            name: 'order_update',
            // Synced from Meta as bare 'en' — the resolver bridges it.
            language: 'en',
            body_text: 'Your order {{1}} ships on {{2}}',
          },
        ],
      }),
      'acct-1',
      'bc-1',
      'pending',
    );
    expect(plan.templateRow?.language).toBe('en');
  });

  it('uses the broadcast whatsappConfigId instead of the workspace default when resuming', async () => {
    const { plan } = await planBroadcastResume(
      planDb({
        broadcast: { ...BROADCAST, whatsappConfigId: 'cfg-2' },
        configs: [
          { id: 'cfg-1', phone_number_id: 'pn-1', waba_id: 'waba-1', access_token: 'tok-1', is_default: true },
          { id: 'cfg-2', phone_number_id: 'pn-2', waba_id: 'waba-2', access_token: 'tok-2', is_default: false },
        ],
        recipients: [recipient('r1', '+15551234567')],
      }),
      'acct-1',
      'bc-1',
      'pending',
    );
    expect(plan.phoneNumberId).toBe('pn-2');
    expect(plan.accessToken).toBe('decrypted:tok-2');
  });
});
