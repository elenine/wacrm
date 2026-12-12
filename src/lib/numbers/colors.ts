// Per-number colour palette. Class names are written out in full so
// Tailwind's scanner picks them up.

export const NUMBER_COLORS = [
  "violet",
  "emerald",
  "amber",
  "blue",
  "rose",
  "yellow",
  "cyan",
  "slate",
] as const;

export type NumberColor = (typeof NUMBER_COLORS)[number];

export function isNumberColor(value: unknown): value is NumberColor {
  return (
    typeof value === "string" &&
    (NUMBER_COLORS as readonly string[]).includes(value)
  );
}

/** First colour not used yet; once all are taken, cycle by usage count. */
export function nextNumberColor(used: readonly string[]): NumberColor {
  const taken = new Set(used);
  const free = NUMBER_COLORS.find((c) => !taken.has(c));
  if (free) return free;
  return NUMBER_COLORS[used.length % NUMBER_COLORS.length];
}

export interface NumberColorClasses {
  /** Solid background, for dots / avatars. */
  dot: string;
  /** Tinted chip: border + background + text. */
  badge: string;
  /** Left border accent for list rows. */
  edge: string;
}

export const NUMBER_COLOR_CLASSES: Record<NumberColor, NumberColorClasses> = {
  violet: {
    dot: "bg-violet-500",
    badge: "border-violet-500/40 bg-violet-500/10 text-violet-700 dark:text-violet-300",
    edge: "border-l-violet-500",
  },
  emerald: {
    dot: "bg-emerald-500",
    badge: "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
    edge: "border-l-emerald-500",
  },
  amber: {
    dot: "bg-amber-500",
    badge: "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300",
    edge: "border-l-amber-500",
  },
  blue: {
    dot: "bg-blue-500",
    badge: "border-blue-500/40 bg-blue-500/10 text-blue-700 dark:text-blue-300",
    edge: "border-l-blue-500",
  },
  rose: {
    dot: "bg-rose-500",
    badge: "border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300",
    edge: "border-l-rose-500",
  },
  yellow: {
    dot: "bg-yellow-500",
    badge: "border-yellow-500/40 bg-yellow-500/10 text-yellow-700 dark:text-yellow-300",
    edge: "border-l-yellow-500",
  },
  cyan: {
    dot: "bg-cyan-500",
    badge: "border-cyan-500/40 bg-cyan-500/10 text-cyan-700 dark:text-cyan-300",
    edge: "border-l-cyan-500",
  },
  slate: {
    dot: "bg-slate-500",
    badge: "border-slate-500/40 bg-slate-500/10 text-slate-700 dark:text-slate-300",
    edge: "border-l-slate-500",
  },
};

export function numberColorClass(
  color: string | null | undefined,
): NumberColorClasses {
  return NUMBER_COLOR_CLASSES[isNumberColor(color) ? color : "violet"];
}
