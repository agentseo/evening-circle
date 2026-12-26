import { words } from './words.ts'

const DAY = 24 * 60 * 60_000
/** From this hour on it is "tonight" rather than "today". */
const EVENING = 17

/** Whole days between now and then on this device's calendar. */
function daysTo(at: number, now: number): number {
  const midnight = (ms: number) => new Date(ms).setHours(0, 0, 0, 0)
  return Math.round((midnight(at) - midnight(now)) / DAY)
}

export const timeOf = (at: number) => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' }).format(at)

/** "Tonight", "tomorrow" or a date, as it is said in the middle of a sentence. */
export function dayOf(at: number, now = Date.now()): string {
  const days = daysTo(at, now)
  if (days === 0) return new Date(at).getHours() >= EVENING ? words.time.tonight : words.time.today
  if (days === 1) return words.time.tomorrow
  return words.time.on(new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }).format(at))
}

export function when(at: number, now = Date.now()): string {
  const day = dayOf(at, now)
  return words.time.at(day.charAt(0).toUpperCase() + day.slice(1), timeOf(at))
}
