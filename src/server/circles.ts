import { DURATIONS, boundaries } from '../shared/phase.ts'
import { type People, Room } from './room.ts'
import type { CircleRow, Store } from './store.ts'
import type { Voice } from './voice.ts'

const KEEP_NAMES_MS = 60 * 60 * 1000
/** Anyone can open a practice for one without an account, so there has to be an end to them. */
const SOLO_ROOMS = 100

/** Keeps the rooms: the planned evening circle, a shared practice when nothing is planned, and practices for one. */
export class Circles {
  #store: Store
  #eveningAt: number | null
  #now: () => number
  #voice: Voice | null
  #people: People | null
  #rooms = new Map<string, Room>()
  #sweeper: NodeJS.Timeout

  constructor(
    store: Store,
    eveningAt: number | null,
    now: () => number = Date.now,
    voice: Voice | null = null,
    people: People | null = null,
  ) {
    this.#store = store
    this.#eveningAt = eveningAt
    this.#now = now
    this.#voice = voice
    this.#people = people
    for (const circle of store.openCircles()) this.#open(circle)
    if (eveningAt !== null && !store.eveningAt(eveningAt)) this.#open(store.createCircle('evening', eveningAt, now()))
    this.sweep()
    this.#sweeper = setInterval(() => {
      try {
        this.sweep()
      } catch (error) {
        console.error('Old names could not be deleted yet:', error)
      }
    }, 60_000)
    this.#sweeper.unref()
  }

  get(id: string): Room | null {
    return this.#rooms.get(id) ?? null
  }

  /** The circle a new visitor is invited to. */
  next(): Room | null {
    const open = [...this.#rooms.values()].filter(
      (room) => !room.info.solo && room.phase !== 'closed' && room.phase !== 'farewell',
    )
    const evening = open
      .filter((room) => room.info.kind === 'evening')
      .sort((a, b) => (a.info.startsAt ?? 0) - (b.info.startsAt ?? 0))[0]
    if (evening) return evening
    if (this.#eveningAt !== null) return null
    return (
      open.find((room) => room.phase === 'gather') ??
      this.#open(this.#store.createCircle('practice', null, this.#now()))
    )
  }

  /** A practice for one. Null when too many are open. */
  alone(): Room | null {
    if ([...this.#rooms.values()].filter((room) => room.info.solo).length >= SOLO_ROOMS) return null
    return this.#open(this.#store.createCircle('practice', null, this.#now(), true))
  }

  /** Blocked while a circle is on: they leave every one of them at once. */
  expel(accountId: string): void {
    for (const room of this.#rooms.values()) room.expel(accountId)
  }

  forgetAccount(accountId: string): void {
    for (const room of this.#rooms.values()) room.forgetAccount(accountId)
  }

  roleChanged(accountId: string): void {
    for (const room of this.#rooms.values()) room.roleChanged(accountId)
  }

  /** Names and keys are deleted an hour after the circle closes, or if a practice circle never began. */
  sweep(): void {
    for (const circle of this.#store.neverStarted(this.#now() - KEEP_NAMES_MS)) this.#rooms.get(circle.id)?.end()
    for (const circle of this.#store.closedWithNames()) {
      const closedAt = boundaries(circle)?.closedAt ?? 0
      if (this.#now() - closedAt >= KEEP_NAMES_MS) this.#store.forget(circle.id)
    }
  }

  dispose(): void {
    clearInterval(this.#sweeper)
    for (const room of this.#rooms.values()) room.dispose()
  }

  #open(circle: CircleRow): Room {
    // Alone there is nobody to talk to, and every voice room costs something.
    const voice = circle.solo ? null : this.#voice
    const room = new Room(circle, this.#store, () => this.#rooms.delete(circle.id), this.#now, voice, this.#people)
    this.#rooms.set(circle.id, room)
    return room
  }
}

export function calendarEvent(circle: CircleRow, url: string, now: number): string | null {
  if (circle.startsAt === null) return null
  const d = DURATIONS[circle.kind]
  const stamp = (ms: number) => new Date(ms).toISOString().replace(/[-:]|\.\d{3}/g, '')
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Evening Circle//EN',
    'BEGIN:VEVENT',
    `UID:${circle.id}@evening-circle`,
    `DTSTAMP:${stamp(now)}`,
    `DTSTART:${stamp(circle.startsAt)}`,
    `DTEND:${stamp(circle.startsAt + d.silence + d.circle + d.farewell)}`,
    'SUMMARY:Evening Circle',
    `DESCRIPTION:Finish up and come as you are. ${url}`,
    `URL:${url}`,
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    'DESCRIPTION:The circle starts in 15 minutes. Time to wrap up.',
    'TRIGGER:-PT15M',
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n')
}
