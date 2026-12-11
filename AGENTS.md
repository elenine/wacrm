# Repository Rules (`wacrm`)

- **Framework:** TanStack Start + Vite + React 19 + Tailwind CSS v4 + `@cloudflare/vite-plugin` (`src/routes/`, `src/server.ts`, `wrangler.jsonc`).
- **Database:** Neon PostgreSQL + Drizzle ORM (`src/db/schema/`, `src/db/services/`, `src/db/index.ts` request-scoped `Pool`). Always scope multi-tenant queries explicitly by `accountId` and enforce role checks (`requireRole` / `getCurrentAccount`).
- **Storage & Realtime:** Cloudflare R2 (`MEDIA_BUCKET`, `src/lib/storage/r2.ts`) and Cloudflare Durable Objects (`AccountRealtimeHub` in `src/lib/realtime/hub.ts`).
- **Background Work & Crons:** Use `runInBackground(...)` from `src/lib/runtime-context.ts` (wired to `ctx.waitUntil`) and `src/lib/cron/runners.ts` (wired to Cloudflare Cron Triggers in `src/server.ts`).
- **i18n:** `use-intl` with ICU message catalogues in `messages/*.json`.
- **Security:** Never commit `.private/`, `.env*`, or `.dev.vars`, and never print raw secrets in output or logs.
