import { useSyncExternalStore } from 'react'
import type { Entry, Row, SyncResponse } from '../shared/diary.ts'
import type { CircleInfo, Mark, Moment } from '../shared/protocol.ts'
import { slot } from './storage.ts'
import { words } from './words.ts'

export type { Entry }

/** Null: a guest. Undefined: not known yet. */
type Owner = string | null | undefined
/** A change to one diary. Null when there is nothing to change. */
type Change = (rows: Row[], owner: string | null) => Row[] | null
interface Shelved {
  rows: Row[]
  /** False once the browser has refused to keep it. */
  kept: boolean
}

const HOUR = 60 * 60_000
const NOTHING: Shelved = { rows: [], kept: true }
const GUEST = 'circle.diary'
const slotName = (owner: string | null) => (owner === null ? GUEST : `${GUEST}.${owner}`)
const listeners = new Set<() => void>()
const editors = new Set<() => void>()
/** Stays usable until the page closes even if the browser refuses to keep anything. */
const shelf = new Map<string, Shelved>()
/** A guest, until the app says otherwise. */
let owner: Owner = null
let lastOwner: Owner
/** Written while nobody knew whose diary it was, and whom each was meant for. */
let waiting: { change: Change; meant: Owner }[] = []
/** How far this device's clock is behind the server's. */
let skew = 0

/** Entries saved before there were accounts come as a plain list. */
function rowOf(item: unknown): Row[] {
  if (typeof item !== 'object' || item === null) return []
  if ('updatedAt' in item && 'entry' in item) return [item as Row]
  const entry = item as Entry
  return [{ id: entry.id, updatedAt: entry.endedAt ?? entry.startedAt, entry }]
}

/** Another tab may have written since: while the storage works, it is what counts. */
function read(name: string): Row[] {
  const shelved = shelf.get(name)
  if (shelved && !shelved.kept) return shelved.rows
  const value = slot<unknown[]>(name).load()
  if (value === null) return []
  return Array.isArray(value) ? value.flatMap(rowOf) : (shelved?.rows ?? [])
}

function write(name: string, rows: Row[]): Shelved {
  const shelved = { rows, kept: slot<Row[]>(name).write(rows) }
  shelf.set(name, shelved)
  return shelved
}

/** The open diary. It is read only once somebody asks for it. */
function current(): Shelved {
  if (owner === undefined) return NOTHING
  const name = slotName(owner)
  return shelf.get(name) ?? write(name, read(name))
}

let shownFrom: Row[] = NOTHING.rows
let shown: Entry[] = []

function entries(): Entry[] {
  const { rows } = current()
  if (rows !== shownFrom) {
    shownFrom = rows
    shown = rows.flatMap((row) => (row.entry ? [row.entry] : []))
  }
  return shown
}

const notify = () => {
  for (const listener of listeners) listener()
}

const edited = () => {
  for (const editor of editors) editor()
}

function apply(to: string | null, change: Change): void {
  const next = change(read(slotName(to)), to)
  if (!next) return
  write(slotName(to), next)
  notify()
  edited()
}

function edit(change: Change): void {
  if (owner === undefined) waiting.push({ change, meant: lastOwner })
  else apply(owner, change)
}

export function openDiary(next: Owner): void {
  if (next === owner) return
  owner = next
  if (next !== undefined) {
    lastOwner = next
    // Read anew: it may have changed since it was open last.
    write(slotName(next), read(slotName(next)))
    const queued = waiting
    waiting = []
    for (const { change, meant } of queued) apply(meant === undefined ? next : meant, change)
  }
  notify()
}

export function setSkew(ms: number): void {
  skew = ms
}

/** Later than the version it replaces, whatever the clock says. */
const stamp = (before?: Row) => Math.max(Date.now() + skew, (before?.updatedAt ?? 0) + 1)

if (typeof window !== 'undefined') {
  window.addEventListener('storage', () => {
    if (owner !== undefined) {
      const name = slotName(owner)
      if (shelf.get(name)?.kept) shelf.set(name, { rows: read(name), kept: true })
    }
    notify()
  })
}

/** Two people may share a browser, so an entry belongs to one person in one circle. */
export const entryId = (circleId: string, personId: string) => `${circleId}.${personId}`

/** Opens the entry when a lamp is lit, and adds what this person wrote to the circle. Never anyone else's words. */
export function keepCircle(circle: CircleInfo, meId: string, moments: Moment[]): void {
  const { startsAt } = circle
  if (startsAt === null) return
  const id = entryId(circle.id, meId)
  edit((rows) => {
    const row = rows.find((r) => r.id === id)
    // Deleted means deleted, even while the circle is still going.
    if (row && !row.entry) return null
    const before = row?.entry
    const entry: Entry = before ?? {
      id,
      practice: circle.kind === 'practice',
      startedAt: startsAt,
      before: null,
      after: null,
      counted: null,
      shared: [],
      taking: '',
      noticed: '',
      endedAt: null,
      morning: '',
    }
    const mine = moments.filter((m) => m.personId === meId && !entry.shared.some((s) => s.id === m.id))
    if (before && mine.length === 0) return null
    const shared = [...entry.shared, ...mine.map((m) => ({ id: m.id, text: m.text }))]
    // A new entry is as old as its circle, so it never replaces answers given on another device.
    const updatedAt = row ? stamp(row) : Math.min(startsAt, stamp())
    return [...rows.filter((r) => r !== row), { id, updatedAt, entry: { ...entry, shared } }]
  })
}

export function updateEntry(id: string, change: Partial<Entry>): void {
  edit((rows) =>
    rows.map((row) =>
      row.id === id && row.entry ? { id, updatedAt: stamp(row), entry: { ...row.entry, ...change } } : row,
    ),
  )
}

/** An account keeps a trace of what was deleted, or another device would bring it back. */
const trace = (row: Row): Row => (row.entry ? { id: row.id, updatedAt: stamp(row), entry: null } : row)

export function removeEntry(id: string): void {
  edit((rows, of) =>
    of === null ? rows.filter((r) => r.id !== id) : rows.map((r) => (r.id === id ? trace(r) : r)),
  )
}

export const clearDiary = () => edit((rows, of) => (of === null ? [] : rows.map(trace)))

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export function useDiary(): { entries: Entry[]; kept: boolean } {
  return {
    entries: useSyncExternalStore(subscribe, entries),
    kept: useSyncExternalStore(subscribe, () => current().kept),
  }
}

export const useDiaryOwner = (): Owner => useSyncExternalStore(subscribe, () => owner)

/** Called after every change made on this page. */
export function onEdit(listener: () => void): void {
  editors.add(listener)
}

export const diaryRows = (account: string): Row[] => read(slotName(account))

/** A row unchanged since it was sent becomes the server's. A row changed meanwhile stays, to be sent next. */
export function takeAnswer(account: string, sent: Row[], { now, rows }: SyncResponse): void {
  const name = slotName(account)
  const mine = read(name)
  // Rows never vanish on their own: another tab has taken this diary off the device.
  if (sent.length > 0 && mine.length === 0) return
  const asSent = new Map(sent.map((row) => [row.id, JSON.stringify(row)]))
  const theirs = new Map(rows.map((row) => [row.id, row]))
  const next = mine.map((row) => {
    const their = theirs.get(row.id)
    theirs.delete(row.id)
    // Deleted on another device means deleted here too, whatever was written meanwhile.
    if (their?.entry === null) return their
    if (!their || asSent.get(row.id) !== JSON.stringify(row)) return row
    // An older answer means the server would not take ours: these words stay here.
    return their.updatedAt < Math.min(row.updatedAt, now) ? row : their
  })
  next.push(...theirs.values())
  if (JSON.stringify(next) === JSON.stringify(mine)) return
  write(name, next)
  notify()
}

/** Takes an account's diary off this device. */
export function eraseDiary(account: string): void {
  const name = slotName(account)
  shelf.set(name, { rows: [], kept: slot<Row[]>(name).write(null) })
  waiting = waiting.filter((w) => w.meant !== account)
  notify()
}

export const guestCount = (): number => read(GUEST).filter((row) => row.entry).length

export function useGuestCount(): number {
  return useSyncExternalStore(subscribe, guestCount)
}

export function dropGuest(): void {
  write(GUEST, [])
  notify()
}

/** Moves a guest's entries into the open account. Whatever is newer there stays. */
export function claimGuest(): void {
  if (typeof owner !== 'string') return
  const name = slotName(owner)
  const next = new Map(read(name).map((row) => [row.id, row]))
  for (const row of read(GUEST)) {
    if (row.entry && row.updatedAt > (next.get(row.id)?.updatedAt ?? -1)) next.set(row.id, row)
  }
  // Until the account's copy is safely kept, the guest's one stays on the disk.
  if (write(name, [...next.values()]).kept) write(GUEST, [])
  else shelf.set(GUEST, { rows: [], kept: false })
  notify()
  edited()
}

/** Everything about a practice circle is short, including the night after it. */
export const nightOf = (practice: boolean) => (practice ? 10_000 : 4 * HOUR)

const nightFrom = (entry: Entry) => entry.endedAt ?? entry.startedAt

/** What this device remembers of a circle, or undefined if nobody here was in it. */
export const pageOf = (circleId: string): Entry | undefined => entries().find((e) => e.id.startsWith(`${circleId}.`))

/** When the morning comes after this evening. */
export const morningAfter = (entry: Entry): number => nightFrom(entry) + nightOf(entry.practice)

/** The entry to greet this morning with. */
export function lastNight(all: Entry[], now: number): Entry | null {
  const last = all.toSorted((a, b) => b.startedAt - a.startedAt)[0]
  if (!last) return null
  const age = now - nightFrom(last)
  return age > nightOf(last.practice) && age < 30 * HOUR ? last : null
}

const time = (at: number) => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' }).format(at)

/** The day this evening belongs to, on this device's calendar. */
export const dayKey = (at: number) => new Date(at).setHours(0, 0, 0, 0)

export const clockOf = (entry: Entry) => words.diary.at(time(entry.startedAt), entry.practice)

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
        entry.noticed?.trim() && `**${words.diary.noticed}**\n\n${quote(entry.noticed.trim())}`,
        endOf(entry),
        entry.morning.trim() && `**${words.diary.morning}**\n\n${quote(entry.morning.trim())}`,
      ]
        .filter(Boolean)
        .join('\n\n'),
    )
  return `# ${words.diary.title}\n\n${parts.join('\n\n')}\n`
}
