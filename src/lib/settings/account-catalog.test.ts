import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchAccountTags, fetchAccountTemplates } from "./account-catalog";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("fetchAccountTemplates", () => {
  it("fetches /api/whatsapp/templates and unwraps templates array", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({
        templates: [{ id: "tpl-1", name: "hello" }],
      }),
    );

    const result = await fetchAccountTemplates();

    expect(fetchMock).toHaveBeenCalledWith("/api/whatsapp/templates", {
      credentials: "same-origin",
    });
    expect(result).toHaveLength(1);
  });
});

describe("fetchAccountTags", () => {
  it("fetches /api/tags and unwraps tags array", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({
        tags: [{ id: "tag-1", name: "VIP", color: "#3b82f6" }],
      }),
    );

    const result = await fetchAccountTags();

    expect(fetchMock).toHaveBeenCalledWith("/api/tags", {
      credentials: "same-origin",
    });
    expect(result).toHaveLength(1);
  });

  it("throws server error message on non-OK response", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({ error: "Unauthorized" }, { status: 401 }),
    );

    await expect(fetchAccountTags()).rejects.toThrow("Unauthorized");
  });
});
