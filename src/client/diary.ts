import { useSyncExternalStore } from 'react'
import type { CircleInfo, Mark, Moment } from '../shared/protocol.ts'
import { slot } from './storage.ts'
import { words } from './words.ts'

/** One circle, in this person's own words. It never leaves this device by itself. */
export interface Entry {
  id: string
  practice: boolean
  startedAt: number
  before: Mark | null
  after: Mark | null
  /** Agreed to add the two marks to the common count, or took it back. Null: never touched. */
  counted: boolean | null
  shared: { id: string; text: string }[]
  taking: string
  /** When they put out their lamp. The end of the day, not the beginning of sleep. */
  endedAt: number | null
  morning: string
}

const HOUR = 60 * 60_000
const saved = slot<Entry[]>('circle.diary')
const listeners = new Set<() => void>()
/** Stays usable until the page closes even if the browser refuses to keep anything. */
let entries: Entry[] = load([])
let kept = saved.write(entries)

function load(otherwise: Entry[]): Entry[] {
  const value = saved.load()
  if (value === null) return []
  return Array.isArray(value) ? value : otherwise
}

function store(next: Entry[]): void {
  entries = next
  kept = saved.write(next)
  for (const listener of listeners) listener()
}

/** Another tab may have written since: while the storage works, it is what counts. */
const latest = () => (kept ? load(entries) : entries)

if (typeof window !== 'undefined') {
  window.addEventListener('storage', () => {
    entries = latest()
    for (const listener of listeners) listener()
  })
}

/** Two people may share a browser, so an entry belongs to one person in one circle. */
export const entryId = (circleId: string, personId: string) => `${circleId}.${personId}`

/** Opens the entry when a lamp is lit, and adds what this person wrote to the circle. Never anyone else's words. */
export function keepCircle(circle: CircleInfo, meId: string, moments: Moment[]): void {
  if (circle.startsAt === null) return
  const all = latest()
  const id = entryId(circle.id, meId)
  const before = all.find((e) => e.id === id)
  const entry: Entry = before ?? {
    id,
    practice: circle.kind === 'practice',
    startedAt: circle.startsAt,
    before: null,
    after: null,
    counted: null,
    shared: [],
    taking: '',
    endedAt: null,
    morning: '',
  }
  const mine = moments.filter((m) => m.personId === meId && !entry.shared.some((s) => s.id === m.id))
  if (before && mine.length === 0) return
  const shared = [...entry.shared, ...mine.map((m) => ({ id: m.id, text: m.text }))]
  store([...all.filter((e) => e !== before), { ...entry, shared }])
}

export function updateEntry(id: string, change: Partial<Entry>): void {
  store(latest().map((e) => (e.id === id ? { ...e, ...change } : e)))
}

export function removeEntry(id: string): void {
  store(latest().filter((e) => e.id !== id))
}

export const clearDiary = () => store([])

export function useDiary(): { entries: Entry[]; kept: boolean } {
  const subscribe = (listener: () => void) => {
    listeners.add(listener)
    return () => void listeners.delete(listener)
  }
  return {
    entries: useSyncExternalStore(subscribe, () => entries),
    kept: useSyncExternalStore(subscribe, () => kept),
  }
}

/** Everything about a practice circle is short, including the night after it. */
export const nightOf = (practice: boolean) => (practice ? 10_000 : 4 * HOUR)

const nightFrom = (entry: Entry) => entry.endedAt ?? entry.startedAt

/** When the morning comes after this circle, or null if nobody here was in it. */
export function morningAfter(circleId: string): number | null {
  const entry = entries.find((e) => e.id.startsWith(`${circleId}.`))
  return entry ? nightFrom(entry) + nightOf(entry.practice) : null
}

/** The entry to greet this morning with. */
export function lastNight(all: Entry[], now: number): Entry | null {
  const last = all.toSorted((a, b) => b.startedAt - a.startedAt)[0]
  if (!last) return null
  const age = now - nightFrom(last)
  return age > nightOf(last.practice) && age < 30 * HOUR ? last : null
}

const time = (at: number) => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' }).format(at)

export function titleOf(entry: Entry): string {
  const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }).format(entry.startedAt)
  return words.diary.entry(day, time(entry.startedAt), entry.practice)
}

export function changeOf({ before, after }: Entry): string | null {
  const name = (mark: Mark | null) => (mark === null ? null : words.marks.levels[mark - 1])
  if (before !== null && after !== null) return `${name(before)} → ${name(after)}`
  if (before !== null) return words.diary.before(name(before) ?? '')
  if (after !== null) return words.diary.after(name(after) ?? '')
  return null
}

export const endOf = ({ endedAt }: Entry) => (endedAt === null ? null : words.diary.ended(time(endedAt)))

export function toMarkdown(all: Entry[]): string {
  const quote = (text: string) => text.split('\n').map((line) => `> ${line}`).join('\n')
  const parts = all
    .toSorted((a, b) => b.startedAt - a.startedAt)
    .map((entry) =>
      [
        `## ${titleOf(entry)}`,
        changeOf(entry),
        entry.shared.length > 0 && `**${words.diary.shared}**`,
        ...entry.shared.map((s) => quote(s.text)),
        entry.taking.trim() && `**${words.diary.taking}**\n\n${quote(entry.taking.trim())}`,
        endOf(entry),
        entry.morning.trim() && `**${words.diary.morning}**\n\n${quote(entry.morning.trim())}`,
      ]
        .filter(Boolean)
        .join('\n\n'),
    )
  return `# ${words.diary.title}\n\n${parts.join('\n\n')}\n`
}
