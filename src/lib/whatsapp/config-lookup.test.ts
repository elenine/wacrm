import { describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  formatWhatsAppAccountLabel,
  listWhatsAppConfigs,
  resolveWhatsAppConfig,
  sortWhatsAppConfigs,
} from './config-lookup';

function makeDb(rows: unknown, error: { message: string } | null = null) {
  return {
    from: () => ({
      select: () => ({
        eq: () => Promise.resolve({ data: rows, error }),
      }),
    }),
  } as unknown as Pick<SupabaseClient, 'from'>;
}

describe('formatWhatsAppAccountLabel', () => {
  it('prefers label, then verified_name, then display_phone_number, then phone_number_id', () => {
    expect(
      formatWhatsAppAccountLabel({
        label: 'Sales',
        verified_name: 'Acme Inc',
        display_phone_number: '+1 555 0100',
        phone_number_id: '100',
      }),
    ).toBe('Sales');

    expect(
      formatWhatsAppAccountLabel({
        label: '   ',
        verified_name: 'Acme Support',
        display_phone_number: '+1 555 0101',
        phone_number_id: '101',
      }),
    ).toBe('Acme Support');

    expect(
      formatWhatsAppAccountLabel({
        label: null,
        verified_name: null,
        display_phone_number: '+1 555 0102',
        phone_number_id: '102',
      }),
    ).toBe('+1 555 0102');

    expect(
      formatWhatsAppAccountLabel({
        phone_number_id: '103',
      }),
    ).toBe('103');
  });
});

describe('sortWhatsAppConfigs', () => {
  it('places default first, then sorts by created_at ascending and id ascending', () => {
    const sorted = sortWhatsAppConfigs([
      { id: 'c-3', phone_number_id: '3', is_default: false, created_at: '2026-01-01T00:00:00Z' },
      { id: 'c-2', phone_number_id: '2', is_default: true, created_at: '2026-02-01T00:00:00Z' },
      { id: 'c-1', phone_number_id: '1', is_default: false, created_at: '2026-01-01T00:00:00Z' },
    ]);
    expect(sorted.map((c) => c.id)).toEqual(['c-2', 'c-1', 'c-3']);
  });
});

describe('listWhatsAppConfigs & resolveWhatsAppConfig', () => {
  const ROWS = [
    {
      id: 'cfg-secondary',
      phone_number_id: '222',
      waba_id: 'waba-2',
      status: 'connected',
      is_default: false,
      created_at: '2026-02-01T00:00:00Z',
    },
    {
      id: 'cfg-primary',
      phone_number_id: '111',
      waba_id: 'waba-1',
      status: 'connected',
      is_default: true,
      created_at: '2026-01-01T00:00:00Z',
    },
    {
      id: 'cfg-waba2-disconnected',
      phone_number_id: '333',
      waba_id: 'waba-2',
      status: 'disconnected',
      is_default: false,
      created_at: '2026-01-15T00:00:00Z',
    },
  ];

  it('lists sorted configs without using .single()', async () => {
    const { configs, error } = await listWhatsAppConfigs(makeDb(ROWS), 'acct-1');
    expect(error).toBeNull();
    expect(configs.map((c) => c.id)).toEqual([
      'cfg-primary',
      'cfg-waba2-disconnected',
      'cfg-secondary',
    ]);
  });

  it('returns default config when no selector is specified', async () => {
    const { config } = await resolveWhatsAppConfig(makeDb(ROWS), 'acct-1');
    expect(config?.id).toBe('cfg-primary');
  });

  it('resolves by configId and falls back to default when strict is false', async () => {
    const hit = await resolveWhatsAppConfig(makeDb(ROWS), 'acct-1', {
      configId: 'cfg-secondary',
    });
    expect(hit.config?.id).toBe('cfg-secondary');

    const fallback = await resolveWhatsAppConfig(makeDb(ROWS), 'acct-1', {
      configId: 'missing-id',
    });
    expect(fallback.config?.id).toBe('cfg-primary');

    const strictMiss = await resolveWhatsAppConfig(makeDb(ROWS), 'acct-1', {
      configId: 'missing-id',
      strict: true,
    });
    expect(strictMiss.config).toBeNull();
  });

  it('resolves by wabaId preferring connected configs', async () => {
    const hit = await resolveWhatsAppConfig(makeDb(ROWS), 'acct-1', {
      wabaId: 'waba-2',
    });
    expect(hit.config?.id).toBe('cfg-secondary');

    const strictMiss = await resolveWhatsAppConfig(makeDb(ROWS), 'acct-1', {
      wabaId: 'waba-unknown',
      strict: true,
    });
    expect(strictMiss.config).toBeNull();
  });

  it('returns null config on empty table or DB error', async () => {
    expect((await resolveWhatsAppConfig(makeDb([]), 'acct-1')).config).toBeNull();
    const errRes = await resolveWhatsAppConfig(makeDb(null, { message: 'boom' }), 'acct-1');
    expect(errRes.config).toBeNull();
    expect(errRes.error?.message).toBe('boom');
  });
});
