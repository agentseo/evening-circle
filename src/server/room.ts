import { DURATIONS, type Phase, nextBoundary, phaseAt, planFarewell } from '../shared/phase.ts'
import {
  CLOSE,
  type CircleInfo,
  type ClientMessage,
  LIMITS,
  type Me,
  type Moment,
  type Person,
  type RoomError,
  type ServerMessage,
  cleanMoment,
  hasLink,
} from '../shared/protocol.ts'
import type { BookingRow, CircleRow, Store } from './store.ts'

export interface Connection {
  send(message: ServerMessage): void
  close(code: number): void
}

interface Member {
  booking: BookingRow
  connection: Connection | null
  momentsLeft: number
  /** Moments this person has already answered with "I hear you". */
  heard: Set<string>
  /** Timestamps of recent messages, for the rate limit. */
  recent: number[]
}

/** In the circle right now. What people say is shared only with them. */
const present = ({ booking }: Member) => booking.lit && !booking.out

const RATE = { messages: 20, windowMs: 10_000 }

/** One live circle. Everything people write lives only in this object. */
export class Room {
  readonly id: string
  #circle: CircleRow
  #store: Store
  #now: () => number
  #members = new Map<string, Member>()
  #moments: Moment[] = []
  #timer: NodeJS.Timeout | null = null
  #onClosed: () => void

  constructor(circle: CircleRow, store: Store, onClosed: () => void, now: () => number = Date.now) {
    this.id = circle.id
    this.#circle = circle
    this.#store = store
    this.#onClosed = onClosed
    this.#now = now
    for (const booking of store.bookings(circle.id)) this.#admit(booking)
    this.#schedule()
  }

  get phase(): Phase {
    return phaseAt(this.#circle, this.#now())
  }

  get info(): CircleInfo {
    return { ...this.#circle, booked: this.#members.size }
  }

  book(name: string): string | null {
    if (this.#members.size >= LIMITS.bookings) return null
    const { key } = this.#store.book(this.id, name, this.#now())
    const booking = this.#store.findBooking(key)
    if (!booking) throw new Error('A booking disappeared right after it was made')
    this.#admit(booking)
    this.#broadcastPeople()
    return key
  }

  cancel(personId: string): void {
    const member = this.#members.get(personId)
    if (!member) return
    this.#store.cancel(personId)
    this.#members.delete(personId)
    member.connection?.close(CLOSE.unknownKey)
    this.#broadcastPeople()
  }

  /** Attaches a connection to a booked person. A second tab replaces the first. */
  join(personId: string, connection: Connection): boolean {
    const member = this.#members.get(personId)
    if (!member || this.phase === 'closed') return false
    member.connection?.close(CLOSE.replaced)
    member.connection = connection
    this.#sendState(member)
    this.#broadcastPeople()
    return true
  }

  leave(personId: string, connection: Connection): void {
    const member = this.#members.get(personId)
    if (member?.connection !== connection) return
    member.connection = null
    this.#broadcastPeople()
  }

  handle(personId: string, message: Exclude<ClientMessage, { type: 'join' }>): void {
    const member = this.#members.get(personId)
    if (!member?.connection) return
    const now = this.#now()
    if (message.type === 'ping') {
      member.connection.send({ type: 'pong', t: message.t, now })
      return
    }
    member.recent = member.recent.filter((at) => now - at < RATE.windowMs)
    if (member.recent.length >= RATE.messages) return this.#refuse(member, 'slow-down')
    member.recent.push(now)

    switch (message.type) {
      case 'light':
        return this.#light(member)
      case 'moment':
        return this.#say(member, message.id, message.text)
      case 'heard':
        return this.#hear(member, message.momentId)
      case 'goodnight':
        return this.#goodNight(member)
    }
  }

  dispose(): void {
    if (this.#timer) clearTimeout(this.#timer)
    this.#timer = null
  }

  /** Closes the circle for everyone and forgets what was said. */
  end(): void {
    this.dispose()
    this.#store.close(this.id)
    for (const member of this.#members.values()) {
      member.connection?.close(CLOSE.circleOver)
      member.connection = null
    }
    this.#moments = []
    this.#members.clear()
    this.#onClosed()
  }

  #admit(booking: BookingRow): void {
    this.#members.set(booking.personId, {
      booking,
      connection: null,
      momentsLeft: LIMITS.momentsPerPerson,
      heard: new Set(),
      recent: [],
    })
  }

  #light(member: Member): void {
    const { booking } = member
    if (booking.lit) return
    const phase = this.phase
    if (phase === 'booking') return this.#refuse(member, 'too-early')
    if (phase === 'closed') return
    if ([...this.#members.values()].filter(present).length >= LIMITS.lamps) return this.#refuse(member, 'full')
    if (this.#circle.startsAt === null) this.#start()
    booking.lit = true
    booking.onTime = phase === 'gather' || phase === 'silence'
    this.#store.markLit(booking.personId, booking.onTime)
    this.#sendState(member)
    this.#broadcastPeople()
  }

  #start(): void {
    const { kind } = this.#circle
    const startsAt = this.#now() + DURATIONS[kind].gather
    const farewellAt = planFarewell(kind, startsAt)
    this.#circle = { ...this.#circle, startsAt, farewellAt }
    this.#store.setTiming(this.id, startsAt, farewellAt)
    this.#broadcast({ type: 'circle', circle: this.info })
    this.#schedule()
  }

  #say(member: Member, sentId: string, raw: string): void {
    const text = cleanMoment(raw)
    if (!text) return
    const id = `${member.booking.personId}.${sentId}`
    const known = this.#moments.find((m) => m.id === id)
    if (known) {
      member.connection?.send({ type: 'moment', moment: known })
      return
    }
    if (!present(member) || this.phase !== 'circle') return this.#refuse(member, 'not-now')
    if (text.length > LIMITS.moment) return this.#refuse(member, 'too-long')
    if (hasLink(text)) return this.#refuse(member, 'no-links')
    if (member.momentsLeft <= 0) return this.#refuse(member, 'too-many-moments')
    member.momentsLeft -= 1
    const moment: Moment = {
      id,
      personId: member.booking.personId,
      text,
      at: this.#now(),
    }
    this.#moments.push(moment)
    member.connection?.send({ type: 'me', me: this.#me(member) })
    for (const other of this.#members.values()) if (present(other)) other.connection?.send({ type: 'moment', moment })
  }

  #hear(member: Member, momentId: string): void {
    const moment = this.#moments.find((m) => m.id === momentId)
    if (!moment || !present(member) || moment.personId === member.booking.personId) return
    if (member.heard.has(momentId)) return
    member.heard.add(momentId)
    const author = this.#members.get(moment.personId)
    if (author && present(author)) author.connection?.send({ type: 'heard' })
  }

  #goodNight(member: Member): void {
    const { booking } = member
    const phase = this.phase
    if (!booking.lit || booking.out || (phase !== 'circle' && phase !== 'farewell')) return
    booking.out = true
    this.#store.markOut(booking.personId)
    this.#broadcastPeople()
  }

  #refuse(member: Member, code: RoomError): void {
    member.connection?.send({ type: 'error', code })
  }

  /** Phases need no broadcast: every client derives them from the same timing. Only the end needs the server. */
  #schedule(): void {
    if (this.#timer) clearTimeout(this.#timer)
    this.#timer = null
    const now = this.#now()
    if (phaseAt(this.#circle, now) === 'closed') {
      // Deferred, so that a room can finish being constructed before it reports that it is over.
      this.#timer = setTimeout(() => this.end(), 0)
      return
    }
    const next = nextBoundary(this.#circle, now)
    if (next === null) return
    // setTimeout overflows after about 24 days, so long waits go in steps.
    this.#timer = setTimeout(() => this.#schedule(), Math.min(next - now, 24 * 60 * 60 * 1000))
  }

  #sendState(member: Member): void {
    member.connection?.send({
      type: 'state',
      now: this.#now(),
      circle: this.info,
      me: this.#me(member),
      people: this.#people(),
      moments: present(member) ? this.#moments : [],
    })
  }

  #me({ booking, momentsLeft }: Member): Me {
    return { id: booking.personId, onTime: booking.onTime, momentsLeft }
  }

  #people(): Person[] {
    return [...this.#members.values()]
      .filter(({ booking, connection }) => booking.lit || connection)
      .map(({ booking, connection }) => ({
        id: booking.personId,
        name: booking.name,
        lit: booking.lit,
        out: booking.out,
        online: connection !== null,
      }))
  }

  #broadcastPeople(): void {
    this.#broadcast({ type: 'people', people: this.#people() })
  }

  #broadcast(message: ServerMessage): void {
    for (const { connection } of this.#members.values()) connection?.send(message)
  }
}
