import { DURATIONS, OWN, REMINDERS, boundaries } from '../shared/phase.ts'
import { LIMITS, type Listed } from '../shared/protocol.ts'
import { type People, Room } from './room.ts'
import type { CircleRow, Store } from './store.ts'
import type { Voice } from './voice.ts'

const KEEP_NAMES_MS = 60 * 60 * 1000
/** Anyone can open a practice for one without an account, so there has to be an end to them. */
const SOLO_ROOMS = 100

/** Keeps the rooms: evening circles, official and made by people, a shared practice when none is planned, and practices for one. */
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
    const official = eveningAt === null ? null : (store.eveningAt(eveningAt) ?? store.createCircle('evening', eveningAt, now()))
    if (official) store.makeOfficial(official.id)
    for (const circle of store.openCircles()) this.#open(circle)
    this.sweep()
    this.#sweeper = setInterval(() => {
      try {
        this.sweep()
      } catch (error) {
        console.error('Old names could not be deleted yet:', error)
      }
      this.remind()
    }, 60_000)
    this.#sweeper.unref()
  }

  get(id: string): Room | null {
    return this.#rooms.get(id) ?? null
  }

  /** The circle a new visitor is invited to. */
  next(): Room | null {
    const open = [...this.#rooms.values()].filter(
      (room) => room.info.open && room.phase !== 'closed' && room.phase !== 'farewell',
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

  /** What this person may see: open evenings and those they have a place in. A practice only when there is no open evening. */
  list(accountId: string | null): Listed[] {
    const seen = [...this.#rooms.values()]
      .map((room) => this.seen(room, accountId))
      .filter(({ kind, open, mine }) => kind === 'evening' && (open || mine))
      .filter(({ id, mine }) => mine || this.#joinable(id))
      .sort((a, b) => (a.startsAt ?? 0) - (b.startsAt ?? 0))
    if (seen.some((c) => c.open && this.#joinable(c.id))) return seen
    const next = this.next()
    return next ? [...seen, this.seen(next, accountId)] : seen
  }

  seen(room: Room, accountId: string | null): Listed {
    return { ...room.info, mine: accountId === null ? null : room.placeOf(accountId) }
  }

  #joinable(id: string): boolean {
    const phase = this.#rooms.get(id)?.phase
    return phase !== undefined && phase !== 'farewell' && phase !== 'closed'
  }

  /** A circle of one's own. Open ones never compete with each other for the same time. */
  make(
    accountId: string,
    name: string,
    startsAt: number,
    open: boolean,
  ): { circleId: string; key: string | null } | { error: 'time' | 'enough' } | { error: 'taken'; circleId: string } {
    const ahead = startsAt - this.#now()
    if (startsAt % OWN.step !== 0 || ahead < OWN.soonest - OWN.patience || ahead > OWN.latest) return { error: 'time' }
    const rooms = [...this.#rooms.values()]
    if (open) {
      const near = rooms.find(
        ({ id, info }) =>
          this.#joinable(id) && info.kind === 'evening' && info.open && info.startsAt !== null && Math.abs(info.startsAt - startsAt) < OWN.apart,
      )
      if (near) return { error: 'taken', circleId: near.id }
    }
    if (rooms.filter((room) => room.madeBy(accountId)).length >= LIMITS.own) return { error: 'enough' }
    const room = this.#open(this.#store.createCircle('evening', startsAt, this.#now(), { open, madeBy: accountId }))
    try {
      return { circleId: room.id, key: room.book(name, accountId) }
    } catch (error) {
      // A circle nobody has a place in must not hold its time.
      room.callOff()
      throw error
    }
  }

  /** A practice for one. Null when too many are open. */
  alone(): Room | null {
    if ([...this.#rooms.values()].filter((room) => room.info.solo).length >= SOLO_ROOMS) return null
    return this.#open(this.#store.createCircle('practice', null, this.#now(), { solo: true }))
  }

  /** Blocked while a circle is on: they leave every one of them at once. */
  expel(accountId: string): void {
    for (const room of this.#rooms.values()) room.expel(accountId)
  }

  forgetAccount(accountId: string): void {
    for (const room of this.#rooms.values()) room.forgetAccount(accountId)
    this.#store.forgetMaker(accountId)
  }

  roleChanged(accountId: string): void {
    for (const room of this.#rooms.values()) room.roleChanged(accountId)
  }

  /** Runs every minute. */
  remind(): void {
    for (const room of this.#rooms.values()) {
      try {
        room.remind()
      } catch (error) {
        console.error('People could not be reminded:', error)
      }
    }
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
    ...REMINDERS.flatMap((before) => [
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      `DESCRIPTION:The circle starts in ${before / 60_000} minutes.`,
      `TRIGGER:-PT${before / 60_000}M`,
      'END:VALARM',
    ]),
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n')
}
