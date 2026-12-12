import { describe, expect, it } from "vitest";
import {
  isOpenAt,
  isValidTimeZone,
  localParts,
  parseBusinessHours,
  parseClosedDates,
  type HoursSettings,
} from "./business-hours";
import { pickLeastBusy, pickRoundRobin } from "./auto-assign";
import { isNumberColor, nextNumberColor, numberColorClass } from "./colors";

const weekdays: HoursSettings = {
  timezone: "Asia/Colombo",
  businessHoursEnabled: true,
  businessHours: {
    mon: [{ from: "09:00", to: "17:00" }],
    tue: [{ from: "09:00", to: "17:00" }],
    wed: [
      { from: "09:00", to: "12:00" },
      { from: "13:00", to: "17:00" },
    ],
  },
  closedDates: ["2026-12-14"],
};

describe("parseBusinessHours", () => {
  it("accepts valid ranges and drops empty days", () => {
    const r = parseBusinessHours({ mon: [{ from: "09:00", to: "17:00" }], tue: [] });
    expect(r).toEqual({ ok: true, value: { mon: [{ from: "09:00", to: "17:00" }] } });
  });
  it("treats null/undefined as no hours", () => {
    expect(parseBusinessHours(null)).toEqual({ ok: true, value: {} });
  });
  it.each([
    [{ funday: [] }],
    [{ mon: "09:00-17:00" }],
    [{ mon: [{ from: "9:00", to: "17:00" }] }],
    [{ mon: [{ from: "17:00", to: "09:00" }] }],
    [{ mon: [{ from: "09:00", to: "12:00" }, { from: "11:00", to: "15:00" }] }],
    [{ mon: [1, 2, 3, 4].map((h) => ({ from: `0${h}:00`, to: `0${h}:30` })) }],
  ])("rejects %j", (input) => {
    expect(parseBusinessHours(input).ok).toBe(false);
  });
});

describe("parseClosedDates", () => {
  it("sorts and dedupes", () => {
    expect(parseClosedDates(["2026-12-25", "2026-01-01", "2026-12-25"])).toEqual({
      ok: true,
      value: ["2026-01-01", "2026-12-25"],
    });
  });
  it("rejects malformed dates", () => {
    expect(parseClosedDates(["25/12/2026"]).ok).toBe(false);
    expect(parseClosedDates("2026-12-25").ok).toBe(false);
  });
});

describe("isValidTimeZone", () => {
  it("accepts IANA names only", () => {
    expect(isValidTimeZone("Asia/Colombo")).toBe(true);
    expect(isValidTimeZone("Mars/Olympus")).toBe(false);
    expect(isValidTimeZone("")).toBe(false);
  });
});

describe("localParts", () => {
  it("converts to the number's wall-clock (UTC+05:30)", () => {
    // 2026-12-14 is a Monday. 03:30Z = 09:00 in Colombo.
    const p = localParts(new Date("2026-12-14T03:30:00Z"), "Asia/Colombo");
    expect(p).toEqual({ day: "mon", minutes: 9 * 60, ymd: "2026-12-14" });
  });
  it("rolls the date over across timezones", () => {
    // 20:00Z Sunday is already Monday 01:30 in Colombo.
    const p = localParts(new Date("2026-12-13T20:00:00Z"), "Asia/Colombo");
    expect(p.day).toBe("mon");
    expect(p.ymd).toBe("2026-12-14");
  });
});

describe("isOpenAt", () => {
  it("is always open when hours are disabled", () => {
    expect(isOpenAt({ ...weekdays, businessHoursEnabled: false }, new Date())).toBe(true);
  });
  it("is open inside a range and closed outside (end exclusive)", () => {
    // Tuesday 2026-12-15, Colombo
    expect(isOpenAt(weekdays, new Date("2026-12-15T04:00:00Z"))).toBe(true); // 09:30
    expect(isOpenAt(weekdays, new Date("2026-12-15T03:29:00Z"))).toBe(false); // 08:59
    expect(isOpenAt(weekdays, new Date("2026-12-15T11:30:00Z"))).toBe(false); // 17:00 exactly
  });
  it("is closed on days without ranges", () => {
    expect(isOpenAt(weekdays, new Date("2026-12-17T05:00:00Z"))).toBe(false); // Thursday
  });
  it("honours lunch gaps", () => {
    expect(isOpenAt(weekdays, new Date("2026-12-16T06:45:00Z"))).toBe(false); // Wed 12:15
    expect(isOpenAt(weekdays, new Date("2026-12-16T08:00:00Z"))).toBe(true); // Wed 13:30
  });
  it("closed dates override the schedule", () => {
    // Monday 2026-12-14 09:30 Colombo would be open, but the date is closed.
    expect(isOpenAt(weekdays, new Date("2026-12-14T04:00:00Z"))).toBe(false);
  });
  it("falls back to UTC for an invalid timezone", () => {
    const s = { ...weekdays, timezone: "Nope/Nope" };
    expect(isOpenAt(s, new Date("2026-12-15T10:00:00Z"))).toBe(true); // Tue 10:00 UTC
  });
});

describe("auto-assign pickers", () => {
  it("round-robin advances and wraps", () => {
    const e = ["a", "b", "c"];
    expect(pickRoundRobin(e, null)).toBe("a");
    expect(pickRoundRobin(e, "a")).toBe("b");
    expect(pickRoundRobin(e, "c")).toBe("a");
  });
  it("round-robin restarts when the cursor user is gone", () => {
    expect(pickRoundRobin(["a", "b"], "zzz")).toBe("a");
  });
  it("round-robin returns null with nobody eligible", () => {
    expect(pickRoundRobin([], "a")).toBeNull();
  });
  it("least-busy picks the lowest load, ties to the first", () => {
    expect(
      pickLeastBusy([
        { userId: "a", open: 3 },
        { userId: "b", open: 1 },
        { userId: "c", open: 1 },
      ]),
    ).toBe("b");
    expect(pickLeastBusy([])).toBeNull();
  });
});

describe("number colours", () => {
  it("hands out unused colours first, then cycles", () => {
    expect(nextNumberColor([])).toBe("violet");
    expect(nextNumberColor(["violet"])).toBe("emerald");
    expect(nextNumberColor(["violet", "emerald", "amber", "blue", "rose", "yellow", "cyan", "slate"])).toBe("violet");
  });
  it("falls back to violet for unknown values", () => {
    expect(isNumberColor("pink")).toBe(false);
    expect(numberColorClass("pink")).toBe(numberColorClass("violet"));
    expect(numberColorClass(null).dot).toContain("bg-");
  });
});
