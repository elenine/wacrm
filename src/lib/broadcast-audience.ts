import { apiFetch } from '@/lib/api-client';
import type { Contact } from '@/types';

export type CustomFieldOperator = 'is' | 'is_not' | 'contains';

export interface CustomFieldFilter {
  fieldId: string;
  operator: CustomFieldOperator;
  value: string;
}

export type AudienceType = 'all' | 'tags' | 'custom_field' | 'csv';

export interface CsvAudienceRow {
  phone: string;
  name?: string;
}

export interface AudienceConfig {
  type: AudienceType;
  tagIds?: string[];
  customField?: CustomFieldFilter;
  csvContacts?: CsvAudienceRow[];
  excludeTagIds?: string[];
}

export interface ResolvedAudienceResult {
  contacts: Contact[];
  customValues: Record<string, Record<string, string>>;
}

export async function countAudience(
  audience: AudienceConfig,
): Promise<number | null> {
  if (audience.type === 'csv') {
    if (!audience.csvContacts || audience.csvContacts.length === 0) {
      return null;
    }
    if (!audience.excludeTagIds || audience.excludeTagIds.length === 0) {
      return audience.csvContacts.length;
    }
  }
  if (audience.type === 'tags' && (!audience.tagIds || audience.tagIds.length === 0)) {
    return null;
  }
  if (
    audience.type === 'custom_field' &&
    (!audience.customField?.fieldId || !audience.customField.value)
  ) {
    return null;
  }

  const res = await apiFetch<{ count: number | null }>('/api/broadcasts/audience', {
    method: 'POST',
    body: JSON.stringify({ mode: 'count', audience }),
  });
  return res.count ?? null;
}

export async function resolveAudienceContacts(
  audience: AudienceConfig,
): Promise<ResolvedAudienceResult> {
  return apiFetch<ResolvedAudienceResult>('/api/broadcasts/audience', {
    method: 'POST',
    body: JSON.stringify({ mode: 'resolve', audience }),
  });
}
