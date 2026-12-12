import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { conversations } from "@/db/schema";
import { ForbiddenError } from "./account";
import {
  allowedConfigIds,
  buildNumberAccess,
  configFilterSql,
  hasMinNumberRole,
  isNumberRole,
  numberRoleRank,
  readRequestedScope,
  resolveScope,
  roleOnNumber,
} from "./number-access";

const SALES = "11111111-1111-4111-8111-111111111111";
const SUPPORT = "22222222-2222-4222-8222-222222222222";
const KANDY = "33333333-3333-4333-8333-333333333333";
const configs = [
  { id: SALES, isDefault: true },
  { id: SUPPORT, isDefault: false },
  { id: KANDY, isDefault: false },
];

const admin = buildNumberAccess({ accountRole: "admin", configs, grants: [] });
const owner = buildNumberAccess({ accountRole: "owner", configs, grants: [] });
const kasun = buildNumberAccess({
  accountRole: "agent",
  configs,
  grants: [{ whatsappConfigId: SALES, role: "agent" }],
});
const dilani = buildNumberAccess({
  accountRole: "viewer",
  configs,
  grants: [
    { whatsappConfigId: SUPPORT, role: "viewer" },
    { whatsappConfigId: KANDY, role: "viewer" },
  ],
});
const nobody = buildNumberAccess({ accountRole: "viewer", configs, grants: [] });

const dialect = new PgDialect();
const render = (sql: ReturnType<typeof configFilterSql>) =>
  sql ? dialect.sqlToQuery(sql) : null;

describe("number roles", () => {
  it("ranks viewer < agent < manager < admin", () => {
    expect(numberRoleRank("viewer")).toBeLessThan(numberRoleRank("agent"));
    expect(numberRoleRank("agent")).toBeLessThan(numberRoleRank("manager"));
    expect(numberRoleRank("manager")).toBeLessThan(numberRoleRank("admin"));
  });

  it("hasMinNumberRole handles null and thresholds", () => {
    expect(hasMinNumberRole(null, "viewer")).toBe(false);
    expect(hasMinNumberRole("viewer", "agent")).toBe(false);
    expect(hasMinNumberRole("agent", "agent")).toBe(true);
    expect(hasMinNumberRole("manager", "agent")).toBe(true);
    expect(hasMinNumberRole("admin", "manager")).toBe(true);
  });

  it("isNumberRole only accepts the three grant roles", () => {
    expect(isNumberRole("manager")).toBe(true);
    expect(isNumberRole("admin")).toBe(false);
    expect(isNumberRole(undefined)).toBe(false);
  });
});

describe("buildNumberAccess", () => {
  it("gives owners and admins every number with the admin role", () => {
    for (const a of [admin, owner]) {
      expect(a.isAdmin).toBe(true);
      expect(allowedConfigIds(a).sort()).toEqual([SALES, SUPPORT, KANDY].sort());
      expect(roleOnNumber(a, SUPPORT)).toBe("admin");
    }
  });

  it("limits members to their grants", () => {
    expect(kasun.isAdmin).toBe(false);
    expect(allowedConfigIds(kasun)).toEqual([SALES]);
    expect(roleOnNumber(kasun, SUPPORT)).toBeNull();
    expect(allowedConfigIds(dilani).sort()).toEqual([SUPPORT, KANDY].sort());
  });

  it("ignores grants for numbers that are not in the account", () => {
    const a = buildNumberAccess({
      accountRole: "agent",
      configs,
      grants: [{ whatsappConfigId: "99999999-9999-4999-8999-999999999999", role: "manager" }],
    });
    expect(allowedConfigIds(a)).toEqual([]);
  });

  it("filters by minimum role", () => {
    expect(allowedConfigIds(dilani, "agent")).toEqual([]);
    expect(allowedConfigIds(kasun, "agent")).toEqual([SALES]);
    expect(allowedConfigIds(kasun, "manager")).toEqual([]);
  });

  it("treats a missing number as the default number", () => {
    expect(admin.defaultConfigId).toBe(SALES);
    expect(roleOnNumber(kasun, null)).toBe("agent");
    expect(roleOnNumber(dilani, null)).toBeNull();
  });
});

describe("readRequestedScope", () => {
  const req = (qs: string) => new Request(`https://x.test/api/y${qs}`);
  it("reads ?wa= and the legacy ?whatsappConfigId=", () => {
    expect(readRequestedScope(req(`?wa=${SALES}`))).toBe(SALES);
    expect(readRequestedScope(req(`?whatsappConfigId=${SUPPORT}`))).toBe(SUPPORT);
  });
  it("treats absent, empty and 'all' as no specific scope", () => {
    expect(readRequestedScope(req(""))).toBeNull();
    expect(readRequestedScope(req("?wa="))).toBeNull();
    expect(readRequestedScope(req("?wa=all"))).toBeNull();
  });
});

describe("resolveScope", () => {
  it("returns all allowed numbers when nothing is requested", () => {
    expect(resolveScope(dilani, null)).toEqual({
      ids: expect.arrayContaining([SUPPORT, KANDY]),
      all: true,
    });
  });
  it("narrows to a requested allowed number", () => {
    expect(resolveScope(dilani, KANDY)).toEqual({ ids: [KANDY], all: false });
    expect(resolveScope(admin, SUPPORT)).toEqual({ ids: [SUPPORT], all: false });
  });
  it("throws ForbiddenError for a number the caller cannot access", () => {
    expect(() => resolveScope(kasun, SUPPORT)).toThrow(ForbiddenError);
    expect(() => resolveScope(kasun, "not-a-real-id")).toThrow(ForbiddenError);
  });
  it("gives users without any number an empty scope", () => {
    expect(resolveScope(nobody, null)).toEqual({ ids: [], all: true });
  });
});

describe("configFilterSql", () => {
  const col = conversations.whatsappConfigId;

  it("is a no-op for an admin looking at everything", () => {
    expect(configFilterSql(col, admin, resolveScope(admin, null))).toBeUndefined();
  });

  it("matches nothing when the caller has no numbers", () => {
    const q = render(configFilterSql(col, nobody, resolveScope(nobody, null)));
    expect(q?.sql).toBe("false");
  });

  it("filters a member to their numbers", () => {
    const q = render(configFilterSql(col, dilani, resolveScope(dilani, null)));
    expect(q?.sql).toContain('"whatsapp_config_id" in');
    expect(q?.params).toEqual(expect.arrayContaining([SUPPORT, KANDY]));
    expect(q?.sql).not.toContain("is null");
  });

  it("includes unassigned-number rows when the default number is in scope", () => {
    const q = render(configFilterSql(col, kasun, resolveScope(kasun, null)));
    expect(q?.sql).toContain("is null");
    expect(q?.params).toEqual([SALES]);
  });

  it("does not include null-number rows for a non-default number", () => {
    const q = render(configFilterSql(col, admin, resolveScope(admin, SUPPORT)));
    expect(q?.sql).not.toContain("is null");
    expect(q?.params).toEqual([SUPPORT]);
  });

  it("an admin narrowed to the default number still gets null-number rows", () => {
    const q = render(configFilterSql(col, admin, resolveScope(admin, SALES)));
    expect(q?.sql).toContain("is null");
  });
});

import {
  contactDeletableSql,
  contactVisibilityAliasSql,
  contactVisibilitySql,
} from "./number-access";

describe("contact visibility SQL", () => {
  const USER = "99999999-9999-4999-8999-999999999999";
  const q = (s: ReturnType<typeof contactVisibilitySql>) => {
    if (!s) return null;
    const r = dialect.sqlToQuery(s);
    return { ...r, sql: r.sql.toLowerCase() };
  };

  it("admins see and delete everything (no filter)", () => {
    expect(contactVisibilitySql(admin, USER)).toBeUndefined();
    expect(contactDeletableSql(owner, USER)).toBeUndefined();
  });

  it("members see own contacts plus contacts with a conversation on their numbers", () => {
    const r = q(contactVisibilitySql(dilani, USER));
    expect(r?.sql).toContain("exists");
    expect(r?.sql).toContain('"contacts"."user_id"');
    expect(r?.params).toEqual(expect.arrayContaining([SUPPORT, KANDY, USER]));
    expect(r?.sql).not.toContain("is null");
  });

  it("includes null-number conversations when the default number is accessible", () => {
    expect(q(contactVisibilitySql(kasun, USER))?.sql).toContain("is null");
  });

  it("a member with no numbers only sees contacts they created", () => {
    const r = q(contactVisibilitySql(nobody, USER));
    expect(r?.sql).not.toContain("exists");
    expect(r?.params).toEqual([USER]);
  });

  it("alias variant references the alias, not the table name", () => {
    const r = q(contactVisibilityAliasSql(kasun, USER, "c"));
    expect(r?.sql).toContain("c.user_id");
    expect(r?.sql).toContain("c.id");
    expect(r?.sql).not.toContain('"contacts"');
  });

  it("deletable requires every conversation to be on an agent+ number", () => {
    const r = q(contactDeletableSql(dilani, USER)); // viewer only → nothing deletable
    expect(r?.sql).toContain("not exists");
    expect(r?.sql).toContain("is not true");
    const k = q(contactDeletableSql(kasun, USER));
    expect(k?.params).toEqual(expect.arrayContaining([SALES]));
  });
});
