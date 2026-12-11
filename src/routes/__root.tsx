import type { ReactNode } from "react";
import {
  HeadContent,
  Outlet,
  Scripts,
  createRootRoute,
} from "@tanstack/react-router";
import { IntlProvider } from "use-intl";
import activeMessages from "@app-messages";
import interFontCss from "@fontsource-variable/inter/index.css?url";
import globalsCss from "../styles/globals.css?url";
import { ThemeProvider } from "@/hooks/use-theme";
import { ThemedToaster } from "@/components/themed-toaster";
import { getAppLocale } from "@/lib/i18n/locale";
import { getT } from "@/lib/i18n/translate";
import {
  DEFAULT_MODE,
  DEFAULT_THEME,
  MODE_STORAGE_KEY,
  MODES,
  STORAGE_KEY,
  THEME_IDS,
} from "@/lib/themes";

const tMeta = getT("Metadata");

const THEME_BOOT_SCRIPT = `
(function(){
  var d = document.documentElement;
  try {
    var THEME_KEY = ${JSON.stringify(STORAGE_KEY)};
    var THEME_DEFAULT = ${JSON.stringify(DEFAULT_THEME)};
    var THEMES = ${JSON.stringify(THEME_IDS)};
    var savedTheme = localStorage.getItem(THEME_KEY);
    d.dataset.theme = THEMES.indexOf(savedTheme) !== -1 ? savedTheme : THEME_DEFAULT;

    var MODE_KEY = ${JSON.stringify(MODE_STORAGE_KEY)};
    var MODE_DEFAULT = ${JSON.stringify(DEFAULT_MODE)};
    var MODES = ${JSON.stringify(MODES)};
    var savedMode = localStorage.getItem(MODE_KEY);
    d.dataset.mode = MODES.indexOf(savedMode) !== -1 ? savedMode : MODE_DEFAULT;
  } catch (_e) {
    d.dataset.theme = ${JSON.stringify(DEFAULT_THEME)};
    d.dataset.mode = ${JSON.stringify(DEFAULT_MODE)};
  }
})();
`;

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "wacrm" },
      { name: "description", content: tMeta("description") },
      { name: "robots", content: "noindex, nofollow" },
      { name: "theme-color", content: "#020617" },
      { name: "color-scheme", content: "dark light" },
      {
        name: "format-detection",
        content: "email=no, address=no, telephone=no",
      },
    ],
    links: [
      { rel: "icon", type: "image/svg+xml", href: "/icon.svg" },
      { rel: "stylesheet", href: interFontCss },
      { rel: "stylesheet", href: globalsCss },
    ],
    scripts: [{ children: THEME_BOOT_SCRIPT }],
  }),
  component: RootComponent,
});

function RootComponent() {
  const locale = getAppLocale();

  return (
    <RootDocument locale={locale}>
      <IntlProvider
        locale={locale}
        messages={activeMessages as Record<string, unknown>}
        timeZone="UTC"
      >
        <ThemeProvider>
          <Outlet />
          <ThemedToaster />
        </ThemeProvider>
      </IntlProvider>
    </RootDocument>
  );
}

function RootDocument({
  children,
  locale,
}: {
  children: ReactNode;
  locale: string;
}) {
  return (
    <html
      lang={locale}
      data-theme={DEFAULT_THEME}
      data-mode={DEFAULT_MODE}
      className="h-full antialiased"
      suppressHydrationWarning
    >
      <head>
        <HeadContent />
      </head>
      <body className="min-h-full bg-background text-foreground font-sans">
        {children}
        <Scripts />
      </body>
    </html>
  );
}
