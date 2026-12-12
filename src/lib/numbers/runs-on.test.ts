import { describe, expect, it } from "vitest";
import { DbServiceError } from "@/db/services/errors";
import { ForbiddenError } from "@/lib/auth/account";
import { buildNumberAccess } from "@/lib/auth/number-access";
import { runsOnNumber, scopesOverlap, validateRunsOn } from "./runs-on";
import { parseNumberSettingsPatch } from "./settings";

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const configs = [
  { id: A, isDefault: true },
  { id: B, isDefault: false },
  { id: C, isDefault: false },
];
const admin = buildNumberAccess({ accountRole: "admin", configs, grants: [] });
const manager = buildNumberAccess({
  accountRole: "agent",
  configs,
  grants: [
    { whatsappConfigId: A, role: "manager" },
    { whatsappConfigId: B, role: "agent" },
  ],
});

describe("runsOnNumber", () => {
  it("runs everywhere unless restricted", () => {
    expect(runsOnNumber({}, A)).toBe(true);
    expect(runsOnNumber({ applies_to_all_numbers: true, whatsapp_config_ids: [] }, B)).toBe(true);
  });
  it("matches only listed numbers when restricted", () => {
    const row = { applies_to_all_numbers: false, whatsapp_config_ids: [A] };
    expect(runsOnNumber(row, A)).toBe(true);
    expect(runsOnNumber(row, B)).toBe(false);
  });
  it("treats a missing number as the default number", () => {
    const row = { applies_to_all_numbers: false, whatsapp_config_ids: [A] };
    expect(runsOnNumber(row, null, A)).toBe(true);
    expect(runsOnNumber(row, null, B)).toBe(false);
    expect(runsOnNumber(row, null, null)).toBe(false);
  });
  it("a restricted row with no numbers runs nowhere", () => {
    expect(runsOnNumber({ applies_to_all_numbers: false, whatsapp_config_ids: [] }, A)).toBe(false);
  });
});

describe("validateRunsOn", () => {
  it("lets admins choose all numbers or a set", () => {
    expect(validateRunsOn(admin, { applies_to_all_numbers: true })).toEqual({
      appliesToAllNumbers: true,
      whatsappConfigIds: [],
    });
    expect(validateRunsOn(admin, { applies_to_all_numbers: false, whatsapp_config_ids: [B, B, C] })).toEqual({
      appliesToAllNumbers: false,
      whatsappConfigIds: [B, C],
    });
  });
  it("defaults admins to all numbers when nothing is sent", () => {
    expect(validateRunsOn(admin, {})).toEqual({ appliesToAllNumbers: true, whatsappConfigIds: [] });
  });
  it("forbids non-admins from choosing all numbers", () => {
    expect(() => validateRunsOn(manager, { applies_to_all_numbers: true })).toThrow(ForbiddenError);
  });
  it("requires manager on every chosen number", () => {
    expect(validateRunsOn(manager, { whatsapp_config_ids: [A] })).toEqual({
      appliesToAllNumbers: false,
      whatsappConfigIds: [A],
    });
    expect(() => validateRunsOn(manager, { whatsapp_config_ids: [A, B] })).toThrow(ForbiddenError);
    expect(() => validateRunsOn(manager, { whatsapp_config_ids: [C] })).toThrow(ForbiddenError);
  });
  it("uses the fallback numbers for non-admins that sent nothing", () => {
    expect(validateRunsOn(manager, {}, { fallbackIds: [A] }).whatsappConfigIds).toEqual([A]);
    expect(() => validateRunsOn(manager, {}, { fallbackIds: [] })).toThrow(DbServiceError);
  });
  it("rejects malformed or foreign ids and empty selections", () => {
    expect(() => validateRunsOn(admin, { whatsapp_config_ids: "x" })).toThrow(DbServiceError);
    expect(() => validateRunsOn(admin, { applies_to_all_numbers: false, whatsapp_config_ids: [] })).toThrow(DbServiceError);
    expect(() => validateRunsOn(admin, { whatsapp_config_ids: ["not-in-account"] })).toThrow(DbServiceError);
  });
});

describe("scopesOverlap", () => {
  const all = [A, B, C];
  it("detects shared numbers", () => {
    expect(scopesOverlap({ applies_to_all_numbers: true }, { applies_to_all_numbers: false, whatsapp_config_ids: [B] }, all)).toBe(true);
    expect(
      scopesOverlap(
        { applies_to_all_numbers: false, whatsapp_config_ids: [A] },
        { applies_to_all_numbers: false, whatsapp_config_ids: [B] },
        all,
      ),
    ).toBe(false);
  });
});

describe("parseNumberSettingsPatch", () => {
  it("only touches the supplied keys", () => {
    const r = parseNumberSettingsPatch({ color: "emerald", reply_target_minutes: 15 });
    expect(r).toEqual({ ok: true, patch: { color: "emerald", replyTargetMinutes: 15 } });
  });
  it("normalises blank text to null", () => {
    const r = parseNumberSettingsPatch({ away_message_text: "   ", welcome_message_text: "Hi" });
    expect(r).toEqual({
      ok: true,
      patch: { awayMessageText: null, welcomeMessageText: "Hi" },
    });
  });
  it("validates hours, timezone and modes", () => {
    expect(parseNumberSettingsPatch({ timezone: "Asia/Colombo", auto_assign_mode: "round_robin", welcome_mode: "flow" }).ok).toBe(true);
    expect(parseNumberSettingsPatch({ timezone: "Mars/Base" }).ok).toBe(false);
    expect(parseNumberSettingsPatch({ auto_assign_mode: "random" }).ok).toBe(false);
    expect(parseNumberSettingsPatch({ color: "pink" }).ok).toBe(false);
    expect(parseNumberSettingsPatch({ reply_target_minutes: 0 }).ok).toBe(false);
    expect(parseNumberSettingsPatch({ reply_target_minutes: null }).ok).toBe(true);
    expect(parseNumberSettingsPatch({ business_hours: { mon: [{ from: "10:00", to: "09:00" }] } }).ok).toBe(false);
    expect(parseNumberSettingsPatch({ welcome_flow_id: "nope" }).ok).toBe(false);
    expect(parseNumberSettingsPatch({ auto_assign_eligible_user_ids: [A, A] })).toEqual({
      ok: true,
      patch: { autoAssignEligibleUserIds: [A] },
    });
  });
});

describe("avatar url validation", () => {
  it("accepts https and same-origin paths, rejects other schemes", () => {
    expect(parseNumberSettingsPatch({ avatar_url: "https://cdn.test/a.png" }).ok).toBe(true);
    expect(parseNumberSettingsPatch({ avatar_url: "/api/media/a.png" }).ok).toBe(true);
    expect(parseNumberSettingsPatch({ avatar_url: null }).ok).toBe(true);
    expect(parseNumberSettingsPatch({ avatar_url: "javascript:alert(1)" }).ok).toBe(false);
    expect(parseNumberSettingsPatch({ avatar_url: "//evil.test/x" }).ok).toBe(false);
    expect(parseNumberSettingsPatch({ avatar_url: "http://insecure.test/x" }).ok).toBe(false);
  });
});

import { canEditRunsOn, canViewRunsOn, findKeywordConflicts } from "./runs-on";

describe("canViewRunsOn / canEditRunsOn", () => {
  const all = { applies_to_all_numbers: true };
  const onA = { applies_to_all_numbers: false, whatsapp_config_ids: [A] };
  const onAB = { applies_to_all_numbers: false, whatsapp_config_ids: [A, B] };
  const onC = { applies_to_all_numbers: false, whatsapp_config_ids: [C] };
  it("admins see and edit everything", () => {
    for (const r of [all, onA, onC]) {
      expect(canViewRunsOn(admin, r)).toBe(true);
      expect(canEditRunsOn(admin, r)).toBe(true);
    }
  });
  it("members see rows on their numbers and workspace-wide rows", () => {
    expect(canViewRunsOn(manager, all)).toBe(true);
    expect(canViewRunsOn(manager, onA)).toBe(true);
    expect(canViewRunsOn(manager, onC)).toBe(false);
  });
  it("members edit only rows whose every number they manage", () => {
    expect(canEditRunsOn(manager, onA)).toBe(true);
    expect(canEditRunsOn(manager, onAB)).toBe(false); // only agent on B
    expect(canEditRunsOn(manager, all)).toBe(false);
    expect(canEditRunsOn(manager, { applies_to_all_numbers: false, whatsapp_config_ids: [] })).toBe(false);
  });
});

describe("findKeywordConflicts", () => {
  const flow = (id: string, kws: string[], scope: RunsOnRow) => ({
    id,
    name: id,
    trigger_type: "keyword",
    trigger_config: { keywords: kws },
    ...scope,
  });
  type RunsOnRow = { applies_to_all_numbers?: boolean; whatsapp_config_ids?: string[] };
  const ids = [A, B, C];
  it("flags a shared keyword on an overlapping number (case-insensitive)", () => {
    const target = flow("new", ["Price"], { applies_to_all_numbers: false, whatsapp_config_ids: [A] });
    const other = flow("sales-faq", ["price", "cost"], { applies_to_all_numbers: false, whatsapp_config_ids: [A] });
    expect(findKeywordConflicts(target, [other], ids)).toEqual([{ flow_id: "sales-faq", name: "sales-faq", keyword: "price" }]);
  });
  it("ignores the same keyword on a different number", () => {
    const target = flow("new", ["price"], { applies_to_all_numbers: false, whatsapp_config_ids: [B] });
    const other = flow("sales-faq", ["price"], { applies_to_all_numbers: false, whatsapp_config_ids: [A] });
    expect(findKeywordConflicts(target, [other], ids)).toEqual([]);
  });
  it("workspace-wide flows overlap everything; non-keyword flows never conflict", () => {
    const target = flow("new", ["hi"], { applies_to_all_numbers: false, whatsapp_config_ids: [C] });
    const wide = flow("wide", ["hi"], { applies_to_all_numbers: true });
    const first = { id: "f", name: "f", trigger_type: "first_inbound_message", trigger_config: {}, applies_to_all_numbers: true };
    expect(findKeywordConflicts(target, [wide, first], ids).map((c) => c.flow_id)).toEqual(["wide"]);
    expect(findKeywordConflicts(target, [target], ids)).toEqual([]);
  });
});
