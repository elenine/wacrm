// Business-hours evaluation for a number. Pure (Intl only, no deps).

export const DAY_KEYS = [
  "mon",
  "tue",
  "wed",
  "thu",
  "fri",
  "sat",
  "sun",
] as const;
export type DayKey = (typeof DAY_KEYS)[number];

export interface TimeRange {
  from: string; // "HH:MM"
  to: string; // "HH:MM"
}

export type BusinessHours = Partial<Record<DayKey, TimeRange[]>>;

export interface HoursSettings {
  timezone: string;
  businessHoursEnabled: boolean;
  businessHours: BusinessHours | null;
  /** `YYYY-MM-DD` dates (in the number's timezone) that are fully closed. */
  closedDates: string[];
}

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_RANGES_PER_DAY = 3;
const MAX_CLOSED_DATES = 366;

export function timeToMinutes(value: string): number | null {
  const m = TIME_RE.exec(value);
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

export function isValidTimeZone(tz: unknown): tz is string {
  if (typeof tz !== "string" || !tz.trim()) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

export function parseBusinessHours(input: unknown): ParseResult<BusinessHours> {
  if (input === null || input === undefined) return { ok: true, value: {} };
  if (typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "business_hours must be an object" };
  }
  const out: BusinessHours = {};
  for (const [day, ranges] of Object.entries(input as Record<string, unknown>)) {
    if (!(DAY_KEYS as readonly string[]).includes(day)) {
      return { ok: false, error: `Unknown day "${day}"` };
    }
    if (!Array.isArray(ranges)) {
      return { ok: false, error: `${day}: ranges must be a list` };
    }
    if (ranges.length > MAX_RANGES_PER_DAY) {
      return { ok: false, error: `${day}: at most ${MAX_RANGES_PER_DAY} ranges` };
    }
    const parsed: TimeRange[] = [];
    for (const r of ranges) {
      const from = (r as TimeRange)?.from;
      const to = (r as TimeRange)?.to;
      const f = typeof from === "string" ? timeToMinutes(from) : null;
      const t = typeof to === "string" ? timeToMinutes(to) : null;
      if (f === null || t === null) {
        return { ok: false, error: `${day}: times must look like HH:MM` };
      }
      if (f >= t) {
        return { ok: false, error: `${day}: "from" must be before "to"` };
      }
      parsed.push({ from, to });
    }
    parsed.sort((a, b) => timeToMinutes(a.from)! - timeToMinutes(b.from)!);
    for (let i = 1; i < parsed.length; i += 1) {
      if (timeToMinutes(parsed[i].from)! < timeToMinutes(parsed[i - 1].to)!) {
        return { ok: false, error: `${day}: ranges overlap` };
      }
    }
    if (parsed.length > 0) out[day as DayKey] = parsed;
  }
  return { ok: true, value: out };
}

export function parseClosedDates(input: unknown): ParseResult<string[]> {
  if (input === null || input === undefined) return { ok: true, value: [] };
  if (!Array.isArray(input)) {
    return { ok: false, error: "closed_dates must be a list" };
  }
  if (input.length > MAX_CLOSED_DATES) {
    return { ok: false, error: "Too many closed dates" };
  }
  const out = new Set<string>();
  for (const d of input) {
    if (typeof d !== "string" || !DATE_RE.test(d) || Number.isNaN(Date.parse(d))) {
      return { ok: false, error: `Invalid date "${String(d)}"` };
    }
    out.add(d);
  }
  return { ok: true, value: [...out].sort() };
}

const WEEKDAY_TO_KEY: Record<string, DayKey> = {
  Mon: "mon",
  Tue: "tue",
  Wed: "wed",
  Thu: "thu",
  Fri: "fri",
  Sat: "sat",
  Sun: "sun",
};

/** Wall-clock parts of `date` in `timeZone`. */
export function localParts(
  date: Date,
  timeZone: string,
): { day: DayKey; minutes: number; ymd: string } {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "short",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const parts: Record<string, string> = {};
  for (const p of fmt.formatToParts(date)) parts[p.type] = p.value;
  const hour = Number(parts.hour) % 24;
  return {
    day: WEEKDAY_TO_KEY[parts.weekday] ?? "mon",
    minutes: hour * 60 + Number(parts.minute),
    ymd: `${parts.year}-${parts.month}-${parts.day}`,
  };
}

/** Is the number "open" at `date`? Disabled hours mean always open. */
export function isOpenAt(settings: HoursSettings, date: Date): boolean {
  if (!settings.businessHoursEnabled) return true;
  const tz = isValidTimeZone(settings.timezone) ? settings.timezone : "UTC";
  const { day, minutes, ymd } = localParts(date, tz);
  if (settings.closedDates.includes(ymd)) return false;
  const ranges = settings.businessHours?.[day] ?? [];
  return ranges.some((r) => {
    const from = timeToMinutes(r.from);
    const to = timeToMinutes(r.to);
    return from !== null && to !== null && minutes >= from && minutes < to;
  });
}
