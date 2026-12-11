import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Db } from '@/db';
import { messageTemplates, whatsappConfig } from '@/db/schema';

vi.mock('drizzle-orm', async (importOriginal) => {
  const actual = await importOriginal<typeof import('drizzle-orm')>();
  return {
    ...actual,
    eq: (col: { name?: string }, val: unknown) => ({ __op: 'eq', col: col?.name ?? String(col), val }),
    and: (...args: unknown[]) => ({ __op: 'and', args }),
  };
});

// Contact resolution and token decryption are exercised elsewhere — stub
// them so these tests focus on the persistence boundary.
vi.mock('@/lib/whatsapp/encryption', () => ({
  decrypt: () => 'plain-access-token',
}));
vi.mock('@/lib/whatsapp/resolve-conversation', () => ({
  findOrCreateContactByPhone: vi.fn(async () => ({ id: 'c1', created: false })),
}));
vi.mock('@/db/serializers', () => ({
  serializeWhatsappConfig: (r: Record<string, unknown>) => r,
  serializeTemplate: (r: Record<string, unknown>) => r,
}));

const createBroadcastWithRecipientsMock = vi.fn();
vi.mock('@/db/services/broadcasts', () => ({
  createBroadcastWithRecipients: (...args: unknown[]) =>
    createBroadcastWithRecipientsMock(...args),
}));

import {
  createBroadcast,
  finalizeBroadcastStatus,
  BroadcastError,
} from './broadcast-core';

// These assertions all fire in the pure validation prologue, before
// any DB call — a bare stub is enough.
const db = {} as Db;

beforeEach(() => {
  createBroadcastWithRecipientsMock.mockReset();
});

describe('createBroadcast validation', () => {
  it('rejects a missing template_name', async () => {
    await expect(
      createBroadcast(db, 'acc', 'user', {
        templateName: '',
        recipients: [{ to: '+14155550123' }],
      })
    ).rejects.toMatchObject({ code: 'bad_request', status: 400 });
  });

  it('rejects an empty recipient list', async () => {
    await expect(
      createBroadcast(db, 'acc', 'user', {
        templateName: 'promo',
        recipients: [],
      })
    ).rejects.toBeInstanceOf(BroadcastError);
  });

  it('rejects more than 1000 recipients', async () => {
    const recipients = Array.from({ length: 1001 }, () => ({
      to: '+14155550123',
    }));
    await expect(
      createBroadcast(db, 'acc', 'user', { templateName: 'promo', recipients })
    ).rejects.toMatchObject({ status: 400 });
  });
});

// Build a Drizzle-shaped mock that gets createBroadcast past its config +
// template lookups and into persistence via createBroadcastWithRecipients.
function makeDb(
  createResult:
    | { data: { broadcastId: string; recipients: { recipientId: string; contactId: string }[] }; error?: undefined }
    | { data?: undefined; error: Error },
  configs: Record<string, unknown>[] = [{ id: 'cfg-1', phone_number_id: 'pn-1', waba_id: 'waba-1', access_token: 'enc', is_default: true }],
) {
  const calls = {
    createCalls: [] as Record<string, unknown>[],
    usedDirectInsert: 0,
  };

  createBroadcastWithRecipientsMock.mockImplementation(
    async (_db: unknown, payload: Record<string, unknown>) => {
      calls.createCalls.push(payload);
      if ('error' in createResult && createResult.error) {
        throw createResult.error;
      }
      return createResult.data;
    },
  );

  const database = {
    select: () => ({
      from: (table: unknown) => {
        if (table === whatsappConfig) {
          return {
            where: () => Promise.resolve(configs),
          };
        }
        if (table === messageTemplates) {
          return {
            where: () => Promise.resolve([]),
          };
        }
        throw new Error('unexpected table select');
      },
    }),
    insert: () => {
      calls.usedDirectInsert++;
      throw new Error('unexpected direct insert');
    },
  } as unknown as Db;

  return { db: database, calls };
}

describe('createBroadcast recipient validation (#586)', () => {
  it('counts a recipient without a leading + as rejected instead of sending it abroad', async () => {
    const { db } = makeDb({
      data: { broadcastId: 'b-1', recipients: [{ recipientId: 'r-1', contactId: 'c1' }] },
    });

    const plan = await createBroadcast(db, 'acc', 'user', {
      templateName: 'promo',
      recipients: [
        { to: '4155551212' }, // US national → Meta would read +41 (Switzerland)
        { to: '14155550123' }, // country code but no + — indistinguishable
        { to: '+14155550123' },
      ],
    });

    expect(plan.rejected).toBe(2);
    expect(plan.planned).toEqual([
      { recipientRowId: 'r-1', phone: '14155550123', params: [] },
    ]);
  });

  it('counts recipients that resolve to an already-listed contact as duplicates', async () => {
    const { db } = makeDb({
      data: { broadcastId: 'b-1', recipients: [{ recipientId: 'r-1', contactId: 'c1' }] },
    });

    const plan = await createBroadcast(db, 'acc', 'user', {
      templateName: 'promo',
      recipients: [
        { to: '+14155550123', params: ['first'] },
        { to: '+1 415 555 0123', params: ['second'] },
        { to: 'invalid' },
      ],
    });

    expect(plan.rejected).toBe(1);
    expect(plan.duplicates).toBe(1);
    expect(plan.planned).toEqual([
      { recipientRowId: 'r-1', phone: '14155550123', params: ['first'] },
    ]);
  });

  it('fails the whole request when no recipient carries a country code', async () => {
    const { db, calls } = makeDb({ data: { broadcastId: 'b-1', recipients: [] } });
    await expect(
      createBroadcast(db, 'acc', 'user', {
        templateName: 'promo',
        recipients: [{ to: '4155551212' }],
      })
    ).rejects.toMatchObject({ code: 'bad_request', status: 400 });
    expect(calls.createCalls).toHaveLength(0);
  });
});

describe('createBroadcast atomicity (#370)', () => {
  it('creates parent + recipients through createBroadcastWithRecipients, never a bare parent insert', async () => {
    const { db, calls } = makeDb({
      data: { broadcastId: 'b-1', recipients: [{ recipientId: 'r-1', contactId: 'c1' }] },
    });

    const plan = await createBroadcast(db, 'acc', 'user', {
      templateName: 'promo',
      recipients: [{ to: '+14155550123' }],
    });

    expect(calls.createCalls).toHaveLength(1);
    expect(calls.usedDirectInsert).toBe(0);
    expect(plan.broadcastId).toBe('b-1');
    expect(plan.planned).toEqual([
      { recipientRowId: 'r-1', phone: '14155550123', params: [] },
    ]);
  });

  it('sends one params array per contact, even for a single-variable template', async () => {
    const { db, calls } = makeDb({
      data: { broadcastId: 'b-1', recipients: [{ recipientId: 'r-1', contactId: 'c1' }] },
    });

    await createBroadcast(db, 'acc', 'user', {
      templateName: 'promo',
      recipients: [{ to: '+14155550123', params: ['Ann'] }],
    });

    const args = calls.createCalls[0] as {
      recipients: { contactId: string; params: string[] }[];
    };
    expect(args.recipients).toEqual([{ contactId: 'c1', params: ['Ann'] }]);
  });

  it('throws and leaves no orphaned parent when the atomic create fails', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { db, calls } = makeDb({
      error: new Error('recipient insert failed'),
    });

    await expect(
      createBroadcast(db, 'acc', 'user', {
        templateName: 'promo',
        recipients: [{ to: '+14155550123' }],
      })
    ).rejects.toBeInstanceOf(BroadcastError);

    expect(calls.createCalls).toHaveLength(1);
    expect(calls.usedDirectInsert).toBe(0);
    error.mockRestore();
  });
});

type Cond =
  | { __op: 'eq'; col: string; val: unknown }
  | { __op: 'and'; args: Cond[] };

function findStatusFilter(cond?: Cond): string | null {
  if (!cond) return null;
  if (cond.__op === 'eq' && cond.col === 'status') return String(cond.val);
  if (cond.__op === 'and') {
    for (const arg of cond.args) {
      const found = findStatusFilter(arg);
      if (found !== null) return found;
    }
  }
  return null;
}

function statusDb(
  counts: Record<string, number>,
  total: number,
  writes: { update?: Record<string, unknown> },
): Db {
  return {
    select: () => ({
      from: () => ({
        where: (cond: Cond) => {
          const status = findStatusFilter(cond);
          return Promise.resolve([{ value: status === null ? total : (counts[status] ?? 0) }]);
        },
      }),
    }),
    update: () => ({
      set: (row: Record<string, unknown>) => ({
        where: () => {
          writes.update = row;
          return Promise.resolve([]);
        },
      }),
    }),
  } as unknown as Db;
}

describe('finalizeBroadcastStatus', () => {
  it('leaves a capped pass in "sending" while recipients are still pending', async () => {
    const writes: { update?: Record<string, unknown> } = {};
    await finalizeBroadcastStatus(statusDb({ pending: 25 }, 1025, writes), 'b-1');
    // No write at all — the UI keeps offering Resume.
    expect(writes.update).toBeUndefined();
  });

  it('marks a fully-failed broadcast failed', async () => {
    const writes: { update?: Record<string, unknown> } = {};
    await finalizeBroadcastStatus(
      statusDb({ pending: 0, failed: 10 }, 10, writes),
      'b-1',
    );
    expect(writes.update?.status).toBe('failed');
  });

  it('marks a partially-failed broadcast sent', async () => {
    const writes: { update?: Record<string, unknown> } = {};
    await finalizeBroadcastStatus(
      statusDb({ pending: 0, failed: 3 }, 10, writes),
      'b-1',
    );
    // 7 people got the message; failed_count carries the other 3.
    expect(writes.update?.status).toBe('sent');
  });

  it('does not condemn a campaign whose resume pass sent nothing new', async () => {
    const writes: { update?: Record<string, unknown> } = {};
    // 800 delivered on the original pass, the 200-recipient resume all
    // failed. Pre-fix this wrote 'failed' off a pass-local counter.
    await finalizeBroadcastStatus(
      statusDb({ pending: 0, failed: 200 }, 1000, writes),
      'b-1',
    );
    expect(writes.update?.status).toBe('sent');
  });

  it('uses the selected whatsappConfigId and passes it to createBroadcastWithRecipients', async () => {
    const { db, calls } = makeDb(
      { data: { broadcastId: 'b-2', recipients: [{ recipientId: 'r-1', contactId: 'c1' }] } },
      [
        { id: 'cfg-1', phone_number_id: 'pn-1', waba_id: 'waba-1', access_token: 'enc-1', is_default: true },
        { id: 'cfg-2', phone_number_id: 'pn-2', waba_id: 'waba-2', access_token: 'enc-2', is_default: false },
      ],
    );
    const plan = await createBroadcast(db, 'acc', 'user', {
      templateName: 'promo',
      whatsappConfigId: 'cfg-2',
      recipients: [{ to: '+14155550123' }],
    });
    expect(plan.phoneNumberId).toBe('pn-2');
    expect(calls.createCalls[0]).toMatchObject({ whatsappConfigId: 'cfg-2' });
  });
});
