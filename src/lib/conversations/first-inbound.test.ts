import { describe, expect, it, vi } from 'vitest';
import type { Db } from '@/db';
import { claimFirstInboundMessage } from './first-inbound';

function conversationsDb(state: {
  firstInboundAt: Date | null;
  error?: Error;
}) {
  const calls: { set: Record<string, unknown> }[] = [];
  const db = {
    update: () => ({
      set: (patch: Record<string, unknown>) => {
        calls.push({ set: patch });
        return {
          where: () => ({
            returning: async () => {
              if (state.error) throw state.error;
              if (state.firstInboundAt !== null) return [];
              state.firstInboundAt = patch.firstInboundAt as Date;
              return [{ id: 'conv-1' }];
            },
          }),
        };
      },
    }),
  } as unknown as Db;
  return { db, calls };
}

describe('claimFirstInboundMessage', () => {
  it('only the first of two concurrent deliveries wins the claim', async () => {
    const state = { firstInboundAt: null as Date | null };
    const { db } = conversationsDb(state);
    const conversation = { id: 'conv-1', first_inbound_at: null };
    const [a, b] = await Promise.all([
      claimFirstInboundMessage(db, conversation, '2026-10-16T10:00:00.000Z'),
      claimFirstInboundMessage(db, conversation, '2026-10-16T10:00:01.000Z'),
    ]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
  });

  it('skips the write when the snapshot already has a first inbound', async () => {
    const { db, calls } = conversationsDb({
      firstInboundAt: new Date('2026-01-01T00:00:00.000Z'),
    });
    const claimed = await claimFirstInboundMessage(
      db,
      { id: 'conv-1', first_inbound_at: '2026-01-01T00:00:00.000Z' },
      '2026-10-16T10:00:00.000Z',
    );
    expect(claimed).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it('fails closed on a database error', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { db } = conversationsDb({
      firstInboundAt: null,
      error: new Error('boom'),
    });
    const claimed = await claimFirstInboundMessage(
      db,
      { id: 'conv-1' },
      '2026-10-16T10:00:00.000Z',
    );
    expect(claimed).toBe(false);
    error.mockRestore();
  });
});
