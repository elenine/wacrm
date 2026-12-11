import { describe, expect, it, vi } from 'vitest';
import type { Db } from '@/db';
import { contacts, conversations, whatsappConfig } from '@/db/schema';

vi.mock('@/lib/realtime/publish', () => ({
  publishRealtimeEvent: vi.fn(),
}));

vi.mock('@/db/serializers', () => ({
  serializeContact: (row: unknown) => row,
  serializeConversation: (row: unknown) => row,
  serializeWhatsappConfig: (row: unknown) => row,
}));

import { resolveConversationByPhone } from './resolve-conversation';
import { SendMessageError } from './send-message';

type ContactRow = { id: string; phone: string; name?: string | null };
type ConfigRow = {
  id?: string;
  user_id?: string;
  userId?: string;
  phone_number_id?: string;
  phoneNumberId?: string;
  is_default?: boolean;
  isDefault?: boolean;
  createdAt?: Date;
};

interface Script {
  config?: ConfigRow | null;
  configs?: ConfigRow[];
  contactCandidates?: ContactRow[];
  contactCandidatesByCall?: ContactRow[][];
  insertedContactId?: string;
  insertContactError?: { code?: string } | null;
  existingConversation?: { id: string } | null;
  existingConversationByCall?: ({ id: string } | null)[];
  insertedConversationId?: string;
  insertConversationError?: { code?: string } | null;
  updatedTables?: string[];
}

function makeDb(script: Script): Db {
  let contactLookupCalls = 0;
  let convLookupCalls = 0;

  return {
    select: () => ({
      from: (table: unknown) => {
        if (table === whatsappConfig) {
          const list = (
            script.configs ?? (script.config ? [script.config] : [])
          ).map((c, idx) => ({
            id: c.id ?? `cfg-${idx}`,
            userId: c.userId ?? c.user_id ?? 'owner-1',
            user_id: c.userId ?? c.user_id ?? 'owner-1',
            phoneNumberId: c.phoneNumberId ?? c.phone_number_id ?? 'pn-1',
            phone_number_id: c.phoneNumberId ?? c.phone_number_id ?? 'pn-1',
            isDefault: c.isDefault ?? c.is_default ?? true,
            is_default: c.isDefault ?? c.is_default ?? true,
            createdAt: c.createdAt ?? new Date('2026-01-01T00:00:00Z'),
          }));
          return {
            where: () => Promise.resolve(list),
          };
        }
        if (table === contacts) {
          return {
            where: () => {
              const data = script.contactCandidatesByCall
                ? (script.contactCandidatesByCall[contactLookupCalls] ?? [])
                : (script.contactCandidates ?? []);
              contactLookupCalls++;
              return Promise.resolve(data);
            },
          };
        }
        if (table === conversations) {
          return {
            where: () => ({
              orderBy: () => ({
                limit: () => {
                  const row = script.existingConversationByCall
                    ? (script.existingConversationByCall[convLookupCalls] ?? null)
                    : (script.existingConversation ?? null);
                  convLookupCalls++;
                  return Promise.resolve(row ? [row] : []);
                },
              }),
            }),
          };
        }
        return {
          where: () => ({
            limit: () => Promise.resolve([]),
          }),
        };
      },
    }),
    insert: (table: unknown) => ({
      values: () => ({
        returning: () => {
          if (table === contacts) {
            if (script.insertContactError) {
              return Promise.reject(script.insertContactError);
            }
            return Promise.resolve([{ id: script.insertedContactId }]);
          }
          if (table === conversations) {
            if (script.insertConversationError) {
              return Promise.reject(script.insertConversationError);
            }
            return Promise.resolve([{ id: script.insertedConversationId }]);
          }
          return Promise.resolve([]);
        },
      }),
    }),
    update: (table: unknown) => {
      script.updatedTables?.push(table === contacts ? 'contacts' : 'other');
      return {
        set: () => ({
          where: () => Promise.resolve([]),
        }),
      };
    },
  } as unknown as Db;
}

describe('resolveConversationByPhone', () => {
  it('rejects an invalid phone before any DB call', async () => {
    const db = {
      select() {
        throw new Error('should not query');
      },
    } as unknown as Db;
    await expect(
      resolveConversationByPhone(db, 'acct', 'not-a-phone')
    ).rejects.toBeInstanceOf(SendMessageError);
  });

  it('rejects a national-format number (no leading +) before any DB call (#586)', async () => {
    const db = {
      select() {
        throw new Error('should not query');
      },
    } as unknown as Db;
    await expect(
      resolveConversationByPhone(db, 'acct', '4155551212')
    ).rejects.toMatchObject({ code: 'bad_request', status: 400 });
    await expect(
      resolveConversationByPhone(db, 'acct', '14155550123')
    ).rejects.toMatchObject({ code: 'bad_request', status: 400 });
  });

  it('fails with whatsapp_not_configured when no config owner exists', async () => {
    const db = makeDb({ config: null });
    await resolveConversationByPhone(db, 'acct', '+14155550123').catch(
      (e: SendMessageError) => {
        expect(e.code).toBe('whatsapp_not_configured');
        expect(e.status).toBe(400);
      }
    );
    await expect(
      resolveConversationByPhone(db, 'acct', '+14155550123')
    ).rejects.toBeInstanceOf(SendMessageError);
  });

  it('returns the existing contact + conversation without creating', async () => {
    const db = makeDb({
      config: { user_id: 'owner-1' },
      contactCandidates: [{ id: 'c1', phone: '14155550123' }],
      existingConversation: { id: 'cv1' },
    });
    const res = await resolveConversationByPhone(
      db,
      'acct',
      '+1 (415) 555-0123'
    );
    expect(res).toEqual({
      conversationId: 'cv1',
      contactId: 'c1',
      contactCreated: false,
      conversationCreated: false,
    });
  });

  it('creates contact + conversation when none exist', async () => {
    const db = makeDb({
      config: { user_id: 'owner-1' },
      contactCandidates: [],
      insertedContactId: 'c2',
      existingConversation: null,
      insertedConversationId: 'cv2',
    });
    const res = await resolveConversationByPhone(
      db,
      'acct',
      '+14155550199',
      'Jane'
    );
    expect(res).toEqual({
      conversationId: 'cv2',
      contactId: 'c2',
      contactCreated: true,
      conversationCreated: true,
    });
  });

  it('never renames an existing contact when a name is passed', async () => {
    const updatedTables: string[] = [];
    const db = makeDb({
      config: { user_id: 'owner-1' },
      contactCandidates: [{ id: 'c1', phone: '14155550123', name: 'Jane Doe' }],
      existingConversation: { id: 'cv1' },
      updatedTables,
    });
    const res = await resolveConversationByPhone(
      db,
      'acct',
      '+14155550123',
      'Somebody Else'
    );
    expect(res.contactId).toBe('c1');
    expect(updatedTables).toEqual([]);
  });

  it('reports a newly created conversation for an existing contact', async () => {
    const db = makeDb({
      config: { user_id: 'owner-1' },
      contactCandidates: [{ id: 'c1', phone: '14155550123' }],
      existingConversation: null,
      insertedConversationId: 'cv-new',
    });
    const res = await resolveConversationByPhone(db, 'acct', '+14155550123');
    expect(res).toEqual({
      conversationId: 'cv-new',
      contactId: 'c1',
      contactCreated: false,
      conversationCreated: true,
    });
  });

  it('re-resolves an existing contact when the insert loses a unique race', async () => {
    // First lookup misses (→ we attempt an insert), the insert hits a
    // 23505 unique violation, and the post-race re-lookup now returns
    // the row a concurrent writer created.
    const db = makeDb({
      config: { user_id: 'owner-1' },
      contactCandidatesByCall: [[], [{ id: 'c-raced', phone: '14155550123' }]],
      insertContactError: { code: '23505' },
      existingConversation: { id: 'cv-raced' },
    });
    const res = await resolveConversationByPhone(db, 'acct', '+14155550123');
    expect(res.contactId).toBe('c-raced');
    expect(res.contactCreated).toBe(false);
    expect(res.conversationId).toBe('cv-raced');
    expect(res.conversationCreated).toBe(false);
  });

  it('re-resolves the conversation when the insert loses a unique race', async () => {
    // Existing contact, conversation lookup misses first (→ attempt an
    // insert), the insert hits a 23505 from a concurrent create, and the
    // post-race re-lookup returns the winning conversation — no duplicate
    // conversation is created (issue #363).
    const db = makeDb({
      config: { user_id: 'owner-1' },
      contactCandidates: [{ id: 'c1', phone: '14155550123' }],
      existingConversationByCall: [null, { id: 'cv-raced' }],
      insertConversationError: { code: '23505' },
    });
    const res = await resolveConversationByPhone(db, 'acct', '+14155550123');
    expect(res).toEqual({
      conversationId: 'cv-raced',
      contactId: 'c1',
      contactCreated: false,
      conversationCreated: false,
    });
  });

  it('rejects an unknown whatsappConfigId in strict mode', async () => {
    const db = makeDb({
      configs: [{ id: 'cfg-1', user_id: 'owner-1', phone_number_id: 'pn-1', is_default: true }],
      contactCandidates: [{ id: 'c1', phone: '14155550123' }],
    });
    await expect(
      resolveConversationByPhone(db, 'acct', '+14155550123', null, 'cfg-missing')
    ).rejects.toMatchObject({ code: 'whatsapp_not_configured', status: 400 });
  });
});
