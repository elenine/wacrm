import { getRequestScope, type WorkerEnvLike } from "./runtime-context";

/**
 * Read an environment variable/secret lazily from the current Cloudflare
 * Workers request scope (`env`), falling back to `process.env` in Node CLI
 * scripts and Vitest tests.
 *
 * Avoid reading secrets at module top level so Workers isolate boot never
 * captures missing or cross-environment values.
 */
export function getEnvValue(key: keyof WorkerEnvLike & string): string | undefined {
  const scope = getRequestScope();
  const fromScope = scope?.env?.[key];
  if (typeof fromScope === "string" && fromScope.length > 0) {
    return fromScope;
  }
  const fromProcess =
    typeof process !== "undefined" ? process.env?.[key] : undefined;
  return typeof fromProcess === "string" && fromProcess.length > 0
    ? fromProcess
    : undefined;
}

export function requireEnvValue(key: keyof WorkerEnvLike & string): string {
  const val = getEnvValue(key);
  if (!val) {
    throw new Error(`Missing required environment variable: ${key}`);
  }
  return val;
}

export function getMediaBucket(): R2Bucket | null {
  const scope = getRequestScope();
  return scope?.env?.MEDIA_BUCKET ?? null;
}

export function getRealtimeHubNamespace(): DurableObjectNamespace | null {
  const scope = getRequestScope();
  return scope?.env?.REALTIME_HUB ?? null;
}

export function getPublicSiteUrl(): string {
  return (
    getEnvValue("PUBLIC_SITE_URL") ??
    getEnvValue("NEXT_PUBLIC_SITE_URL") ??
    "http://localhost:5173"
  ).replace(/\/$/, "");
}

export function getR2PublicUrl(): string | null {
  const raw = getEnvValue("R2_PUBLIC_URL");
  return raw ? raw.replace(/\/$/, "") : null;
}

export {
  SUPPORTED_APP_LOCALES,
  getAppLocale,
  type AppLocale,
} from "@/lib/i18n/locale";
