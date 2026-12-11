import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildR2Key,
  getPublicObjectUrl,
  isAuthorizedPathForBucket,
  validateBucketUpload,
} from "./r2";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("validateBucketUpload", () => {
  it("accepts valid uploads and normalizes MIME parameters & casing", () => {
    expect(
      validateBucketUpload("chat-media", "AUDIO/OGG; codecs=opus", 1024),
    ).toEqual({
      ok: true,
      normalizedMime: "audio/ogg",
    });

    expect(validateBucketUpload("avatars", "image/png", 2 * 1024 * 1024)).toEqual({
      ok: true,
      normalizedMime: "image/png",
    });
  });

  it("rejects empty files with 400", () => {
    expect(validateBucketUpload("avatars", "image/png", 0)).toEqual({
      ok: false,
      error: "File is empty",
      status: 400,
    });
  });

  it("rejects oversized files per bucket limit with 413", () => {
    const avatarOver = validateBucketUpload(
      "avatars",
      "image/png",
      2 * 1024 * 1024 + 1,
    );
    expect(avatarOver).toEqual({
      ok: false,
      error: "File size exceeds 2 MB limit for avatars",
      status: 413,
    });

    const flowOver = validateBucketUpload(
      "flow-media",
      "video/mp4",
      16 * 1024 * 1024 + 1,
    );
    expect(flowOver).toEqual({
      ok: false,
      error: "File size exceeds 16 MB limit for flow-media",
      status: 413,
    });
  });

  it("rejects unsupported MIME types for the target bucket with 415", () => {
    expect(validateBucketUpload("avatars", "application/pdf", 512)).toEqual({
      ok: false,
      error: 'Unsupported file type "application/pdf" for avatars',
      status: 415,
    });

    expect(validateBucketUpload("flow-media", "audio/ogg", 512)).toEqual({
      ok: false,
      error: 'Unsupported file type "audio/ogg" for flow-media',
      status: 415,
    });

    expect(validateBucketUpload("chat-media", "", 512)).toEqual({
      ok: false,
      error: 'Unsupported file type "unknown" for chat-media',
      status: 415,
    });
  });
});

describe("buildR2Key", () => {
  it("joins bucket and relative path while stripping leading slashes", () => {
    expect(buildR2Key("avatars", "user-1/avatar.png")).toBe(
      "avatars/user-1/avatar.png",
    );
    expect(buildR2Key("chat-media", "///account-1/2026/file.pdf")).toBe(
      "chat-media/account-1/2026/file.pdf",
    );
  });
});

describe("isAuthorizedPathForBucket", () => {
  const ctx = { userId: "user-1", accountId: "acct-1" };

  it("scopes avatars to userId/ and media buckets to account-<accountId>/", () => {
    expect(
      isAuthorizedPathForBucket("avatars", "user-1/avatar.png", ctx),
    ).toBe(true);
    expect(
      isAuthorizedPathForBucket("avatars", "/user-1/avatar.png", ctx),
    ).toBe(true);
    expect(
      isAuthorizedPathForBucket("avatars", "user-2/avatar.png", ctx),
    ).toBe(false);

    expect(
      isAuthorizedPathForBucket("chat-media", "account-acct-1/photo.jpg", ctx),
    ).toBe(true);
    expect(
      isAuthorizedPathForBucket("flow-media", "account-acct-1/video.mp4", ctx),
    ).toBe(true);
    expect(
      isAuthorizedPathForBucket("chat-media", "account-acct-2/photo.jpg", ctx),
    ).toBe(false);
  });

  it("rejects empty paths and directory traversal attempts", () => {
    expect(isAuthorizedPathForBucket("avatars", "", ctx)).toBe(false);
    expect(isAuthorizedPathForBucket("avatars", "/", ctx)).toBe(false);
    expect(
      isAuthorizedPathForBucket("avatars", "user-1/../user-2/avatar.png", ctx),
    ).toBe(false);
    expect(
      isAuthorizedPathForBucket(
        "chat-media",
        "account-acct-1/../account-acct-2/secret.pdf",
        ctx,
      ),
    ).toBe(false);
  });
});

describe("getPublicObjectUrl", () => {
  it("uses R2_PUBLIC_URL when configured", () => {
    vi.stubEnv("R2_PUBLIC_URL", "https://media.example.com/");
    expect(getPublicObjectUrl("chat-media", "/account-1/img.png")).toBe(
      "https://media.example.com/chat-media/account-1/img.png",
    );
  });

  it("falls back to PUBLIC_SITE_URL /api/media route when R2_PUBLIC_URL is unset", () => {
    vi.stubEnv("R2_PUBLIC_URL", "");
    vi.stubEnv("PUBLIC_SITE_URL", "https://crm.example.com/");
    expect(getPublicObjectUrl("avatars", "user-1/a.png")).toBe(
      "https://crm.example.com/api/media/avatars/user-1/a.png",
    );
  });
});
