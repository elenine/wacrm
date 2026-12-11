import { beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetRateLimitForTests } from '@/lib/rate-limit';

let signedIn = true;
let callerRole = 'agent';

interface MockConversation {
  id: string;
  account_id: string;
  whatsapp_config_id: string | null;
}

interface MockMessage {
  id: string;
  conversation_id: string;
  sender_type: string;
  status: string;
  message_id: string | null;
  created_at: string;
}

interface MockConfig {
  id: string;
  phone_number_id: string;
  access_token: string;
  is_default: boolean;
  created_at: string;
}

let conversationsData: MockConversation[] = [];
let messagesData: MockMessage[] = [];
let configsData: MockConfig[] = [];
const messageUpdates: Array<{
  patch: Record<string, unknown>;
  filters: Record<string, unknown>;
}> = [];

const markMessageAsReadMock = vi.fn();

function makeSupabaseMock() {
  function builder(table: string) {
    let updatePatch: Record<string, unknown> | null = null;
    const eqFilters: Record<string, unknown> = {};
    const neqFilters: Record<string, unknown> = {};
    const lteFilters: Record<string, unknown> = {};

    const applyUpdate = () => {
      if (table !== 'messages' || !updatePatch) {
        return { data: null, error: null };
      }
      messageUpdates.push({
        patch: { ...updatePatch },
        filters: { eq: { ...eqFilters }, neq: { ...neqFilters }, lte: { ...lteFilters } },
      });
      for (const m of messagesData) {
        if (eqFilters.conversation_id && m.conversation_id !== eqFilters.conversation_id) continue;
        if (eqFilters.sender_type && m.sender_type !== eqFilters.sender_type) continue;
        if (neqFilters.status && m.status === neqFilters.status) continue;
        if (typeof lteFilters.created_at === 'string' && m.created_at > lteFilters.created_at) continue;
        Object.assign(m, updatePatch);
      }
      return { data: null, error: null };
    };

    const selectResult = () => {
      switch (table) {
        case 'profiles':
          return {
            data: { account_id: 'acct-1', account_role: callerRole },
            error: null,
          };
        case 'accounts':
          return { data: { id: 'acct-1', name: 'Acme' }, error: null };
        case 'conversations': {
          const match =
            conversationsData.find(
              (c) =>
                (!eqFilters.id || c.id === eqFilters.id) &&
                (!eqFilters.account_id || c.account_id === eqFilters.account_id),
            ) ?? null;
          return { data: match, error: null };
        }
        case 'messages': {
          const matches = messagesData
            .filter(
              (m) =>
                (!eqFilters.conversation_id || m.conversation_id === eqFilters.conversation_id) &&
                (!eqFilters.sender_type || m.sender_type === eqFilters.sender_type) &&
                (!neqFilters.status || m.status !== neqFilters.status) &&
                m.message_id !== null,
            )
            .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id));
          return { data: matches[0] ?? null, error: null };
        }
        case 'whatsapp_config':
          return { data: configsData, error: null };
        default:
          return { data: null, error: null };
      }
    };

    const b: Record<string, unknown> = {};
    const chain = () => b;
    b.select = vi.fn(chain);
    b.not = vi.fn(chain);
    b.order = vi.fn(chain);
    b.limit = vi.fn(chain);
    b.eq = vi.fn((col: string, val: unknown) => {
      eqFilters[col] = val;
      return b;
    });
    b.neq = vi.fn((col: string, val: unknown) => {
      neqFilters[col] = val;
      return b;
    });
    b.lte = vi.fn((col: string, val: unknown) => {
      lteFilters[col] = val;
      return b;
    });
    b.update = vi.fn((patch: Record<string, unknown>) => {
      updatePatch = patch;
      return b;
    });
    b.maybeSingle = vi.fn(async () => (updatePatch ? applyUpdate() : selectResult()));
    b.single = vi.fn(async () => (updatePatch ? applyUpdate() : selectResult()));
    b.then = (resolve: (v: unknown) => unknown) =>
      resolve(updatePatch ? applyUpdate() : selectResult());
    return b;
  }

  return {
    auth: {
      getUser: vi.fn(async () => ({
        data: { user: signedIn ? { id: 'user-1' } : null },
        error: signedIn ? null : { message: 'no session' },
      })),
    },
    from: vi.fn((table: string) => builder(table)),
  };
}

vi.mock('@/lib/supabase/server', () => ({
  createClient: vi.fn(async () => makeSupabaseMock()),
}));

vi.mock('@/lib/whatsapp/encryption', () => ({
  decrypt: vi.fn((cipher: string) => {
    if (cipher === 'corrupt') throw new Error('bad key');
    return `plain:${cipher}`;
  }),
}));

vi.mock('@/lib/whatsapp/meta-api', () => ({
  markMessageAsRead: markMessageAsReadMock,
}));

const { POST } = await import('./route');

function postRequest(body: unknown) {
  return new Request('http://localhost/api/whatsapp/read', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

describe('POST /api/whatsapp/read', () => {
  beforeEach(() => {
    __resetRateLimitForTests();
    signedIn = true;
    callerRole = 'agent';
    messageUpdates.length = 0;
    markMessageAsReadMock.mockReset();
    markMessageAsReadMock.mockResolvedValue(undefined);

    conversationsData = [
      { id: 'conv-1', account_id: 'acct-1', whatsapp_config_id: 'cfg-2' },
    ];
    configsData = [
      {
        id: 'cfg-1',
        phone_number_id: 'pn-default',
        access_token: 'tok-1',
        is_default: true,
        created_at: '2026-01-01T00:00:00Z',
      },
      {
        id: 'cfg-2',
        phone_number_id: 'pn-channel-2',
        access_token: 'tok-2',
        is_default: false,
        created_at: '2026-02-01T00:00:00Z',
      },
    ];
    messagesData = [
      {
        id: 'msg-old',
        conversation_id: 'conv-1',
        sender_type: 'customer',
        status: 'delivered',
        message_id: 'wamid.old',
        created_at: new Date(Date.now() - 120_000).toISOString(),
      },
      {
        id: 'msg-latest',
        conversation_id: 'conv-1',
        sender_type: 'customer',
        status: 'delivered',
        message_id: 'wamid.latest',
        created_at: new Date(Date.now() - 30_000).toISOString(),
      },
      {
        id: 'msg-agent',
        conversation_id: 'conv-1',
        sender_type: 'agent',
        status: 'sent',
        message_id: 'wamid.agent',
        created_at: new Date(Date.now() - 10_000).toISOString(),
      },
    ];
  });

  it('returns 401 when unauthenticated', async () => {
    signedIn = false;
    const res = await POST(postRequest({ conversation_id: 'conv-1' }));
    expect(res.status).toBe(401);
    expect(markMessageAsReadMock).not.toHaveBeenCalled();
  });

  it('returns 403 for viewer role and never calls Meta', async () => {
    callerRole = 'viewer';
    const res = await POST(postRequest({ conversation_id: 'conv-1' }));
    expect(res.status).toBe(403);
    expect(markMessageAsReadMock).not.toHaveBeenCalled();
  });

  it('returns 400 for invalid JSON or missing conversation_id', async () => {
    const badJson = await POST(postRequest('{not-json'));
    expect(badJson.status).toBe(400);

    const emptyId = await POST(postRequest({ conversation_id: '   ' }));
    expect(emptyId.status).toBe(400);

    const arrBody = await POST(postRequest(['conv-1']));
    expect(arrBody.status).toBe(400);
    expect(markMessageAsReadMock).not.toHaveBeenCalled();
  });

  it('returns 404 when conversation does not exist or belongs to another account', async () => {
    conversationsData = [
      { id: 'conv-foreign', account_id: 'acct-other', whatsapp_config_id: null },
    ];
    const res = await POST(postRequest({ conversation_id: 'conv-foreign' }));
    expect(res.status).toBe(404);
    expect(markMessageAsReadMock).not.toHaveBeenCalled();
  });

  it('returns 200 no_unread without calling Meta when no unread customer message exists', async () => {
    messagesData = messagesData.map((m) =>
      m.sender_type === 'customer' ? { ...m, status: 'read' } : m,
    );
    const res = await POST(postRequest({ conversation_id: 'conv-1' }));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      success: true,
      marked: false,
      reason: 'no_unread',
    });
    expect(markMessageAsReadMock).not.toHaveBeenCalled();
  });

  it('marks expired (>30 days) unread messages read locally without calling Meta', async () => {
    const fortyDaysAgo = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000).toISOString();
    messagesData = [
      {
        id: 'msg-ancient',
        conversation_id: 'conv-1',
        sender_type: 'customer',
        status: 'delivered',
        message_id: 'wamid.ancient',
        created_at: fortyDaysAgo,
      },
    ];

    const res = await POST(postRequest({ conversation_id: 'conv-1' }));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      success: true,
      marked: false,
      reason: 'expired',
    });
    expect(markMessageAsReadMock).not.toHaveBeenCalled();
    expect(messagesData[0].status).toBe('read');
  });

  it('resolves conversation whatsapp_config_id, calls Meta with latest unread wamid, and updates DB', async () => {
    const res = await POST(postRequest({ conversation_id: 'conv-1' }));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      success: true,
      marked: true,
      message_id: 'wamid.latest',
    });

    expect(markMessageAsReadMock).toHaveBeenCalledTimes(1);
    expect(markMessageAsReadMock).toHaveBeenCalledWith({
      phoneNumberId: 'pn-channel-2',
      accessToken: 'plain:tok-2',
      messageId: 'wamid.latest',
    });

    expect(messagesData.find((m) => m.id === 'msg-old')?.status).toBe('read');
    expect(messagesData.find((m) => m.id === 'msg-latest')?.status).toBe('read');
    // Agent messages must stay untouched.
    expect(messagesData.find((m) => m.id === 'msg-agent')?.status).toBe('sent');
  });

  it('returns 502 and leaves DB unread when Meta rejects the read receipt', async () => {
    markMessageAsReadMock.mockRejectedValue(new Error('Meta API error: 400'));

    const res = await POST(postRequest({ conversation_id: 'conv-1' }));
    expect(res.status).toBe(502);
    await expect(res.json()).resolves.toEqual({ error: 'Meta API error: 400' });

    expect(messageUpdates).toHaveLength(0);
    expect(messagesData.find((m) => m.id === 'msg-latest')?.status).toBe('delivered');
  });
});
