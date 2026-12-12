import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import type { Db } from "@/db";
import { aiKnowledgeChunks } from "@/db/schema";
import type { AiConfig } from "./types";
import { chunkText } from "./chunk";
import { embedTexts, toVectorLiteral } from "./embeddings";

// ============================================================
// Knowledge base: ingest (chunk + optionally embed) and hybrid
// retrieve (semantic when an embeddings key is present, topped up with
// lexical full-text search).
// ============================================================

export interface IngestResult {
  keywordOnly: boolean;
  embedError: unknown;
}

const CHUNK_DELETE_BATCH = 100;

interface MatchRow {
  id: string;
  content: string;
}

/**
 * (Re)build the chunks for one document. Re-chunks the content and —
 * when the account has an embeddings key — embeds each chunk.
 */
export async function ingestDocument(
  db: Db,
  accountId: string,
  config: Pick<AiConfig, "embeddingsApiKey">,
  documentId: string,
  content: string,
  whatsappConfigId: string | null = null,
): Promise<IngestResult> {
  const chunks = chunkText(content);

  // Embed if a key is set, but DON'T let an embedding failure stop the
  // chunks from being stored: a failed embed must still leave the
  // document searchable lexically.
  let embeddings: number[][] | null = null;
  let embedError: unknown = null;
  if (config.embeddingsApiKey && chunks.length > 0) {
    try {
      embeddings = await embedTexts(config.embeddingsApiKey, chunks);
    } catch (err) {
      embedError = err;
    }
  }

  const previousChunks = await db
    .select({ id: aiKnowledgeChunks.id })
    .from(aiKnowledgeChunks)
    .where(eq(aiKnowledgeChunks.documentId, documentId));

  if (chunks.length > 0) {
    await db.insert(aiKnowledgeChunks).values(
      chunks.map((chunkContent, i) => ({
        documentId,
        accountId,
        whatsappConfigId: whatsappConfigId ?? null,
        chunkIndex: i,
        content: chunkContent,
        embedding: embeddings ? (embeddings[i] ?? null) : null,
      })),
    );
  }

  const previousIds = previousChunks.map((row) => row.id);
  for (let i = 0; i < previousIds.length; i += CHUNK_DELETE_BATCH) {
    const batch = previousIds.slice(i, i + CHUNK_DELETE_BATCH);
    await db
      .delete(aiKnowledgeChunks)
      .where(inArray(aiKnowledgeChunks.id, batch));
  }

  return { keywordOnly: embedError !== null, embedError };
}

/**
 * Retrieve up to `k` knowledge excerpts relevant to `queryText`.
 *
 * Semantic-primary when an embeddings key is configured (embed the
 * query → cosine-nearest chunks), then topped up with lexical full-text
 * matches to fill `k`. Lexical-only when there's no key. Best-effort:
 * any failure (no KB, embedding error, SQL error) degrades to fewer or
 * zero results and never throws into the draft / auto-reply path.
 */
export async function retrieveKnowledge(
  db: Db,
  accountId: string,
  config: Pick<AiConfig, "embeddingsApiKey">,
  queryText: string,
  k = 5,
  whatsappConfigId?: string | null,
): Promise<string[]> {
  const query = queryText.trim();
  if (!query || k <= 0) return [];

  // Skip everything when the account has no knowledge base — otherwise
  // every draft / auto-reply would pay for a query embedding + two queries
  // just to get [].
  try {
    const scopeWhere = whatsappConfigId
      ? and(
          eq(aiKnowledgeChunks.accountId, accountId),
          or(
            isNull(aiKnowledgeChunks.whatsappConfigId),
            eq(aiKnowledgeChunks.whatsappConfigId, whatsappConfigId),
          ),
        )
      : eq(aiKnowledgeChunks.accountId, accountId);
    const existing = await db
      .select({ id: aiKnowledgeChunks.id })
      .from(aiKnowledgeChunks)
      .where(scopeWhere)
      .limit(1);
    if (existing.length === 0) return [];
  } catch {
    return [];
  }

  const picked = new Map<string, string>(); // id → content, preserves order

  // Semantic path.
  if (config.embeddingsApiKey) {
    try {
      const [queryEmbedding] = await embedTexts(config.embeddingsApiKey, [
        query,
      ]);
      if (queryEmbedding) {
        const vectorLit = toVectorLiteral(queryEmbedding);
        const res = whatsappConfigId
          ? await db.execute<{ id: string; content: string }>(sql`
              SELECT id, content
              FROM public.match_ai_knowledge_semantic_scoped(${accountId}::uuid, ${vectorLit}::text, ${k}::integer, ${whatsappConfigId}::uuid)
            `)
          : await db.execute<{ id: string; content: string }>(sql`
              SELECT id, content
              FROM public.match_ai_knowledge_semantic(${accountId}::uuid, ${vectorLit}::text, ${k}::integer)
            `);
        for (const row of (res.rows ?? []) as MatchRow[]) {
          picked.set(row.id, row.content);
        }
      }
    } catch (err) {
      console.error(
        "[ai knowledge] semantic retrieval failed, falling back to FTS:",
        err,
      );
    }
  }

  // Lexical top-up (also the sole path when there's no embeddings key).
  if (picked.size < k) {
    try {
      const res = whatsappConfigId
        ? await db.execute<{ id: string; content: string }>(sql`
            SELECT id, content
            FROM public.match_ai_knowledge_fts_scoped(${accountId}::uuid, ${query}::text, ${k}::integer, ${whatsappConfigId}::uuid)
          `)
        : await db.execute<{ id: string; content: string }>(sql`
            SELECT id, content
            FROM public.match_ai_knowledge_fts(${accountId}::uuid, ${query}::text, ${k}::integer)
          `);
      for (const row of (res.rows ?? []) as MatchRow[]) {
        if (picked.size >= k) break;
        if (!picked.has(row.id)) picked.set(row.id, row.content);
      }
    } catch (err) {
      console.error("[ai knowledge] lexical retrieval failed:", err);
    }
  }

  return Array.from(picked.values()).slice(0, k);
}
