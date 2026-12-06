// ============================================================
// Customer preferred language (English / Sinhala / Tamil).
//
// Pure, dependency-free and client-safe: imported by the WhatsApp
// webhook (server), the AI prompt builder, and the inbox sidebar
// (browser). DB-touching helpers live in `./picker.ts`.
//
// Stored on `contacts.preferred_language` (migration 061).
// ============================================================

export const PREFERRED_LANGUAGES = ['en', 'si', 'ta'] as const

export type PreferredLanguage = (typeof PREFERRED_LANGUAGES)[number]

interface LanguageMeta {
  /** Native name — the WhatsApp button title (≤ 20 chars per Meta). */
  nativeName: string
  /** Compact label for the inbox badge buttons. */
  shortLabel: string
  /** English name, used in the AI system prompt. */
  englishName: string
  /** Confirmation sent after the customer picks this language, when
   *  no AI reply goes out in its place. */
  acknowledgement: string
}

export const LANGUAGE_META: Record<PreferredLanguage, LanguageMeta> = {
  en: {
    nativeName: 'English',
    shortLabel: 'EN',
    englishName: 'English',
    acknowledgement: "Thank you! We'll continue in English.",
  },
  si: {
    nativeName: 'සිංහල',
    shortLabel: 'සිං',
    englishName: 'Sinhala',
    acknowledgement: 'ස්තූතියි! අපි සිංහලෙන් කතා කරමු.',
  },
  ta: {
    nativeName: 'தமிழ்',
    shortLabel: 'தமி',
    englishName: 'Tamil',
    acknowledgement: 'நன்றி! நாங்கள் தமிழில் தொடர்கிறோம்.',
  },
}

/** Body of the WhatsApp picker message — one line per language so every
 *  customer can read it whatever they speak. */
export const LANGUAGE_PICKER_BODY = [
  'Please choose your preferred language.',
  'කරුණාකර ඔබ කැමති භාෂාව තෝරන්න.',
  'தயவுசெய்து உங்களுக்கு விருப்பமான மொழியைத் தேர்ந்தெடுக்கவும்.',
].join('\n')

/** Footer of the picker message (≤ 60 chars per Meta). */
export const LANGUAGE_PICKER_FOOTER = "Type 'language' anytime to change it"

/**
 * Prefix of the button reply ids the picker sends. Namespaced so a tap
 * can never collide with a Flow's or an automation's own button ids —
 * the webhook routes these taps here before Flows see them.
 */
export const LANGUAGE_REPLY_ID_PREFIX = 'wacrm_lang:'

export function isPreferredLanguage(value: unknown): value is PreferredLanguage {
  return (
    typeof value === 'string' &&
    (PREFERRED_LANGUAGES as readonly string[]).includes(value)
  )
}

/** Normalize a DB value to a known language, or null. */
export function toPreferredLanguage(value: unknown): PreferredLanguage | null {
  return isPreferredLanguage(value) ? value : null
}

export function languageReplyId(language: PreferredLanguage): string {
  return `${LANGUAGE_REPLY_ID_PREFIX}${language}`
}

/** The language a picker button tap selected, or null when the reply id
 *  isn't one of ours. */
export function parseLanguageReplyId(
  replyId: string | null | undefined,
): PreferredLanguage | null {
  if (!replyId || !replyId.startsWith(LANGUAGE_REPLY_ID_PREFIX)) return null
  return toPreferredLanguage(replyId.slice(LANGUAGE_REPLY_ID_PREFIX.length))
}

/** The three picker buttons, in display order. */
export function languagePickerButtons(): { id: string; title: string }[] {
  return PREFERRED_LANGUAGES.map((lang) => ({
    id: languageReplyId(lang),
    title: LANGUAGE_META[lang].nativeName,
  }))
}

/** Words a customer can send to get the picker again. */
const CHANGE_LANGUAGE_KEYWORDS = new Set([
  'language',
  'languages',
  'lang',
  'භාෂාව',
  'භාෂා',
  'மொழி',
])

/** True when the whole message is a "change my language" keyword
 *  (case-insensitive, surrounding punctuation ignored). */
export function isLanguageChangeKeyword(text: string | null | undefined): boolean {
  if (!text) return false
  const normalized = text
    .trim()
    .toLowerCase()
    .replace(/^[\s.!?,;:'"]+|[\s.!?,;:'"]+$/g, '')
  return CHANGE_LANGUAGE_KEYWORDS.has(normalized)
}
