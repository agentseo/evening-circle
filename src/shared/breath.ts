const IN_MS = 4_000
const OUT_MS = 6_000

/** Counted from the start of the silence, so the whole circle breathes together and the silence opens with a breath in. */
export function breathAt(startsAt: number, now: number): { rising: boolean; fullness: number } {
  const cycle = IN_MS + OUT_MS
  const t = (((now - startsAt) % cycle) + cycle) % cycle
  const rising = t < IN_MS
  const way = rising ? t / IN_MS : 1 - (t - IN_MS) / OUT_MS
  return { rising, fullness: (1 - Math.cos(Math.PI * way)) / 2 }
}
