import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  existingIds: [] as string[],
  calls: [] as { type: string; payload?: unknown }[],
}));

vi.mock("@/db", () => ({
  getDb: () => ({
    select: () => ({
      from: () => ({
        where: async () => {
          h.calls.push({ type: "select" });
          return h.existingIds.map((id) => ({ id }));
        },
      }),
    }),
    insert: () => ({
      values: async (payload: unknown) => {
        h.calls.push({ type: "insert", payload });
        return [];
      },
    }),
    update: () => ({
      set: (payload: unknown) => ({
        where: async () => {
          h.calls.push({ type: "update", payload });
          return [];
        },
      }),
    }),
    delete: () => ({
      where: async () => {
        h.calls.push({ type: "delete" });
        return [];
      },
    }),
  }),
}));

const { flattenSteps, replaceSteps } = await import("./steps-tree");

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";
const FRESH = "44444444-4444-4444-8444-444444444444";

beforeEach(() => {
  h.existingIds = [];
  h.calls = [];
});

const writes = () => h.calls.filter((c) => c.type !== "select");
const insertedRows = () =>
  (writes().find((c) => c.type === "insert")?.payload ?? []) as {
    id: string;
    parentStepId: string | null;
    position: number;
  }[];

describe("replaceSteps", () => {
  it("keeps the ids of steps that survive a save", async () => {
    h.existingIds = [A, B, C];

    const err = await replaceSteps("auto1", [
      { id: A, step_type: "send_message", step_config: { text: "hi" } },
      {
        id: B,
        step_type: "condition",
        step_config: {},
        branches: {
          yes: [{ id: FRESH, step_type: "wait", step_config: {} }],
          no: [],
        },
      },
    ]);

    expect(err).toBeNull();
    expect(writes().map((c) => c.type)).toEqual([
      "insert",
      "update",
      "update",
      "delete",
    ]);
    expect(insertedRows().map((r) => r.id)).toEqual([FRESH]);
    expect(insertedRows()[0].parentStepId).toBe(B);
    expect(
      writes()
        .filter((c) => c.type === "update")
        .map((c) => (c.payload as { stepType: string }).stepType),
    ).toEqual(["send_message", "condition"]);
  });

  it("skips the delete when nothing was removed", async () => {
    h.existingIds = [A];

    await replaceSteps("auto1", [
      { id: A, step_type: "send_message", step_config: {} },
    ]);

    expect(writes().map((c) => c.type)).toEqual(["update"]);
  });

  it("deletes every step when the builder sends none", async () => {
    h.existingIds = [A, B];

    await replaceSteps("auto1", []);

    expect(writes().map((c) => c.type)).toEqual(["delete"]);
  });
});

describe("flattenSteps", () => {
  it("replaces malformed and duplicate ids with fresh ones", () => {
    const rows = flattenSteps("auto1", [
      { id: A, step_type: "send_message", step_config: {} },
      { id: A, step_type: "send_message", step_config: {} },
      { id: "not-a-uuid", step_type: "send_message", step_config: {} },
    ]);

    expect(rows[0].id).toBe(A);
    expect(rows[1].id).not.toBe(A);
    expect(rows[2].id).not.toBe("not-a-uuid");
    expect(rows.map((r) => r.position)).toEqual([0, 1, 2]);
  });
});
