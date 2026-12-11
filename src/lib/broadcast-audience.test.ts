import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  countAudience,
  resolveAudienceContacts,
  type AudienceConfig,
} from './broadcast-audience';

describe('broadcast-audience client wrapper', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('counts CSV rows locally without a network request when no excludeTagIds are set', async () => {
    const audience: AudienceConfig = {
      type: 'csv',
      csvContacts: [{ phone: '+14155550123' }, { phone: '+14155550124' }],
    };
    expect(await countAudience(audience)).toBe(2);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('returns null for partially configured audiences without a network request', async () => {
    expect(await countAudience({ type: 'tags', tagIds: [] })).toBeNull();
    expect(
      await countAudience({
        type: 'custom_field',
        customField: { fieldId: 'f', operator: 'is', value: '' },
      }),
    ).toBeNull();
    expect(await countAudience({ type: 'csv' })).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('calls POST /api/broadcasts/audience with mode=count for server-evaluated audiences', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ count: 42 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const count = await countAudience({ type: 'all' });
    expect(count).toBe(42);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/broadcasts/audience',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ mode: 'count', audience: { type: 'all' } }),
      }),
    );
  });

  it('calls POST /api/broadcasts/audience with mode=resolve when resolving contacts', async () => {
    const payload = {
      contacts: [{ id: 'c1', phone: '+14155550123' }],
      customValues: { c1: { f1: 'Gold' } },
    };
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(payload), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const res = await resolveAudienceContacts({
      type: 'tags',
      tagIds: ['t1'],
    });
    expect(res).toEqual(payload);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/broadcasts/audience',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          mode: 'resolve',
          audience: { type: 'tags', tagIds: ['t1'] },
        }),
      }),
    );
  });
});
