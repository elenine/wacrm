export const SUPPORTED_APP_LOCALES = ["en", "pt", "es", "ko"] as const;
export type AppLocale = (typeof SUPPORTED_APP_LOCALES)[number];

export function getAppLocale(): AppLocale {
  const fromProcess =
    typeof process !== "undefined"
      ? (process.env?.APP_LOCALE ?? process.env?.NEXT_PUBLIC_APP_LOCALE)
      : undefined;
  const raw = fromProcess ?? "en";
  return (SUPPORTED_APP_LOCALES as readonly string[]).includes(raw)
    ? (raw as AppLocale)
    : "en";
}
