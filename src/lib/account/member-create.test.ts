import { describe, expect, it } from "vitest";
import { DbServiceError } from "@/db/services/errors";
import {
  deriveMemberAccountRole,
  parseMemberCreateBody,
  parseNumberGrants,
} from "./member-create";

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const valid = [A, B];

const base = {
  full_name: "  Kasun Silva ",
  email: " Kasun@Example.COM ",
  password: "tmp-pass-1",
  workspace_role: "member",
  numbers: [{ whatsapp_config_id: A, role: "agent" }],
};

describe("parseNumberGrants", () => {
  it("parses and dedupes (last wins)", () => {
    expect(
      parseNumberGrants(
        [
          { whatsapp_config_id: A, role: "viewer" },
          { whatsapp_config_id: A, role: "manager" },
        ],
        valid,
      ),
    ).toEqual([{ whatsappConfigId: A, role: "manager" }]);
  });
  it("treats nothing as no grants", () => {
    expect(parseNumberGrants(undefined, valid)).toEqual([]);
  });
  it.each([
    ["not a list", "x"],
    ["unknown number", [{ whatsapp_config_id: "zzz", role: "agent" }]],
    ["admin role is not a grant", [{ whatsapp_config_id: A, role: "admin" }]],
    ["missing role", [{ whatsapp_config_id: A }]],
  ])("rejects %s", (_name, input) => {
    expect(() => parseNumberGrants(input, valid)).toThrow(DbServiceError);
  });
});

describe("deriveMemberAccountRole", () => {
  it("is agent with any agent/manager grant", () => {
    expect(deriveMemberAccountRole([{ role: "viewer" }, { role: "agent" }])).toBe("agent");
    expect(deriveMemberAccountRole([{ role: "manager" }])).toBe("agent");
  });
  it("is viewer when read-only everywhere (or no grants)", () => {
    expect(deriveMemberAccountRole([{ role: "viewer" }])).toBe("viewer");
    expect(deriveMemberAccountRole([])).toBe("viewer");
  });
});

describe("parseMemberCreateBody", () => {
  it("normalises a valid member", () => {
    expect(parseMemberCreateBody(base, valid)).toEqual({
      fullName: "Kasun Silva",
      email: "kasun@example.com",
      password: "tmp-pass-1",
      requirePasswordChange: true,
      workspaceRole: "member",
      grants: [{ whatsappConfigId: A, role: "agent" }],
    });
  });
  it("requires a password change unless explicitly disabled", () => {
    expect(parseMemberCreateBody({ ...base, require_password_change: false }, valid).requirePasswordChange).toBe(false);
  });
  it("admins ignore the numbers list", () => {
    const r = parseMemberCreateBody({ ...base, workspace_role: "admin", numbers: [] }, valid);
    expect(r.workspaceRole).toBe("admin");
    expect(r.grants).toEqual([]);
  });
  it("members need at least one number", () => {
    expect(() => parseMemberCreateBody({ ...base, numbers: [] }, valid)).toThrow(DbServiceError);
  });
  it.each([
    ["short password", { password: "abc" }],
    ["bad email", { email: "nope" }],
    ["no name", { full_name: "  " }],
    ["bad role", { workspace_role: "owner" }],
  ])("rejects %s", (_n, patch) => {
    expect(() => parseMemberCreateBody({ ...base, ...patch }, valid)).toThrow(DbServiceError);
  });
});
