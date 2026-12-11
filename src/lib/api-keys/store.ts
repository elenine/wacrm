import { eq } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { accounts, apiKeys } from "@/db/schema";
import { ApiError } from "@/lib/api/v1/respond";
import { runInBackground } from "@/lib/runtime-context";

export interface ApiKeyRow {
  id: string;
  account_id: string;
  created_by: string | null;
  name: string;
  scopes: string[];
  expires_at: string | null;
  revoked_at: string | null;
}

export async function findActiveKeyByHash(
  hash: string,
  db: Db = getDb(),
): Promise<ApiKeyRow | null> {
  try {
    const [row] = await db
      .select({
        id: apiKeys.id,
        accountId: apiKeys.accountId,
        createdBy: apiKeys.createdBy,
        name: apiKeys.name,
        scopes: apiKeys.scopes,
        expiresAt: apiKeys.expiresAt,
        revokedAt: apiKeys.revokedAt,
      })
      .from(apiKeys)
      .where(eq(apiKeys.keyHash, hash))
      .limit(1);

    if (!row) return null;
    if (row.revokedAt) return null;
    if (row.expiresAt && row.expiresAt.getTime() <= Date.now()) {
      return null;
    }

    return {
      id: row.id,
      account_id: row.accountId,
      created_by: row.createdBy,
      name: row.name,
      scopes: row.scopes ?? [],
      expires_at: row.expiresAt?.toISOString() ?? null,
      revoked_at: null,
    };
  } catch (error) {
    console.error(
      "[api-keys/store] lookup error:",
      error instanceof Error ? error.message : error,
    );
    throw new ApiError(
      "unavailable",
      "API key verification is temporarily unavailable; retry shortly",
      503,
    );
  }
}

export async function getAccountName(
  accountId: string,
  db: Db = getDb(),
): Promise<string | null> {
  try {
    const [row] = await db
      .select({ name: accounts.name })
      .from(accounts)
      .where(eq(accounts.id, accountId))
      .limit(1);
    return row?.name ?? null;
  } catch {
    return null;
  }
}

export function touchLastUsed(id: string, db: Db = getDb()): void {
  runInBackground(async () => {
    try {
      await db
        .update(apiKeys)
        .set({ lastUsedAt: new Date() })
        .where(eq(apiKeys.id, id));
    } catch (err) {
      console.warn(
        "[api-keys/store] last_used_at bump failed:",
        err instanceof Error ? err.message : err,
      );
    }
  });
}
