import { supabaseAdmin } from '@/lib/flows/admin-client'
import {
  engineSendInteractiveButtons,
  engineSendText,
} from '@/lib/flows/meta-send'
import { dispatchInboundToAiReply } from '@/lib/ai/auto-reply'
import {
  LANGUAGE_META,
  LANGUAGE_PICKER_BODY,
  LANGUAGE_PICKER_FOOTER,
  isLanguageChangeKeyword,
  languagePickerButtons,
  type PreferredLanguage,
} from './preferred-language'

// ============================================================
// WhatsApp language picker — server side.
//
// Called from the WhatsApp webhook's `processMessage`:
//
//   - `applyLanguageChoice` when the customer taps one of the picker's
//     buttons (reply id `wacrm_lang:<code>`). Runs BEFORE Flows so a
//     waiting flow never mistakes the tap for its own menu answer.
//   - `maybeSendLanguagePicker` for any other inbound that no Flow /
//     waiting automation consumed, when the account has the picker on.
//
// Both own their try/catch and never throw — like the flow runner and
// the AI auto-reply, a failure here must not affect the webhook's 200.
// ============================================================

interface PickerArgs {
  accountId: string
  /** WhatsApp config owner — sender-of-record for outbound rows. */
  configOwnerUserId: string
  contactId: string
  conversationId: string
}

/**
 * Send the English / Sinhala / Tamil picker when either:
 *   - the customer typed a "change language" keyword, or
 *   - the contact has no language yet and has never been shown the
 *     picker (claimed atomically, so it goes out at most once even if
 *     two messages arrive together, and a customer who ignores it is
 *     not asked again on every message).
 *
 * Returns true when the picker was sent — the caller then treats the
 * message as consumed, so the AI doesn't answer before the customer has
 * chosen. The customer's original question stays in the thread and is
 * answered by `applyLanguageChoice` once they tap a language.
 */
export async function maybeSendLanguagePicker(
  args: PickerArgs & { inboundText: string },
): Promise<boolean> {
  const { accountId, contactId, inboundText } = args
  const db = supabaseAdmin()
  let claimed = false

  try {
    if (!isLanguageChangeKeyword(inboundText)) {
      const { data, error } = await db
        .from('contacts')
        .update({ language_prompted_at: new Date().toISOString() })
        .eq('id', contactId)
        .eq('account_id', accountId)
        .is('preferred_language', null)
        .is('language_prompted_at', null)
        .select('id')
      if (error) {
        console.error('[language picker] claim failed:', error)
        return false
      }
      if (!data || data.length === 0) return false
      claimed = true
    }

    await engineSendInteractiveButtons({
      accountId,
      userId: args.configOwnerUserId,
      conversationId: args.conversationId,
      contactId,
      bodyText: LANGUAGE_PICKER_BODY,
      footerText: LANGUAGE_PICKER_FOOTER,
      buttons: languagePickerButtons(),
    })
    return true
  } catch (err) {
    console.error('[language picker] send failed:', err)
    // Release the claim so the next message can try again rather than
    // the customer silently never being asked.
    if (claimed) {
      await db
        .from('contacts')
        .update({ language_prompted_at: null })
        .eq('id', contactId)
        .eq('account_id', accountId)
        .then(undefined, () => undefined)
    }
    return false
  }
}

/**
 * Handle a tap on one of the picker's buttons:
 *   1. save the language on the contact;
 *   2. if the customer asked something before choosing, let the AI
 *      auto-reply answer it now — in the chosen language;
 *   3. otherwise (or when the AI is off / handed off / not eligible)
 *      send a short confirmation in the chosen language.
 */
export async function applyLanguageChoice(
  args: PickerArgs & {
    language: PreferredLanguage
    /** Meta wamid of the tap — drives the AI's typing indicator and its
     *  "a newer message arrived" guard. */
    inboundMessageId: string
  },
): Promise<void> {
  const { accountId, contactId, conversationId, language } = args
  try {
    const db = supabaseAdmin()

    const { error: updateErr } = await db
      .from('contacts')
      .update({ preferred_language: language })
      .eq('id', contactId)
      .eq('account_id', accountId)
    if (updateErr) {
      console.error('[language picker] saving language failed:', updateErr)
    }

    let aiReplied = false
    if (await hasUnansweredCustomerQuestion(db, conversationId)) {
      aiReplied = await dispatchInboundToAiReply({
        accountId,
        conversationId,
        contactId,
        configOwnerUserId: args.configOwnerUserId,
        inboundMessageId: args.inboundMessageId,
      })
    }

    if (!aiReplied) {
      await engineSendText({
        accountId,
        userId: args.configOwnerUserId,
        conversationId,
        contactId,
        text: LANGUAGE_META[language].acknowledgement,
      })
    }
  } catch (err) {
    console.error('[language picker] applying choice failed:', err)
  }
}

/**
 * True when the most recent text message in the thread is from the
 * customer — i.e. they asked something that nobody has answered yet
 * (the picker itself is an interactive message, so it doesn't count).
 * A bare "language" keyword isn't a question worth answering.
 */
async function hasUnansweredCustomerQuestion(
  db: ReturnType<typeof supabaseAdmin>,
  conversationId: string,
): Promise<boolean> {
  const { data, error } = await db
    .from('messages')
    .select('sender_type, content_text')
    .eq('conversation_id', conversationId)
    .eq('content_type', 'text')
    .order('created_at', { ascending: false })
    .limit(1)
  if (error || !data || data.length === 0) return false
  const last = data[0] as { sender_type: string; content_text: string | null }
  return (
    last.sender_type === 'customer' &&
    Boolean(last.content_text?.trim()) &&
    !isLanguageChangeKeyword(last.content_text)
  )
}
