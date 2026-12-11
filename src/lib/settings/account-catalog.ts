import type { MessageTemplate, Tag } from "@/types";

async function fetchCatalog<T>(url: string, key: string): Promise<T[]> {
  const response = await fetch(url, { credentials: "same-origin" });
  const payload = (await response.json().catch(() => null)) as
    | T[]
    | Record<string, unknown>
    | null;

  if (!response.ok) {
    const message =
      payload && !Array.isArray(payload) && typeof payload.error === "string"
        ? payload.error
        : `Failed to fetch ${url} (${response.status})`;
    throw new Error(message);
  }

  if (Array.isArray(payload)) return payload;
  if (payload && Array.isArray(payload[key])) return payload[key] as T[];
  if (payload && Array.isArray(payload.data)) return payload.data as T[];
  return [];
}

export function fetchAccountTemplates(): Promise<MessageTemplate[]> {
  return fetchCatalog<MessageTemplate>("/api/whatsapp/templates", "templates");
}

export function fetchAccountTags(): Promise<Tag[]> {
  return fetchCatalog<Tag>("/api/tags", "tags");
}
