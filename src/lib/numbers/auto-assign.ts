// Pure assignment pickers for per-number auto-assignment.

/** Next user after `cursor` in `eligible` (wraps). Unknown cursor → first. */
export function pickRoundRobin(
  eligible: readonly string[],
  cursor: string | null,
): string | null {
  if (eligible.length === 0) return null;
  const idx = cursor ? eligible.indexOf(cursor) : -1;
  return eligible[(idx + 1) % eligible.length];
}

/** User with the fewest open conversations; ties go to the earliest listed. */
export function pickLeastBusy(
  loads: readonly { userId: string; open: number }[],
): string | null {
  let best: { userId: string; open: number } | null = null;
  for (const l of loads) {
    if (!best || l.open < best.open) best = l;
  }
  return best?.userId ?? null;
}
