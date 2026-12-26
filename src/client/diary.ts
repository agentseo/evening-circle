import { useSyncExternalStore } from 'react'
import type { CircleInfo, Mark, Moment } from '../shared/protocol.ts'
import { slot } from './storage.ts'
import { words } from './words.ts'

/** One circle, in this person's own words. It never leaves this device by itself. */
export interface Entry {
  circleId: string
  practice: boolean
  startedAt: number
  before: Mark | null
  after: Mark | null
  /** Agreed to add the two marks to the common count. */
  counted: boolean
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
let entries: Entry[] = load() ?? []
let kept = saved.write(entries)

function load(): Entry[] | null {
  const value = saved.read()
  return Array.isArray(value) ? value : null
}

function store(next: Entry[]): void {
  entries = next
  kept = saved.write(next)
  for (const listener of listeners) listener()
}

/** Another tab may have written since: while the storage works, it is what counts. */
const latest = () => (kept ? (load() ?? []) : entries)

if (typeof window !== 'undefined') {
  window.addEventListener('storage', () => {
    entries = latest()
    for (const listener of listeners) listener()
  })
}

/** Opens the entry when a lamp is lit, and adds what this person wrote to the circle. Never anyone else's words. */
export function keepCircle(circle: CircleInfo, meId: string, moments: Moment[]): void {
  if (circle.startsAt === null) return
  const all = latest()
  const before = all.find((e) => e.circleId === circle.id)
  const entry: Entry = before ?? {
    circleId: circle.id,
    practice: circle.kind === 'practice',
    startedAt: circle.startsAt,
    before: null,
    after: null,
    counted: false,
    shared: [],
    taking: '',
    endedAt: null,
    morning: '',
  }
  const mine = moments.filter((m) => m.personId === meId && !entry.shared.some((s) => s.id === m.id))
  if (before && mine.length === 0) return
  const shared = [...entry.shared, ...mine.map(({ id, text }) => ({ id, text }))]
  store([...all.filter((e) => e !== before), { ...entry, shared }])
}

export function updateEntry(circleId: string, change: Partial<Entry>): void {
  store(latest().map((e) => (e.circleId === circleId ? { ...e, ...change } : e)))
}

export function removeEntry(circleId: string): void {
  store(latest().filter((e) => e.circleId !== circleId))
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

/** The entry to greet this morning with. */
export function lastNight(all: Entry[], now: number): Entry | null {
  const last = all.toSorted((a, b) => b.startedAt - a.startedAt)[0]
  if (!last) return null
  const age = now - (last.endedAt ?? last.startedAt)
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
