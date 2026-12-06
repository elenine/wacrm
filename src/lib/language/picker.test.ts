import { describe, it, expect, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => ({
  engineSendInteractiveButtons: vi.fn(),
  engineSendText: vi.fn(),
  dispatchInboundToAiReply: vi.fn(),
  state: {
    claimRows: [{ id: 'contact-1' }] as { id: string }[],
    claimError: null as unknown,
    contactUpdates: [] as {
      payload: Record<string, unknown>
      isNull: string[]
    }[],
    lastText: [] as { sender_type: string; content_text: string | null }[],
  },
}))

vi.mock('@/lib/flows/meta-send', () => ({
  engineSendInteractiveButtons: h.engineSendInteractiveButtons,
  engineSendText: h.engineSendText,
}))
vi.mock('@/lib/ai/auto-reply', () => ({
  dispatchInboundToAiReply: h.dispatchInboundToAiReply,
}))
vi.mock('@/lib/flows/admin-client', () => ({
  supabaseAdmin: () => ({
    from: (table: string) => {
      if (table === 'messages') {
        const chain = {
          select: () => chain,
          eq: () => chain,
          order: () => chain,
          limit: () => Promise.resolve({ data: h.state.lastText, error: null }),
        }
        return chain
      }
      // contacts
      return {
        update: (payload: Record<string, unknown>) => {
          const record = { payload, isNull: [] as string[] }
          h.state.contactUpdates.push(record)
          const result = Promise.resolve({ error: null })
          const chain = Object.assign(result, {
            eq: () => chain,
            is: (column: string) => {
              record.isNull.push(column)
              return chain
            },
            select: () =>
              Promise.resolve({
                data: h.state.claimRows,
                error: h.state.claimError,
              }),
          })
          return chain
        },
      }
    },
  }),
}))

import { applyLanguageChoice, maybeSendLanguagePicker } from './picker'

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
  h.state.claimError = null
  h.state.contactUpdates = []
  h.state.lastText = []
})

describe('maybeSendLanguagePicker', () => {
  it('claims the contact and sends the 3-button picker on first contact', async () => {
    const sent = await maybeSendLanguagePicker({ ...BASE, inboundText: 'hi, price?' })
    expect(sent).toBe(true)
    expect(h.state.contactUpdates[0].isNull).toEqual([
      'preferred_language',
      'language_prompted_at',
    ])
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
      language_prompted_at: null,
    })
  })
})

describe('applyLanguageChoice', () => {
  const ARGS = { ...BASE, language: 'si' as const, inboundMessageId: 'wamid.tap' }

  it('saves the language and lets the AI answer the held question', async () => {
    h.state.lastText = [{ sender_type: 'customer', content_text: 'Do you deliver to Kandy?' }]
    await applyLanguageChoice(ARGS)
    expect(h.state.contactUpdates[0].payload).toEqual({ preferred_language: 'si' })
    expect(h.dispatchInboundToAiReply).toHaveBeenCalledWith(
      expect.objectContaining({ inboundMessageId: 'wamid.tap' }),
    )
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('confirms in the chosen language when the AI does not reply', async () => {
    h.state.lastText = [{ sender_type: 'customer', content_text: 'Do you deliver?' }]
    h.dispatchInboundToAiReply.mockResolvedValue(false)
    await applyLanguageChoice(ARGS)
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'ස්තූතියි! අපි සිංහලෙන් කතා කරමු.' }),
    )
  })

  it('skips the AI when there is no unanswered question', async () => {
    h.state.lastText = [{ sender_type: 'bot', content_text: 'Hello!' }]
    await applyLanguageChoice({ ...ARGS, language: 'ta' })
    expect(h.dispatchInboundToAiReply).not.toHaveBeenCalled()
    expect(h.engineSendText).toHaveBeenCalledOnce()
  })

  it('does not treat the "language" keyword as a question', async () => {
    h.state.lastText = [{ sender_type: 'customer', content_text: 'language' }]
    await applyLanguageChoice(ARGS)
    expect(h.dispatchInboundToAiReply).not.toHaveBeenCalled()
  })
})
