import { DURATIONS, type Phase, latestFarewell, nextBoundary, phaseAt, planFarewell } from '../shared/phase.ts'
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
  type SharedMarks,
  cleanMoment,
  hasLink,
} from '../shared/protocol.ts'
import { Mic } from './mic.ts'
import type { BookingRow, CircleRow, Store } from './store.ts'
import type { Voice } from './voice.ts'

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
  lastSeen: number
  /** Did they become calmer? Kept only until the circle ends, and only if they agreed. */
  calmer: boolean | null
  /** The browser tab they are in, so that an old tab waking up cannot push out a newer one. */
  tab: string | null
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
  #voice: Voice | null
  #mic: Mic | null = null
  #ticker: NodeJS.Timeout | null = null

  constructor(
    circle: CircleRow,
    store: Store,
    onClosed: () => void,
    now: () => number = Date.now,
    voice: Voice | null = null,
  ) {
    this.id = circle.id
    this.#circle = circle
    this.#store = store
    this.#onClosed = onClosed
    this.#now = now
    this.#voice = voice
    for (const booking of store.bookings(circle.id)) this.#admit(booking)
    if (voice) {
      this.#mic = new Mic({
        room: circle.id,
        voice,
        now,
        present: () => this.#voiceIds(),
        lastSeen: (id) => this.#members.get(id)?.lastSeen ?? 0,
        onChange: (change) => this.#micChanged(change),
      })
      // The last speaker's extra time must not outlive a restart that cut them off.
      if (this.phase === 'circle') this.#planFarewell('released')
      this.#ticker = setInterval(() => this.tick(), 1_000)
    }
    this.#schedule()
  }

  get phase(): Phase {
    return phaseAt(this.#circle, this.#now())
  }

  get info(): CircleInfo {
    return { ...this.#circle, booked: this.#members.size, solo: false }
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
    this.#mic?.release(personId)
    this.#store.cancel(personId)
    this.#members.delete(personId)
    member.connection?.close(CLOSE.unknownKey)
    this.#broadcastPeople()
  }

  /** Attaches a connection to a booked person. A tab opened on purpose replaces the one before it. */
  join(personId: string, connection: Connection, tab: string | null = null, returning = false): boolean {
    const member = this.#members.get(personId)
    if (!member || this.phase === 'closed') return false
    if (returning && member.tab !== null && member.tab !== tab) {
      connection.close(CLOSE.replaced)
      return true
    }
    member.tab = tab
    member.connection?.close(CLOSE.replaced)
    member.connection = connection
    member.lastSeen = this.#now()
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

  handle(personId: string, message: Exclude<ClientMessage, { type: 'join' }>, from?: Connection): void {
    const member = this.#members.get(personId)
    if (!member?.connection || (from && from !== member.connection)) return
    const now = this.#now()
    member.lastSeen = now
    if (message.type === 'ping') {
      member.connection.send({ type: 'pong', t: message.t, now })
      return
    }
    // Letting go must always work, however busy the connection has been.
    if (message.type === 'releaseMic') return this.#mic?.release(personId)
    if (message.type === 'marks') return this.#count(member, message.marks)
    if (message.type === 'goodnight') {
      if (message.marks !== undefined) this.#count(member, message.marks)
      return this.#goodNight(member)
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
      case 'takeMic':
        return this.#takeMic(member)
      case 'micOpen':
        return this.#mic?.opened(personId)
    }
  }

  /** Lets someone in the circle hear the others. Null for everyone else. */
  async voicePass(personId: string): Promise<{ url: string; token: string } | null> {
    const member = this.#members.get(personId)
    const phase = this.phase
    if (!this.#voice || !member || !present(member) || phase === 'farewell' || phase === 'closed') return null
    return { url: this.#voice.url, token: await this.#voice.token(this.id, member.booking.voiceId) }
  }

  /** Runs every second when there is a voice service. */
  tick(): void {
    const phase = this.phase
    if (phase === 'silence' || phase === 'circle') return this.#mic?.tick()
    const holder = this.#mic?.state.holderId
    if (holder) this.#mic?.release(holder)
  }

  dispose(): void {
    if (this.#timer) clearTimeout(this.#timer)
    if (this.#ticker) clearInterval(this.#ticker)
    this.#timer = null
    this.#ticker = null
    this.#mic?.dispose()
  }

  /** Closes the circle for everyone and forgets what was said. */
  end(): void {
    this.dispose()
    // A leftover empty voice room closes by itself, so a failure here changes nothing.
    this.#voice?.close(this.id).catch(() => undefined)
    const answers = [...this.#members.values()].filter((m) => m.calmer !== null)
    this.#store.close(this.id, answers.length, answers.filter((m) => m.calmer).length)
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
      lastSeen: 0,
      calmer: null,
      tab: null,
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

  #takeMic(member: Member): void {
    const { startsAt, kind } = this.#circle
    const lastCall = startsAt === null || this.#now() >= planFarewell(kind, startsAt)
    if (!this.#mic || this.phase !== 'circle' || lastCall || !present(member) || !member.booking.onTime) {
      return this.#refuse(member, 'not-now')
    }
    // Losing the race needs no message: the screen already shows who took it.
    this.#mic.take(member.booking.personId)
  }

  #micChanged(change: 'taken' | 'released' | 'status'): void {
    if (!this.#mic) return
    if (change !== 'status' && this.phase === 'circle') this.#planFarewell(change)
    this.#broadcast({ type: 'mic', mic: this.#mic.state })
  }

  /** While someone speaks, the farewell waits for them, up to the limit. */
  #planFarewell(change: 'taken' | 'released'): void {
    const { startsAt, kind } = this.#circle
    if (startsAt === null) return
    const farewellAt =
      change === 'taken' ? latestFarewell(kind, startsAt) : Math.max(planFarewell(kind, startsAt), this.#now())
    if (farewellAt === this.#circle.farewellAt) return
    this.#circle = { ...this.#circle, farewellAt }
    this.#store.setTiming(this.id, startsAt, farewellAt)
    this.#broadcast({ type: 'circle', circle: this.info })
    this.#schedule()
  }

  #voiceIds(): Map<string, string> {
    return new Map(
      [...this.#members.values()].filter(present).map(({ booking }) => [booking.personId, booking.voiceId]),
    )
  }

  #hear(member: Member, momentId: string): void {
    const moment = this.#moments.find((m) => m.id === momentId)
    if (!moment || !present(member) || moment.personId === member.booking.personId) return
    if (member.heard.has(momentId)) return
    member.heard.add(momentId)
    const author = this.#members.get(moment.personId)
    if (author && present(author)) author.connection?.send({ type: 'heard' })
  }

  #count(member: Member, marks: SharedMarks): void {
    if (this.phase === 'farewell' && present(member)) member.calmer = marks && marks.after > marks.before
  }

  #goodNight(member: Member): void {
    const { booking } = member
    const phase = this.phase
    if (!booking.lit || booking.out || (phase !== 'circle' && phase !== 'farewell')) return
    this.#mic?.release(booking.personId)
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
      people: this.#people(member),
      moments: present(member) ? this.#moments : [],
      mic: this.#mic?.state ?? null,
    })
  }

  #me({ booking, momentsLeft }: Member): Me {
    return { id: booking.personId, onTime: booking.onTime, momentsLeft, role: 'member' }
  }

  /** Names are for those in the circle. Whoever is still at the door sees only the lamps. */
  #people(viewer: Member): Person[] {
    const inside = present(viewer)
    return [...this.#members.values()]
      .filter(({ booking, connection }) => booking.lit || connection)
      .map((member) => {
        const { booking, connection } = member
        const known = inside || member === viewer
        return {
          id: booking.personId,
          voiceId: known ? booking.voiceId : '',
          name: known ? booking.name : '',
          lit: booking.lit,
          out: booking.out,
          online: connection !== null,
          host: false,
          level: 0,
        }
      })
  }

  #broadcastPeople(): void {
    for (const member of this.#members.values())
      member.connection?.send({ type: 'people', people: this.#people(member) })
  }

  #broadcast(message: ServerMessage): void {
    for (const { connection } of this.#members.values()) connection?.send(message)
  }
}
