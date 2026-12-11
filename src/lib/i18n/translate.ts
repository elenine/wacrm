import { createTranslator } from "use-intl";
import activeMessages from "@app-messages";
import { getAppLocale } from "@/lib/i18n/locale";

type Catalogue = Record<string, unknown>;

export type TranslateValues = Record<string, string | number | Date>;
export type Translate = (key: string, values?: TranslateValues) => string;

/**
 * Translator for code that runs outside React — API route handlers,
 * validators shared by client and server, starter templates, and so on.
 */
export function getT(namespace: string): Translate {
  const locale = getAppLocale();
  const t = createTranslator({
    locale,
    messages: activeMessages as Catalogue,
    namespace: namespace as never,
  }) as unknown as (key: string, values?: TranslateValues) => string;
  return (key, values) => t(key, values);
}
