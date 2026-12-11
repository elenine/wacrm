import { Pool } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-serverless";
import * as schema from "./schema";
import { requireEnvValue } from "@/lib/env";
import { getRequestScope, type AppDb } from "@/lib/runtime-context";

export type Db = AppDb;
export { schema };

let nodePool: Pool | null = null;
let nodeDb: Db | null = null;

/**
 * Returns a Drizzle instance backed by `@neondatabase/serverless` `Pool`.
 *
 * Inside a Cloudflare Worker request (`requestScopeStorage`), a fresh `Pool` is
 * created lazily for that single request and closed inside `drainRequestScope`
 * after all `ctx.waitUntil` tasks settle. This avoids Cloudflare's
 * "Cannot perform I/O on behalf of a different request" error.
 *
 * Outside a request scope (CLI scripts / Node), reuses a singleton `Pool`
 * that can be closed via `closeNodeDb()`.
 */
export function getDb(): Db {
  const scope = getRequestScope();
  if (scope) {
    if (!scope.db) {
      const pool = new Pool({
        connectionString: requireEnvValue("DATABASE_URL"),
      });
      scope.pool = pool;
      scope.db = drizzle(pool, { schema });
    }
    return scope.db;
  }

  if (!nodeDb) {
    nodePool = new Pool({
      connectionString: requireEnvValue("DATABASE_URL"),
    });
    nodeDb = drizzle(nodePool, { schema });
  }
  return nodeDb;
}

export function createDbFromUrl(databaseUrl: string): {
  db: Db;
  pool: Pool;
} {
  const pool = new Pool({ connectionString: databaseUrl });
  const db = drizzle(pool, { schema });
  return { db, pool };
}

export async function closeNodeDb(): Promise<void> {
  if (nodePool) {
    await nodePool.end();
    nodePool = null;
    nodeDb = null;
  }
}
