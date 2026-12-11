import { getTableName } from 'drizzle-orm'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  engineSendInteractiveButtons: vi.fn(),
  engineSendText: vi.fn(),
  dispatchInboundToAiReply: vi.fn(),
  state: {
    claimRows: [{ id: 'contact-1' }] as { id: string }[],
    contactUpdates: [] as {
      payload: Record<string, unknown>
      returned: boolean
    }[],
    lastText: [] as { senderType: string; contentText: string | null }[],
  },
}))

vi.mock('@/lib/flows/meta-send', () => ({
  engineSendInteractiveButtons: h.engineSendInteractiveButtons,
  engineSendText: h.engineSendText,
}))
vi.mock('@/lib/ai/auto-reply', () => ({
  dispatchInboundToAiReply: h.dispatchInboundToAiReply,
}))
vi.mock('@/db', () => ({
  getDb: () => ({
    select: () => ({
      from: (table: unknown) => {
        const name = getTableName(table as Parameters<typeof getTableName>[0])
        if (name === 'messages') {
          return {
            where: () => ({
              orderBy: () => ({
                limit: async () => h.state.lastText,
              }),
            }),
          }
        }
        throw new Error(`Unexpected select table: ${name}`)
      },
    }),
    update: (table: unknown) => {
      const name = getTableName(table as Parameters<typeof getTableName>[0])
      if (name !== 'contacts') {
        throw new Error(`Unexpected update table: ${name}`)
      }
      return {
        set: (payload: Record<string, unknown>) => {
          const record = { payload, returned: false }
          h.state.contactUpdates.push(record)
          return {
            where: () =>
              Object.assign(Promise.resolve([]), {
                returning: async () => {
                  record.returned = true
                  return h.state.claimRows
                },
              }),
          }
        },
      }
    },
  }),
}))

const { applyLanguageChoice, maybeSendLanguagePicker } = await import('./picker')

const BASE = {
  accountId: 'acct-1',
  configOwnerUserId: 'user-1',
  contactId: 'contact-1',
  conversationId: 'conv-1',
}

beforeEach(() => {
  h.engineSendInteractiveButtons.mockReset().mockResolvedValue({
    whatsapp_message_id: 'wamid.picker',
  })
  h.engineSendText.mockReset().mockResolvedValue({ whatsapp_message_id: 'wamid.ack' })
  h.dispatchInboundToAiReply.mockReset().mockResolvedValue(true)
  h.state.claimRows = [{ id: 'contact-1' }]
  h.state.contactUpdates = []
  h.state.lastText = []
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('maybeSendLanguagePicker', () => {
  it('claims the contact and sends the 3-button picker on first contact', async () => {
    const sent = await maybeSendLanguagePicker({ ...BASE, inboundText: 'hi, price?' })
    expect(sent).toBe(true)
    expect(h.state.contactUpdates[0].returned).toBe(true)
    expect(h.state.contactUpdates[0].payload.languagePromptedAt).toBeInstanceOf(Date)
    const call = h.engineSendInteractiveButtons.mock.calls[0][0]
    expect(call.buttons.map((b: { id: string }) => b.id)).toEqual([
      'wacrm_lang:en',
      'wacrm_lang:si',
      'wacrm_lang:ta',
    ])
  })

  it('does nothing when the contact was already prompted or has a language', async () => {
    h.state.claimRows = []
    const sent = await maybeSendLanguagePicker({ ...BASE, inboundText: 'hello' })
    expect(sent).toBe(false)
    expect(h.engineSendInteractiveButtons).not.toHaveBeenCalled()
  })

  it('always re-sends on the "language" keyword without claiming', async () => {
    h.state.claimRows = []
    const sent = await maybeSendLanguagePicker({ ...BASE, inboundText: 'Language' })
    expect(sent).toBe(true)
    expect(h.state.contactUpdates).toHaveLength(0)
    expect(h.engineSendInteractiveButtons).toHaveBeenCalledOnce()
  })

  it('releases the claim and lets the message through when the send fails', async () => {
    h.engineSendInteractiveButtons.mockRejectedValue(new Error('meta down'))
    const sent = await maybeSendLanguagePicker({ ...BASE, inboundText: 'hello' })
    expect(sent).toBe(false)
    expect(h.state.contactUpdates.at(-1)?.payload).toEqual({
      languagePromptedAt: null,
    })
  })
})

describe('applyLanguageChoice', () => {
  const ARGS = { ...BASE, language: 'si' as const, inboundMessageId: 'wamid.tap' }

  it('saves the language and lets the AI answer the held question', async () => {
    h.state.lastText = [{ senderType: 'customer', contentText: 'Do you deliver to Kandy?' }]
    await applyLanguageChoice(ARGS)
    expect(h.state.contactUpdates[0].payload).toEqual({ preferredLanguage: 'si' })
    expect(h.dispatchInboundToAiReply).toHaveBeenCalledWith(
      expect.objectContaining({ inboundMessageId: 'wamid.tap' }),
    )
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('confirms in the chosen language when the AI does not reply', async () => {
    h.state.lastText = [{ senderType: 'customer', contentText: 'Do you deliver?' }]
    h.dispatchInboundToAiReply.mockResolvedValue(false)
    await applyLanguageChoice(ARGS)
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'ස්තූතියි! අපි සිංහලෙන් කතා කරමු.' }),
    )
  })

  it('skips the AI when there is no unanswered question', async () => {
    h.state.lastText = [{ senderType: 'bot', contentText: 'Hello!' }]
    await applyLanguageChoice({ ...ARGS, language: 'ta' })
    expect(h.dispatchInboundToAiReply).not.toHaveBeenCalled()
    expect(h.engineSendText).toHaveBeenCalledOnce()
  })

  it('does not treat the "language" keyword as a question', async () => {
    h.state.lastText = [{ senderType: 'customer', contentText: 'language' }]
    await applyLanguageChoice(ARGS)
    expect(h.dispatchInboundToAiReply).not.toHaveBeenCalled()
  })
})
