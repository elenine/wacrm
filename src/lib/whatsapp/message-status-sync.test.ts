import { describe, expect, it, vi } from 'vitest'
import type { Db } from '@/db'
import { pendingMessageStatuses } from '@/db/schema'

vi.mock('drizzle-orm', async (importOriginal) => {
  const actual = await importOriginal<typeof import('drizzle-orm')>()
  return {
    ...actual,
    eq: (col: { name?: string }, val: unknown) => ({ __op: 'eq', col: col?.name ?? String(col), val }),
    inArray: (col: { name?: string }, vals: unknown[]) => ({
      __op: 'inArray',
      col: col?.name ?? String(col),
      vals,
    }),
    lt: (col: { name?: string }, val: unknown) => ({ __op: 'lt', col: col?.name ?? String(col), val }),
    and: (...args: unknown[]) => ({ __op: 'and', args }),
  }
})

vi.mock('@/lib/realtime/publish', () => ({
  publishRealtimeEvent: vi.fn(),
}))

vi.mock('@/db/serializers', () => ({
  serializeMessage: (row: unknown) => row,
}))

import {
  applyMessageStatus,
  applyPendingMessageStatuses,
  type IncomingMessageStatus,
} from './message-status-sync'

type Row = Record<string, unknown>
type Cond =
  | { __op: 'eq'; col: string; val: unknown }
  | { __op: 'inArray'; col: string; vals: unknown[] }
  | { __op: 'lt'; col: string; val: unknown }
  | { __op: 'and'; args: Cond[] }

const SNAKE_TO_CAMEL: Record<string, string> = {
  account_id: 'accountId',
  conversation_id: 'conversationId',
  message_id: 'messageId',
  error_code: 'errorCode',
  error_title: 'errorTitle',
  error_details: 'errorDetails',
  status_at: 'statusAt',
  created_at: 'createdAt',
}

function readCol(row: Row, col: string): unknown {
  if (col in row) return row[col]
  const camel = SNAKE_TO_CAMEL[col]
  return camel ? row[camel] : undefined
}

function matchCond(row: Row, cond?: Cond): boolean {
  if (!cond) return true
  if (cond.__op === 'and') return cond.args.every((c) => matchCond(row, c))
  const v = readCol(row, cond.col)
  if (cond.__op === 'eq') return v === cond.val
  if (cond.__op === 'inArray') return cond.vals.includes(v)
  if (cond.__op === 'lt') {
    const rowTime = v instanceof Date ? v.getTime() : Date.parse(String(v))
    const cmpTime = cond.val instanceof Date ? cond.val.getTime() : Date.parse(String(cond.val))
    return rowTime < cmpTime
  }
  return true
}

function tableNameOf(table: unknown): 'messages' | 'pending_message_statuses' {
  return table === pendingMessageStatuses ? 'pending_message_statuses' : 'messages'
}

function fakeDb(tables: Record<string, Row[]>): Db {
  const rows = (name: string) => (tables[name] ??= [])

  return {
    select: () => ({
      from: (table: unknown) => {
        const name = tableNameOf(table)
        const execWhere = (cond: Cond) => {
          const matched = rows(name).filter((r) => matchCond(r, cond))
          if (name === 'messages') {
            return Promise.resolve(
              matched.map((r) => ({
                id: r.id,
                conversation_id: readCol(r, 'conversation_id'),
                status: r.status,
              })),
            )
          }
          return Promise.resolve(matched.map((r) => ({ ...r })))
        }
        return {
          innerJoin: () => ({ where: execWhere }),
          where: execWhere,
        }
      },
    }),
    update: (table: unknown) => {
      const name = tableNameOf(table)
      return {
        set: (patch: Row) => ({
          where: (cond: Cond) => ({
            returning: () => {
              const matched = rows(name).filter((r) => matchCond(r, cond))
              matched.forEach((r) => Object.assign(r, patch))
              return Promise.resolve(
                matched.map((r) => ({
                  ...r,
                  conversationId: readCol(r, 'conversation_id'),
                })),
              )
            },
          }),
        }),
      }
    },
    insert: (table: unknown) => {
      const name = tableNameOf(table)
      return {
        values: (val: Row) => ({
          onConflictDoNothing: () => {
            const exists = rows(name).some(
              (r) =>
                r.accountId === val.accountId &&
                r.wamid === val.wamid &&
                r.status === val.status,
            )
            if (!exists) rows(name).push({ createdAt: new Date(), ...val })
            return Promise.resolve([])
          },
        }),
      }
    },
    delete: (table: unknown) => {
      const name = tableNameOf(table)
      return {
        where: (cond: Cond) => {
          tables[name] = rows(name).filter((r) => !matchCond(r, cond))
          return Promise.resolve([])
        },
      }
    },
  } as unknown as Db
}

const status = (overrides: Partial<IncomingMessageStatus> = {}): IncomingMessageStatus => ({
  wamid: 'wamid.1',
  status: 'delivered',
  failure: null,
  statusAt: '2026-10-16T10:00:00.000Z',
  ...overrides,
})

function message(overrides: Row = {}): Row {
  return {
    id: 'm1',
    conversation_id: 'c1',
    account_id: 'acc-1',
    message_id: 'wamid.1',
    status: 'sent',
    ...overrides,
  }
}

describe('applyMessageStatus', () => {
  it('advances the row and reports it', async () => {
    const tables = { messages: [message()] }
    const advanced = await applyMessageStatus(fakeDb(tables), 'acc-1', status())
    expect(advanced).toEqual([{ id: 'm1', conversation_id: 'c1' }])
    expect(tables.messages[0].status).toBe('delivered')
  })

  it('ignores a delivered that arrives after read', async () => {
    const tables = { messages: [message({ status: 'read' })] }
    const advanced = await applyMessageStatus(fakeDb(tables), 'acc-1', status())
    expect(advanced).toEqual([])
    expect(tables.messages[0].status).toBe('read')
  })

  it('ignores a failed that arrives after read, keeping error columns empty', async () => {
    const tables = { messages: [message({ status: 'read' })] }
    await applyMessageStatus(
      fakeDb(tables),
      'acc-1',
      status({ status: 'failed', failure: { code: 131049, title: 'x', details: null } }),
    )
    expect(tables.messages[0].status).toBe('read')
    expect(tables.messages[0]).not.toHaveProperty('errorCode')
  })

  it('stores the failure reason alongside a valid failed status', async () => {
    const tables = { messages: [message()] }
    await applyMessageStatus(
      fakeDb(tables),
      'acc-1',
      status({ status: 'failed', failure: { code: 131049, title: 'Blocked', details: 'd' } }),
    )
    expect(tables.messages[0]).toMatchObject({
      status: 'failed',
      errorCode: 131049,
      errorTitle: 'Blocked',
      errorDetails: 'd',
    })
  })

  it('never touches the same wamid in another account', async () => {
    const tables = {
      messages: [message(), message({ id: 'm2', conversation_id: 'c2', account_id: 'acc-2' })],
    }
    await applyMessageStatus(fakeDb(tables), 'acc-1', status({ status: 'read' }))
    expect(tables.messages[0].status).toBe('read')
    expect(tables.messages[1].status).toBe('sent')
  })

  it('parks a status whose message row does not exist yet', async () => {
    const tables: Record<string, Row[]> = { messages: [] }
    const advanced = await applyMessageStatus(fakeDb(tables), 'acc-1', status({ status: 'failed' }))
    expect(advanced).toEqual([])
    expect(tables.pending_message_statuses).toEqual([
      expect.objectContaining({ accountId: 'acc-1', wamid: 'wamid.1', status: 'failed' }),
    ])
  })

  it('prunes parked statuses older than a day', async () => {
    const tables: Record<string, Row[]> = {
      messages: [],
      pending_message_statuses: [
        { accountId: 'acc-1', wamid: 'wamid.old', status: 'sent', createdAt: new Date('2000-01-01T00:00:00.000Z') },
      ],
    }
    await applyMessageStatus(fakeDb(tables), 'acc-1', status())
    expect(tables.pending_message_statuses.map((r) => r.wamid)).toEqual(['wamid.1'])
  })

  it('drops statuses outside the messages CHECK constraint', async () => {
    const tables: Record<string, Row[]> = { messages: [] }
    await applyMessageStatus(fakeDb(tables), 'acc-1', status({ status: 'deleted' }))
    expect(tables.pending_message_statuses).toBeUndefined()
  })
})

describe('applyPendingMessageStatuses', () => {
  it('applies a parked failure once the row is inserted, then clears it', async () => {
    const tables: Record<string, Row[]> = {
      messages: [message()],
      pending_message_statuses: [
        { accountId: 'acc-1', wamid: 'wamid.1', status: 'failed', errorCode: 131026, errorTitle: 'Undeliverable', errorDetails: null },
      ],
    }
    await applyPendingMessageStatuses(fakeDb(tables), 'acc-1', 'wamid.1')
    expect(tables.messages[0]).toMatchObject({ status: 'failed', errorCode: 131026 })
    expect(tables.pending_message_statuses).toEqual([])
  })

  it('folds several parked statuses forward-only', async () => {
    const tables: Record<string, Row[]> = {
      messages: [message()],
      pending_message_statuses: [
        { accountId: 'acc-1', wamid: 'wamid.1', status: 'read', errorCode: null, errorTitle: null, errorDetails: null },
        { accountId: 'acc-1', wamid: 'wamid.1', status: 'delivered', errorCode: null, errorTitle: null, errorDetails: null },
      ],
    }
    await applyPendingMessageStatuses(fakeDb(tables), 'acc-1', 'wamid.1')
    expect(tables.messages[0].status).toBe('read')
  })

  it('leaves another account’s parked status alone', async () => {
    const tables: Record<string, Row[]> = {
      messages: [message()],
      pending_message_statuses: [{ accountId: 'acc-2', wamid: 'wamid.1', status: 'read', errorCode: null, errorTitle: null, errorDetails: null }],
    }
    await applyPendingMessageStatuses(fakeDb(tables), 'acc-1', 'wamid.1')
    expect(tables.messages[0].status).toBe('sent')
    expect(tables.pending_message_statuses).toHaveLength(1)
  })
})
