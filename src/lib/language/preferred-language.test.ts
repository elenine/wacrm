import { describe, it, expect } from 'vitest'
import {
  LANGUAGE_META,
  LANGUAGE_PICKER_FOOTER,
  isLanguageChangeKeyword,
  isPreferredLanguage,
  languagePickerButtons,
  languageReplyId,
  parseLanguageReplyId,
  toPreferredLanguage,
} from './preferred-language'
import { buildSystemPrompt } from '@/lib/ai/defaults'

describe('preferred language helpers', () => {
  it('recognises only en / si / ta', () => {
    expect(isPreferredLanguage('en')).toBe(true)
    expect(isPreferredLanguage('si')).toBe(true)
    expect(isPreferredLanguage('ta')).toBe(true)
    expect(isPreferredLanguage('fr')).toBe(false)
    expect(isPreferredLanguage(null)).toBe(false)
    expect(toPreferredLanguage('xx')).toBeNull()
    expect(toPreferredLanguage('si')).toBe('si')
  })

  it('round-trips picker reply ids and ignores foreign ids', () => {
    expect(parseLanguageReplyId(languageReplyId('ta'))).toBe('ta')
    expect(parseLanguageReplyId('wacrm_lang:fr')).toBeNull()
    expect(parseLanguageReplyId('flow_btn_1')).toBeNull()
    expect(parseLanguageReplyId(null)).toBeNull()
  })

  it('builds three buttons within Meta limits', () => {
    const buttons = languagePickerButtons()
    expect(buttons.map((b) => b.title)).toEqual(['English', 'සිංහල', 'தமிழ்'])
    for (const b of buttons) {
      expect(b.title.length).toBeLessThanOrEqual(20)
      expect(b.id.length).toBeLessThanOrEqual(256)
    }
    expect(LANGUAGE_PICKER_FOOTER.length).toBeLessThanOrEqual(60)
  })

  it('detects change-language keywords only as the whole message', () => {
    expect(isLanguageChangeKeyword('Language')).toBe(true)
    expect(isLanguageChangeKeyword('  language! ')).toBe(true)
    expect(isLanguageChangeKeyword('භාෂාව')).toBe(true)
    expect(isLanguageChangeKeyword('மொழி')).toBe(true)
    expect(isLanguageChangeKeyword('what language do you speak?')).toBe(false)
    expect(isLanguageChangeKeyword('')).toBe(false)
    expect(isLanguageChangeKeyword(null)).toBe(false)
  })
})

describe('buildSystemPrompt preferred language', () => {
  it('mirrors the customer language when none is chosen', () => {
    const prompt = buildSystemPrompt({ userPrompt: null, mode: 'auto_reply' })
    expect(prompt).toContain('reply in the same language the customer is writing in')
  })

  it('pins replies to the chosen language', () => {
    const prompt = buildSystemPrompt({
      userPrompt: null,
      mode: 'draft',
      preferredLanguage: 'si',
    })
    expect(prompt).toContain('always reply in Sinhala')
    expect(prompt).toContain(LANGUAGE_META.si.nativeName)
    expect(prompt).not.toContain('reply in the same language the customer is writing in')
  })
})
