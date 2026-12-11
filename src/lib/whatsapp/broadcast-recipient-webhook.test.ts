import { describe, it, expect, vi } from 'vitest';
import type { Db } from '@/db';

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
    and: (...args: unknown[]) => ({ __op: 'and', args }),
    desc: (col: { name?: string }) => ({ __op: 'desc', col: col?.name ?? String(col) }),
  };
});

import {
  BROADCAST_REPLY_WINDOW_MS,
  applyBroadcastRecipientStatus,
  flagBroadcastReply,
  isReplyAttributable,
} from './broadcast-recipient-webhook';

interface FakeRow {
  id: string;
  status: string;
  sent_at: string | null;
  whatsapp_message_id?: string;
}

type Cond =
  | { __op: 'eq'; col: string; val: unknown }
  | { __op: 'inArray'; col: string; vals: unknown[] }
  | { __op: 'and'; args: Cond[] };

function flattenConds(cond: Cond | undefined): Record<string, unknown> {
  if (!cond) return {};
  if (cond.__op === 'and') {
    return Object.assign({}, ...cond.args.map(flattenConds));
  }
  if (cond.__op === 'eq') return { [cond.col]: cond.val };
  if (cond.__op === 'inArray') return { [`${cond.col}__in`]: cond.vals };
  return {};
}

function makeDb(rows: FakeRow[], options: { failUpdate?: boolean } = {}) {
  const updates: { filters: Record<string, unknown>; allowed: string[]; patch: Record<string, unknown> }[] = [];
  const latestQuery: Record<string, unknown> = {};

  const db = {
    select: (columns: Record<string, unknown>) => {
      latestQuery.columns = columns;
      return {
        from: () => ({
          innerJoin: () => ({
            where: (cond: Cond) => {
              const flat = flattenConds(cond);
              Object.assign(latestQuery, flat);
              return {
                orderBy: (ord: { col: string; __op: string }) => {
                  latestQuery.order = [ord.col, ord.__op !== 'desc'];
                  return {
                    limit: (n: number) =>
                      Promise.resolve(
                        rows.slice(0, n).map((r) => ({
                          id: r.id,
                          status: r.status,
                          sentAt: r.sent_at ? new Date(r.sent_at) : null,
                        })),
                      ),
                  };
                },
              };
            },
          }),
        }),
      };
    },
    update: () => ({
      set: (patch: Record<string, unknown>) => ({
        where: (cond: Cond) => ({
          returning: () => {
            const flat = flattenConds(cond);
            const allowed = (flat['status__in'] as string[]) ?? [];
            const idFilter = flat['id'];
            const wamidFilter = flat['whatsapp_message_id'];
            const filters: Record<string, unknown> = idFilter
              ? { id: idFilter }
              : { whatsapp_message_id: wamidFilter };
            updates.push({ filters, allowed, patch });

            if (options.failUpdate) {
              return Promise.reject(new Error('boom'));
            }
            const matched = rows.filter(
              (r) =>
                (idFilter ? r.id === idFilter : r.whatsapp_message_id === wamidFilter) &&
                allowed.includes(r.status),
            );
            for (const r of matched) r.status = String(patch.status);
            return Promise.resolve(matched.map((r) => ({ id: r.id })));
          },
        }),
      }),
    }),
  } as unknown as Db;

  return { db, updates, latestQuery };
}

const NOW = new Date('2026-10-16T12:00:00.000Z');
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3600_000).toISOString();

describe('applyBroadcastRecipientStatus', () => {
  const event = (status: string) => ({
    whatsappMessageId: 'wamid.1',
    status,
    occurredAt: '2026-10-16T11:00:00.000Z',
    failure: null,
  });

  it('only updates rows whose current status may precede the incoming one', async () => {
    const { db, updates } = makeDb([
      { id: 'r1', status: 'sent', sent_at: null, whatsapp_message_id: 'wamid.1' },
    ]);
    await expect(applyBroadcastRecipientStatus(db, event('read'))).resolves.toBe('updated');
    expect(updates[0].filters).toEqual({ whatsapp_message_id: 'wamid.1' });
    expect(updates[0].allowed).toEqual(['pending', 'sent', 'delivered']);
    expect(updates[0].patch).toEqual({
      status: 'read',
      readAt: new Date('2026-10-16T11:00:00.000Z'),
    });
  });

  it('is a no-op when a concurrent webhook already advanced the row', async () => {
    const rows = [{ id: 'r1', status: 'sent', sent_at: null, whatsapp_message_id: 'wamid.1' }];
    const { db } = makeDb(rows);
    await applyBroadcastRecipientStatus(db, event('read'));
    await expect(applyBroadcastRecipientStatus(db, event('delivered'))).resolves.toBe('skipped');
    expect(rows[0].status).toBe('read');
  });

  it('refuses failed once the recipient was delivered', async () => {
    const rows = [{ id: 'r1', status: 'delivered', sent_at: null, whatsapp_message_id: 'wamid.1' }];
    const { db, updates } = makeDb(rows);
    await expect(
      applyBroadcastRecipientStatus(db, {
        ...event('failed'),
        failure: { code: 131049, title: 'Blocked', details: 'ecosystem' },
      })
    ).resolves.toBe('skipped');
    expect(updates[0].allowed).toEqual(['pending', 'sent']);
    expect(updates[0].patch.errorMessage).toBe('[131049] Blocked: ecosystem');
    expect(rows[0].status).toBe('delivered');
  });

  it('skips unknown statuses without touching the database', async () => {
    const { db, updates } = makeDb([]);
    await expect(applyBroadcastRecipientStatus(db, event('deleted'))).resolves.toBe('skipped');
    expect(updates).toHaveLength(0);
  });

  it('reports a database error', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { db } = makeDb([], { failUpdate: true });
    await expect(applyBroadcastRecipientStatus(db, event('sent'))).resolves.toBe('error');
    error.mockRestore();
  });
});

describe('isReplyAttributable', () => {
  it('accepts a sent, delivered or read row inside the reply window', () => {
    for (const status of ['sent', 'delivered', 'read']) {
      expect(isReplyAttributable({ id: 'r', status, sent_at: hoursAgo(2) }, NOW)).toBe(true);
    }
  });

  it('rejects a row already replied, failed, or never sent', () => {
    expect(isReplyAttributable({ id: 'r', status: 'replied', sent_at: hoursAgo(2) }, NOW)).toBe(false);
    expect(isReplyAttributable({ id: 'r', status: 'failed', sent_at: hoursAgo(2) }, NOW)).toBe(false);
    expect(isReplyAttributable({ id: 'r', status: 'pending', sent_at: null }, NOW)).toBe(false);
  });

  it('rejects a row sent before the reply window', () => {
    const justOutside = new Date(NOW.getTime() - BROADCAST_REPLY_WINDOW_MS - 1).toISOString();
    expect(isReplyAttributable({ id: 'r', status: 'read', sent_at: justOutside }, NOW)).toBe(false);
  });
});

describe('flagBroadcastReply', () => {
  it('looks up only the most recent recipient row for the contact in the account', async () => {
    const { db, latestQuery } = makeDb([{ id: 'r1', status: 'read', sent_at: hoursAgo(1) }]);
    await expect(flagBroadcastReply(db, 'acc-1', 'contact-1', NOW)).resolves.toBe('updated');
    expect(latestQuery).toMatchObject({
      contact_id: 'contact-1',
      account_id: 'acc-1',
      order: ['created_at', false],
    });
  });

  it('does not walk back to an older broadcast on a second inbound message', async () => {
    const rows = [
      { id: 'newest', status: 'read', sent_at: hoursAgo(1) },
      { id: 'older', status: 'read', sent_at: hoursAgo(30) },
    ];
    const { db } = makeDb(rows);
    await flagBroadcastReply(db, 'acc-1', 'contact-1', NOW);
    await expect(flagBroadcastReply(db, 'acc-1', 'contact-1', NOW)).resolves.toBe('skipped');
    expect(rows.map((r) => r.status)).toEqual(['replied', 'read']);
  });

  it('ignores a reply to a broadcast sent outside the window', async () => {
    const rows = [{ id: 'r1', status: 'delivered', sent_at: hoursAgo(24 * 8) }];
    const { db, updates } = makeDb(rows);
    await expect(flagBroadcastReply(db, 'acc-1', 'contact-1', NOW)).resolves.toBe('skipped');
    expect(updates).toHaveLength(0);
  });

  it('guards the update so a concurrent reply cannot flag it twice', async () => {
    const { db, updates } = makeDb([{ id: 'r1', status: 'sent', sent_at: hoursAgo(1) }]);
    await flagBroadcastReply(db, 'acc-1', 'contact-1', NOW);
    expect(updates[0].filters).toEqual({ id: 'r1' });
    expect(updates[0].allowed).not.toContain('replied');
    expect(updates[0].patch).toEqual({ status: 'replied', repliedAt: NOW });
  });
});
