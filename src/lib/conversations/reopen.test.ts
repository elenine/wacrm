import { describe, it, expect, vi } from 'vitest';
import type { Db } from '@/db';
import { reopenClosedConversation } from './reopen';

function stubDb(error?: Error) {
  const calls: { set: Record<string, unknown> }[] = [];
  const db = {
    update: () => ({
      set: (payload: Record<string, unknown>) => {
        calls.push({ set: payload });
        return {
          where: () => ({
            returning: async () => {
              if (error) throw error;
              return [];
            },
          }),
        };
      },
    }),
  } as unknown as Db;

  return { db, calls };
}

describe('reopenClosedConversation', () => {
  it('flips a closed conversation back to open', async () => {
    const { db, calls } = stubDb();

    const reopened = await reopenClosedConversation(db, {
      id: 'conv-1',
      status: 'closed',
    });

    expect(reopened).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].set).toMatchObject({ status: 'open' });
    expect(calls[0].set).toHaveProperty('updatedAt');
  });

  it.each(['open', 'pending'])(
    'issues no query for a %s conversation',
    async (status) => {
      const { db, calls } = stubDb();

      const reopened = await reopenClosedConversation(db, {
        id: 'conv-1',
        status,
      });

      expect(reopened).toBe(false);
      expect(calls).toEqual([]);
    },
  );

  it('issues no query when status is missing', async () => {
    const { db, calls } = stubDb();

    expect(await reopenClosedConversation(db, { id: 'conv-1' })).toBe(false);
    expect(calls).toEqual([]);
  });

  it('swallows a failed update so inbound processing continues', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { db } = stubDb(new Error('permission denied'));

    await expect(
      reopenClosedConversation(db, { id: 'conv-1', status: 'closed' }),
    ).resolves.toBe(false);

    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });
});
