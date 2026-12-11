import { and, eq } from 'drizzle-orm';
import type { Db } from '@/db';
import { messageTemplates } from '@/db/schema';
import { serializeTemplate } from '@/db/serializers';
import { isMessageTemplate } from '@/lib/whatsapp/template-row-guard';
import { extractTemplateVariables } from '@/lib/whatsapp/template-validators';
import type { MessageTemplate } from '@/types';

/**
 * Substitute `{{1}}`, `{{2}}`… or named `{{customer_name}}` placeholders
 * in a template body; `params` follow `extractTemplateVariables` order.
 * A placeholder with no corresponding param is left as-is rather than
 * blanked, so a caller that under-supplies params gets a visible `{{2}}`
 * instead of a silently truncated sentence.
 */
export function renderTemplateBody(body: string, params: string[]): string {
  const keys = extractTemplateVariables(body);
  return body.replace(/\{\{([A-Za-z0-9_]+)\}\}/g, (match, key: string) => {
    const idx = keys.indexOf(key);
    return (idx >= 0 ? params[idx] : undefined) ?? match;
  });
}

/**
 * Positional body values out of either param shape a caller may send:
 * the structured `{ body: [...] }` object the composer posts, or the
 * legacy flat array. Structured wins — `sendTemplateMessage` merges
 * them the same way, so what we render matches what Meta is sent.
 */
export function templateBodyParams(
  templateParams?: string[] | null,
  templateMessageParams?: unknown,
): string[] {
  const structured =
    templateMessageParams &&
    typeof templateMessageParams === 'object' &&
    Array.isArray((templateMessageParams as { body?: unknown }).body)
      ? ((templateMessageParams as { body: unknown[] }).body.filter(
          (v): v is string => typeof v === 'string',
        ) as string[])
      : null;

  if (structured && structured.length > 0) return structured;
  return Array.isArray(templateParams) ? templateParams : [];
}

/** `en_US` → `en`; used to match a request against a synced row. */
function baseLanguage(language: string): string {
  return language.toLowerCase().split(/[_-]/)[0];
}

export interface ResolvedTemplate {
  /** Best-matching local row, or null when the account has none. */
  row: MessageTemplate | null;
  /**
   * True when a row matched by name but failed the shape guard. Callers
   * surface their own error type — a malformed row would otherwise
   * crash deep inside the send-builder with an opaque TypeError.
   */
  malformed: boolean;
  /**
   * The language code to send to Meta: the caller's when they named
   * one, otherwise the matched row's, otherwise `en_US`.
   */
  language: string;
}

/**
 * Look up the `message_templates` row for a send, tolerant of the
 * `en` / `en_US` split.
 */
export async function resolveTemplateRow(
  db: Db,
  accountId: string,
  templateName: string,
  requestedLanguage?: string | null,
  wabaId?: string | null,
): Promise<ResolvedTemplate> {
  const data = await db
    .select()
    .from(messageTemplates)
    .where(
      and(
        eq(messageTemplates.accountId, accountId),
        eq(messageTemplates.name, templateName),
      ),
    );

  const allRows = data
    .map(serializeTemplate)
    .sort((a, b) => (a.language ?? '').localeCompare(b.language ?? ''));

  const rows = wabaId
    ? (() => {
        const exactWaba = allRows.filter((r) => r.waba_id === wabaId);
        return exactWaba.length > 0
          ? exactWaba
          : allRows.filter((r) => !r.waba_id);
      })()
    : allRows;

  const fallbackLanguage = requestedLanguage || 'en_US';

  if (rows.length === 0) {
    return { row: null, malformed: false, language: fallbackLanguage };
  }

  const pick = () => {
    if (requestedLanguage) {
      const wanted = requestedLanguage.toLowerCase();
      const exact = rows.find((r) => r.language?.toLowerCase() === wanted);
      if (exact) return exact;
      const wantedBase = baseLanguage(requestedLanguage);
      return rows.find(
        (r) => r.language && baseLanguage(r.language) === wantedBase,
      );
    }
    return (
      rows.find((r) => r.language === 'en_US') ??
      rows.find((r) => r.language === 'en') ??
      rows[0]
    );
  };

  const chosen = pick();
  if (!chosen) {
    return { row: null, malformed: false, language: fallbackLanguage };
  }

  if (!isMessageTemplate(chosen)) {
    return { row: null, malformed: true, language: fallbackLanguage };
  }

  return {
    row: chosen,
    malformed: false,
    language: requestedLanguage || chosen.language || 'en_US',
  };
}

export function templateContentText(
  row: MessageTemplate | null,
  params: string[],
  callerText?: string | null,
): string | null {
  if (callerText) return callerText;
  if (!row?.body_text) return null;
  return renderTemplateBody(row.body_text, params);
}

export function templateHeaderMediaUrl(
  row: MessageTemplate | null,
  templateMessageParams?: unknown,
): string | null {
  if (!row?.header_type || row.header_type === 'text') return null;
  const params =
    templateMessageParams && typeof templateMessageParams === 'object'
      ? (templateMessageParams as {
          headerMediaUrl?: unknown;
          headerMediaId?: unknown;
        })
      : {};
  if (typeof params.headerMediaUrl === 'string' && params.headerMediaUrl) {
    return params.headerMediaUrl;
  }
  if (typeof params.headerMediaId === 'string' && params.headerMediaId) {
    return null;
  }
  return row.header_media_url || null;
}
