import { defineConfig } from "vite";
import { cloudflare } from "@cloudflare/vite-plugin";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const APP_LOCALE = ["en", "pt", "es", "ko"].includes(
  process.env.APP_LOCALE ?? "",
)
  ? (process.env.APP_LOCALE as string)
  : "en";

export default defineConfig({
  resolve: {
    tsconfigPaths: true,
    alias: {
      "@app-messages": new URL(`./messages/${APP_LOCALE}.json`, import.meta.url)
        .pathname,
    },
  },
  plugins: [
    cloudflare({ viteEnvironment: { name: "ssr" } }),
    tailwindcss(),
    tanstackStart(),
    viteReact(),
  ],
});
