export type CircleKind = 'evening' | 'practice'

export type Phase =
  | 'booking' // planned, doors still closed
  | 'gather' // doors open, people light their lamps
  | 'silence'
  | 'circle'
  | 'farewell'
  | 'closed'

/** Every phase is derived from these stored moments, so a restart never loses the timer. */
export interface Timing {
  kind: CircleKind
  /** Start of the silence. A practice circle has none until its first lamp is lit. */
  startsAt: number | null
  farewellAt: number | null
}

const SECOND = 1000
const MINUTE = 60 * SECOND

/** Everyone who has a place is reminded this long before the start. */
export const REMINDERS = [60 * MINUTE, 5 * MINUTE] as const

/** When a circle of one's own may begin. */
export const OWN = {
  step: 5 * MINUTE,
  soonest: 5 * MINUTE,
  /** The rules and the name take a while to fill in, so the server is a little more patient. */
  patience: 3 * MINUTE,
  latest: 7 * 24 * 60 * MINUTE,
  /** Open circles closer than this would only split the people between them. */
  apart: 30 * MINUTE,
} as const

export const DURATIONS = {
  evening: { gather: 5 * MINUTE, silence: 2 * MINUTE, circle: 15 * MINUTE, limit: 30 * MINUTE, farewell: 3 * MINUTE },
  practice: { gather: 20 * SECOND, silence: 15 * SECOND, circle: 90 * SECOND, limit: 4 * MINUTE, farewell: 40 * SECOND },
} as const satisfies Record<CircleKind, Record<'gather' | 'silence' | 'circle' | 'limit' | 'farewell', number>>

/** Normally the farewell. If someone is still speaking, only the last call: they may finish. */
export function planFarewell(kind: CircleKind, startsAt: number): number {
  return startsAt + DURATIONS[kind].silence + DURATIONS[kind].circle
}

/** Whoever is speaking, the farewell begins by this time. People were promised sleep. */
export function latestFarewell(kind: CircleKind, startsAt: number): number {
  return startsAt + DURATIONS[kind].limit
}

export interface Boundaries {
  doorsAt: number
  silenceAt: number
  circleAt: number
  farewellAt: number
  closedAt: number
}

export function boundaries(t: Timing): Boundaries | null {
  if (t.startsAt === null || t.farewellAt === null) return null
  const d = DURATIONS[t.kind]
  return {
    doorsAt: t.startsAt - d.gather,
    silenceAt: t.startsAt,
    circleAt: t.startsAt + d.silence,
    farewellAt: t.farewellAt,
    closedAt: t.farewellAt + d.farewell,
  }
}

export function phaseAt(t: Timing, now: number): Phase {
  const b = boundaries(t)
  if (!b) return 'gather'
  if (now >= b.closedAt) return 'closed'
  if (now >= b.farewellAt) return 'farewell'
  if (now >= b.circleAt) return 'circle'
  if (now >= b.silenceAt) return 'silence'
  // A practice circle has no closed doors: it exists only while someone is trying it out.
  if (now >= b.doorsAt || t.kind === 'practice') return 'gather'
  return 'booking'
}

/** When the current phase ends, or null if nothing is scheduled. */
export function nextBoundary(t: Timing, now: number): number | null {
  const b = boundaries(t)
  if (!b) return null
  const order = [b.doorsAt, b.silenceAt, b.circleAt, b.farewellAt, b.closedAt]
  return order.find((at) => at > now) ?? null
}
