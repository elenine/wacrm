import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '@/db';
import { whatsappConfig } from '@/db/schema';

vi.mock('drizzle-orm', async (importOriginal) => {
  const actual = await importOriginal<typeof import('drizzle-orm')>();
  return {
    ...actual,
    eq: (col: { name?: string }, val: unknown) => ({ __op: 'eq', col: col?.name ?? String(col), val }),
  };
});

import {
  handleTemplateWebhookChange,
  isTemplateWebhookField,
} from './template-webhook';

type SelectResult = {
  data: { id: string }[] | null;
  error: { message: string; code?: string } | null;
};

function makeDrizzleStub(
  selectResult: SelectResult = { data: [{ id: 'row-1' }], error: null },
  opts: {
    configRows?: { accountId: string; userId: string; isDefault?: boolean; createdAt?: Date | null }[];
    insertError?: { message: string; code?: string } | null;
    retrySelectResult?: SelectResult;
  } = {},
) {
  const calls: {
    table: string;
    update?: Record<string, unknown>;
    filter?: { column: string; value: unknown };
    insert?: Record<string, unknown>;
    select?: Record<string, unknown>;
  }[] = [];
  let updateCount = 0;

  const stub = {
    select: (columns: Record<string, unknown>) => ({
      from: (table: unknown) => {
        const tableName = table === whatsappConfig ? 'whatsapp_config' : 'message_templates';
        const entry: (typeof calls)[number] = { table: tableName, select: columns };
        calls.push(entry);
        return {
          where: (cond: { col?: string; val?: unknown }) => {
            entry.filter = { column: cond?.col ?? '', value: cond?.val };
            return Promise.resolve(opts.configRows ?? []);
          },
        };
      },
    }),
    insert: () => ({
      values: (row: Record<string, unknown>) => {
        const entry: (typeof calls)[number] = { table: 'message_templates', insert: row };
        calls.push(entry);
        if (opts.insertError) {
          return Promise.reject(opts.insertError);
        }
        return Promise.resolve([]);
      },
    }),
    update: () => ({
      set: (payload: Record<string, unknown>) => {
        const entry: (typeof calls)[number] = { table: 'message_templates', update: payload };
        calls.push(entry);
        updateCount++;
        const result =
          updateCount > 1 && opts.retrySelectResult
            ? opts.retrySelectResult
            : selectResult;
        return {
          where: (cond: { col?: string; val?: unknown }) => {
            entry.filter = { column: cond?.col ?? '', value: cond?.val };
            return {
              returning: () => {
                if (result.error) return Promise.reject(result.error);
                return Promise.resolve(result.data ?? []);
              },
            };
          },
        };
      },
    }),
  };

  return { stub: stub as unknown as Db, calls };
}

describe('isTemplateWebhookField', () => {
  it('recognises the three template fields', () => {
    expect(isTemplateWebhookField('message_template_status_update')).toBe(true);
    expect(isTemplateWebhookField('message_template_quality_update')).toBe(true);
    expect(isTemplateWebhookField('message_template_components_update')).toBe(
      true,
    );
  });
  it('rejects messaging fields', () => {
    expect(isTemplateWebhookField('messages')).toBe(false);
    expect(isTemplateWebhookField('message_status')).toBe(false);
  });
});

describe('handleTemplateWebhookChange — status update', () => {
  let supabaseCalls: ReturnType<typeof makeDrizzleStub>['calls'];

  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('flips status to APPROVED and clears any rejection_reason', async () => {
    const { stub, calls } = makeDrizzleStub();
    supabaseCalls = calls;
    await handleTemplateWebhookChange(
      {
        field: 'message_template_status_update',
        value: {
          event: 'APPROVED',
          message_template_id: 12345,
          message_template_name: 'order_confirmation',
          message_template_language: 'en_US',
        },
      },
      stub,
    );
    expect(supabaseCalls).toHaveLength(1);
    expect(supabaseCalls[0].table).toBe('message_templates');
    expect(supabaseCalls[0].filter).toEqual({
      column: 'meta_template_id',
      value: '12345', // coerced to string so the .eq matches the TEXT column
    });
    expect(supabaseCalls[0].update).toEqual({
      status: 'APPROVED',
      rejectionReason: null,
      submissionError: null,
    });
  });

  it('persists the reason field on REJECTED', async () => {
    const { stub, calls } = makeDrizzleStub();
    await handleTemplateWebhookChange(
      {
        field: 'message_template_status_update',
        value: {
          event: 'REJECTED',
          message_template_id: 'TMPL_99',
          reason: 'Template uses non-compliant language.',
        },
      },
      stub,
    );
    expect(calls[0].update?.status).toBe('REJECTED');
    expect(calls[0].update?.rejectionReason).toBe(
      'Template uses non-compliant language.',
    );
  });

  it('falls back to a generic reason when REJECTED has no `reason`', async () => {
    const { stub, calls } = makeDrizzleStub();
    await handleTemplateWebhookChange(
      {
        field: 'message_template_status_update',
        value: { event: 'REJECTED', message_template_id: '7' },
      },
      stub,
    );
    expect(calls[0].update?.rejectionReason).toBe('Rejected by Meta');
  });

  it('maps REINSTATED to APPROVED and clears the old rejection', async () => {
    const { stub, calls } = makeDrizzleStub();
    await handleTemplateWebhookChange(
      {
        field: 'message_template_status_update',
        value: { event: 'REINSTATED', message_template_id: '1' },
      },
      stub,
    );
    expect(calls[0].update).toEqual({
      status: 'APPROVED',
      rejectionReason: null,
      submissionError: null,
    });
  });

  it.each(['FLAGGED', 'LIMIT_EXCEEDED', 'LOCKED', 'ARCHIVED', 'SOMETHING_NEW'])(
    'leaves the row untouched on %s, which is not a status we track',
    async (event) => {
      const { stub, calls } = makeDrizzleStub();
      await handleTemplateWebhookChange(
        {
          field: 'message_template_status_update',
          value: { event, message_template_id: '1' },
        },
        stub,
      );
      expect(calls).toHaveLength(0);
    },
  );

  it('keeps the rejection reason when a template is paused or disabled', async () => {
    for (const event of ['PAUSED', 'DISABLED', 'IN_APPEAL']) {
      const { stub, calls } = makeDrizzleStub();
      await handleTemplateWebhookChange(
        {
          field: 'message_template_status_update',
          value: { event, message_template_id: '1' },
        },
        stub,
      );
      expect(calls[0].update).toEqual({ status: event });
    }
  });

  it('maps DELETED to PENDING_DELETION', async () => {
    const { stub, calls } = makeDrizzleStub();
    await handleTemplateWebhookChange(
      {
        field: 'message_template_status_update',
        value: { event: 'DELETED', message_template_id: '1' },
      },
      stub,
    );
    expect(calls[0].update).toEqual({ status: 'PENDING_DELETION' });
  });

  it('normalises PENDING_REVIEW → PENDING', async () => {
    const { stub, calls } = makeDrizzleStub();
    await handleTemplateWebhookChange(
      {
        field: 'message_template_status_update',
        value: { event: 'PENDING_REVIEW', message_template_id: '1' },
      },
      stub,
    );
    expect(calls[0].update?.status).toBe('PENDING');
  });

  it('logs and exits when meta_template_id is missing (no UPDATE issued)', async () => {
    const { stub, calls } = makeDrizzleStub();
    await handleTemplateWebhookChange(
      {
        field: 'message_template_status_update',
        value: { event: 'APPROVED' },
      },
      stub,
    );
    expect(calls).toHaveLength(0);
  });

  it('logs a warning when the row is unknown locally and no WABA id was passed', async () => {
    const warn = vi.spyOn(console, 'warn');
    const { stub, calls } = makeDrizzleStub({ data: [], error: null });
    await handleTemplateWebhookChange(
      {
        field: 'message_template_status_update',
        value: {
          event: 'APPROVED',
          message_template_id: 'NEVER_SEEN',
          message_template_name: 'mystery',
        },
      },
      stub,
    );
    expect(warn).toHaveBeenCalled();
    expect(String(warn.mock.calls[0][0])).toContain('no WABA id');
    // Without a WABA id there is nothing to resolve the account with —
    // no config lookup, no insert.
    expect(calls).toHaveLength(1);
    expect(calls[0].insert).toBeUndefined();
  });
});

describe('handleTemplateWebhookChange — unknown template stub (#534)', () => {
  const CONFIG = { accountId: 'acc-1', userId: 'admin-1' };

  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('inserts a stub row for a 0-row status update when exactly one config matches the WABA', async () => {
    const { stub, calls } = makeDrizzleStub(
      { data: [], error: null },
      { configRows: [CONFIG] },
    );
    await handleTemplateWebhookChange(
      {
        field: 'message_template_status_update',
        value: {
          event: 'APPROVED',
          message_template_id: 555,
          message_template_name: 'created_in_meta',
          message_template_language: 'de',
        },
        wabaId: 'WABA-1',
      },
      stub,
    );

    expect(calls.map((c) => c.table)).toEqual([
      'message_templates', // the original UPDATE (0 rows)
      'whatsapp_config', // resolve the tenant
      'message_templates', // the stub INSERT
    ]);
    expect(Object.keys(calls[1].select ?? {})).toEqual([
      'accountId',
      'userId',
      'isDefault',
      'createdAt',
    ]);
    expect(calls[1].filter).toEqual({ column: 'waba_id', value: 'WABA-1' });
    expect(calls[2].insert).toEqual({
      accountId: 'acc-1',
      userId: 'admin-1',
      wabaId: 'WABA-1',
      metaTemplateId: '555',
      name: 'created_in_meta',
      language: 'de',
      bodyText: '',
      status: 'APPROVED',
      rejectionReason: null,
      submissionError: null,
    });
  });

  it('carries the rejection reason into the stub on REJECTED and defaults language to en_US', async () => {
    const { stub, calls } = makeDrizzleStub(
      { data: [], error: null },
      { configRows: [CONFIG] },
    );
    await handleTemplateWebhookChange(
      {
        field: 'message_template_status_update',
        value: {
          event: 'REJECTED',
          message_template_id: '556',
          message_template_name: 'spammy',
          reason: 'INVALID_FORMAT',
        },
        wabaId: 'WABA-1',
      },
      stub,
    );
    expect(calls[2].insert).toMatchObject({
      status: 'REJECTED',
      rejectionReason: 'INVALID_FORMAT',
      language: 'en_US',
    });
  });

  it('warns with the WABA id and inserts nothing when no config matches', async () => {
    const warn = vi.spyOn(console, 'warn');
    const { stub, calls } = makeDrizzleStub(
      { data: [], error: null },
      { configRows: [] },
    );
    await handleTemplateWebhookChange(
      {
        field: 'message_template_status_update',
        value: {
          event: 'APPROVED',
          message_template_id: '557',
          message_template_name: 'orphan',
        },
        wabaId: 'WABA-NOBODY',
      },
      stub,
    );
    expect(calls).toHaveLength(2); // update + config lookup, no insert
    expect(calls.some((c) => c.insert)).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
    const message = String(warn.mock.calls[0][0]);
    expect(message).toContain('WABA WABA-NOBODY');
    expect(message).toContain('557');
    expect(message).toContain('no whatsapp_config rows');
  });

  it('refuses to guess the tenant when several configs share the WABA id', async () => {
    const warn = vi.spyOn(console, 'warn');
    const { stub, calls } = makeDrizzleStub(
      { data: [], error: null },
      {
        configRows: [CONFIG, { accountId: 'acc-2', userId: 'admin-2' }],
      },
    );
    await handleTemplateWebhookChange(
      {
        field: 'message_template_status_update',
        value: {
          event: 'APPROVED',
          message_template_id: '558',
          message_template_name: 'shared',
        },
        wabaId: 'WABA-1',
      },
      stub,
    );
    expect(calls.some((c) => c.insert)).toBe(false);
    expect(String(warn.mock.calls[0][0])).toContain('2 whatsapp_config rows');
  });

  it('creates a stub when several phone numbers in the SAME account share the WABA id', async () => {
    const warn = vi.spyOn(console, 'warn');
    const { stub, calls } = makeDrizzleStub(
      { data: [], error: null },
      {
        configRows: [
          { accountId: 'acc-1', userId: 'admin-1', isDefault: false },
          { accountId: 'acc-1', userId: 'admin-1', isDefault: true },
        ],
      },
    );
    await handleTemplateWebhookChange(
      {
        field: 'message_template_status_update',
        value: {
          event: 'APPROVED',
          message_template_id: '558b',
          message_template_name: 'shared_same_account',
        },
        wabaId: 'WABA-1',
      },
      stub,
    );
    expect(calls.some((c) => c.insert)).toBe(true);
    expect(calls[2].insert).toMatchObject({
      accountId: 'acc-1',
      wabaId: 'WABA-1',
      name: 'shared_same_account',
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it('inserts a stub with qualityScore (and no status) for a 0-row quality update', async () => {
    const warn = vi.spyOn(console, 'warn');
    const { stub, calls } = makeDrizzleStub(
      { data: [], error: null },
      { configRows: [CONFIG] },
    );
    await handleTemplateWebhookChange(
      {
        field: 'message_template_quality_update',
        value: {
          message_template_id: '559',
          message_template_name: 'created_in_meta',
          message_template_language: 'en_US',
          previous_quality_score: 'UNKNOWN',
          new_quality_score: 'RED',
        },
        wabaId: 'WABA-1',
      },
      stub,
    );
    expect(calls[0].update).toEqual({ qualityScore: 'RED' });
    expect(calls[2].insert).toEqual({
      accountId: 'acc-1',
      userId: 'admin-1',
      wabaId: 'WABA-1',
      metaTemplateId: '559',
      name: 'created_in_meta',
      language: 'en_US',
      bodyText: '',
      qualityScore: 'RED',
    });
    // `status` is deliberately absent — the column default applies.
    expect(calls[2].insert).not.toHaveProperty('status');
    expect(warn).not.toHaveBeenCalled();
  });

  it('warns (with the WABA id) on a 0-row quality update when the tenant cannot be resolved', async () => {
    const warn = vi.spyOn(console, 'warn');
    const { stub, calls } = makeDrizzleStub(
      { data: [], error: null },
      { configRows: [] },
    );
    await handleTemplateWebhookChange(
      {
        field: 'message_template_quality_update',
        value: {
          message_template_id: '560',
          message_template_name: 'orphan',
          new_quality_score: 'GREEN',
        },
        wabaId: 'WABA-NOBODY',
      },
      stub,
    );
    expect(calls.some((c) => c.insert)).toBe(false);
    expect(String(warn.mock.calls[0][0])).toContain('quality update');
    expect(String(warn.mock.calls[0][0])).toContain('WABA WABA-NOBODY');
  });

  it('retries the update once when the stub insert hits a unique violation', async () => {
    const warn = vi.spyOn(console, 'warn');
    const { stub, calls } = makeDrizzleStub(
      { data: [], error: null },
      {
        configRows: [CONFIG],
        insertError: { message: 'duplicate key', code: '23505' },
        retrySelectResult: { data: [{ id: 'row-raced' }], error: null },
      },
    );
    await handleTemplateWebhookChange(
      {
        field: 'message_template_status_update',
        value: {
          event: 'PAUSED',
          message_template_id: '561',
          message_template_name: 'raced',
        },
        wabaId: 'WABA-1',
      },
      stub,
    );
    const updates = calls.filter((c) => c.update);
    expect(updates).toHaveLength(2);
    expect(updates[1].update).toEqual(updates[0].update);
    expect(updates[1].filter).toEqual({
      column: 'meta_template_id',
      value: '561',
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it('does not create a stub when the event has no template name', async () => {
    const warn = vi.spyOn(console, 'warn');
    const { stub, calls } = makeDrizzleStub(
      { data: [], error: null },
      { configRows: [CONFIG] },
    );
    await handleTemplateWebhookChange(
      {
        field: 'message_template_status_update',
        value: { event: 'APPROVED', message_template_id: '562' },
        wabaId: 'WABA-1',
      },
      stub,
    );
    expect(calls).toHaveLength(1);
    expect(String(warn.mock.calls[0][0])).toContain('no message_template_name');
  });
});

describe('handleTemplateWebhookChange — quality update', () => {
  it('sets qualityScore from new_quality_score', async () => {
    const { stub, calls } = makeDrizzleStub();
    await handleTemplateWebhookChange(
      {
        field: 'message_template_quality_update',
        value: {
          message_template_id: '99',
          previous_quality_score: 'GREEN',
          new_quality_score: 'YELLOW',
        },
      },
      stub,
    );
    expect(calls[0].update).toEqual({ qualityScore: 'YELLOW' });
    expect(calls[0].filter).toEqual({
      column: 'meta_template_id',
      value: '99',
    });
  });

  it('stores null for unrecognised quality scores', async () => {
    const { stub, calls } = makeDrizzleStub();
    await handleTemplateWebhookChange(
      {
        field: 'message_template_quality_update',
        value: {
          message_template_id: '99',
          new_quality_score: 'PURPLE', // not a real Meta value
        },
      },
      stub,
    );
    expect(calls[0].update).toEqual({ qualityScore: null });
  });
});

describe('handleTemplateWebhookChange — components update', () => {
  it('is an info-log no-op (does not write to DB)', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const { stub, calls } = makeDrizzleStub();
    await handleTemplateWebhookChange(
      {
        field: 'message_template_components_update',
        value: {
          message_template_id: '5',
          message_template_name: 'x',
        },
      },
      stub,
    );
    expect(calls).toHaveLength(0);
    expect(info).toHaveBeenCalled();
  });
});

describe('handleTemplateWebhookChange — unknown field', () => {
  it('is a defensive no-op', async () => {
    const { stub, calls } = makeDrizzleStub();
    await handleTemplateWebhookChange(
      // Pretend Meta added a new template_* field we don't know about.
      // The route handler pre-filters via isTemplateWebhookField, but
      // the dispatch should still be safe if the filter is bypassed.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      { field: 'message_template_future_field' as any, value: {} },
      stub,
    );
    expect(calls).toHaveLength(0);
  });
});
