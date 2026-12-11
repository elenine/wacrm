import { AsyncLocalStorage } from "node:async_hooks";
import type { Pool } from "@neondatabase/serverless";
import type { drizzle } from "drizzle-orm/neon-serverless";
import type * as schema from "@/db/schema";

export type AppDb = ReturnType<typeof drizzle<typeof schema>>;

export interface WorkerEnvLike {
  DATABASE_URL?: string;
  JWT_SECRET?: string;
  ENCRYPTION_KEY?: string;
  META_APP_ID?: string;
  META_APP_SECRET?: string;
  AUTOMATION_CRON_SECRET?: string;
  PUBLIC_SITE_URL?: string;
  R2_PUBLIC_URL?: string;
  APP_LOCALE?: string;
  RESEND_API_KEY?: string;
  EMAIL_FROM?: string;
  MEDIA_BUCKET?: R2Bucket;
  REALTIME_HUB?: DurableObjectNamespace;
  [key: string]: unknown;
}

export interface RequestScope {
  env: WorkerEnvLike;
  ctx?: ExecutionContext;
  pool: Pool | null;
  db: AppDb | null;
  pendingTasks: Promise<unknown>[];
  pendingCookies: string[];
}

export const requestScopeStorage = new AsyncLocalStorage<RequestScope>();

export function getRequestScope(): RequestScope | undefined {
  return requestScopeStorage.getStore();
}

export function runWithRequestContext<T>(
  options: { env: WorkerEnvLike; ctx?: ExecutionContext },
  fn: () => Promise<T>,
): Promise<{ result: T; scope: RequestScope }> {
  const scope: RequestScope = {
    env: options.env,
    ctx: options.ctx,
    pool: null,
    db: null,
    pendingTasks: [],
    pendingCookies: [],
  };
  return requestScopeStorage.run(scope, async () => {
    const result = await fn();
    return { result, scope };
  });
}

/**
 * Schedule background work that must outlive the HTTP response (e.g. Meta
 * webhook processing, broadcast fan-out, realtime DO broadcasts, API key
 * last_used_at updates).
 *
 * Inside Cloudflare Workers `fetch`/`scheduled`, promises are collected on the
 * current request scope and passed to `ctx.waitUntil(...)` BEFORE the request's
 * Neon Pool is drained (`pool.end()`), preventing premature socket teardown.
 */
export function runInBackground(task: () => Promise<unknown>): void {
  const scope = requestScopeStorage.getStore();
  const promise = Promise.resolve()
    .then(task)
    .catch((err) => {
      console.error(
        JSON.stringify({
          level: "error",
          message: "background task failed",
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    });

  if (scope) {
    scope.pendingTasks.push(promise);
    return;
  }

  // Outside a Workers request scope (Node / Vitest fallback), keep the promise
  // handled so there are never unhandled rejections.
  void promise;
}

/**
 * Queue a Set-Cookie header on the current request scope so `src/server.ts`
 * attaches it to any response returned by TanStack Start or auth guards
 * (e.g. when a transparent refresh mints a new access JWT cookie).
 */
export function addResponseCookie(setCookieHeader: string): void {
  const scope = requestScopeStorage.getStore();
  if (scope) {
    scope.pendingCookies.push(setCookieHeader);
  }
}

/**
 * Drain all background tasks on `ctx.waitUntil(...)` and close the request's
 * Neon Pool only after every background task settles.
 */
export function drainRequestScope(scope: RequestScope): void {
  const finish = async () => {
    // Tasks may enqueue additional background tasks while running; drain in waves.
    while (scope.pendingTasks.length > 0) {
      const batch = scope.pendingTasks.splice(0, scope.pendingTasks.length);
      await Promise.allSettled(batch);
    }
    if (scope.pool) {
      await scope.pool.end().catch((err) => {
        console.error(
          JSON.stringify({
            level: "error",
            message: "failed to close Neon pool",
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      });
      scope.pool = null;
      scope.db = null;
    }
  };

  if (scope.ctx) {
    scope.ctx.waitUntil(finish());
  } else {
    void finish();
  }
}
