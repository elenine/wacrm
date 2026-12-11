export class ApiClientError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "ApiClientError";
    this.status = status;
    this.code = code;
  }
}

export async function apiFetch<T = unknown>(
  url: string,
  init: RequestInit = {},
): Promise<T> {
  const headers = new Headers(init.headers);
  if (
    init.body !== undefined &&
    !(init.body instanceof FormData) &&
    !headers.has("Content-Type")
  ) {
    headers.set("Content-Type", "application/json");
  }

  const response = await fetch(url, {
    ...init,
    headers,
    credentials: "same-origin",
  });

  const contentType = response.headers.get("content-type") ?? "";
  const isJson = contentType.includes("application/json");
  const payload = isJson
    ? await response.json().catch(() => ({}))
    : await response.text().catch(() => "");

  if (!response.ok) {
    const errObj =
      payload && typeof payload === "object"
        ? (payload as { error?: string | { message?: string; code?: string }; message?: string })
        : null;
    const message =
      (typeof errObj?.error === "string"
        ? errObj.error
        : errObj?.error?.message) ||
      errObj?.message ||
      (typeof payload === "string" && payload ? payload : `Request failed (${response.status})`);
    const code =
      typeof errObj?.error === "object" ? errObj.error?.code : undefined;
    throw new ApiClientError(message, response.status, code);
  }

  return payload as T;
}
