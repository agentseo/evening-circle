import type { Role } from '../shared/account.ts'
import type { Level } from '../shared/growth.ts'
import { DURATIONS, type Phase, REMINDERS, latestFarewell, nextBoundary, phaseAt, planFarewell } from '../shared/phase.ts'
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

/** What a circle needs to know and tell about people with accounts. */
export interface People {
  role(accountId: string): Role
  level(accountId: string): Level
  isBlocked(accountId: string): boolean
  /** Those who sat through the silence and said good night when they were ready, and what they did that evening. */
  finished(circleId: string, people: { accountId: string; spoke: boolean; hears: number; heard: number }[]): void
  removed(accountId: string, about: { circleId: string; by: string; name: string }): void
  reported(accountId: string, about: { circleId: string; by: string; name: string; note: string }): void
  /** The circle they have a place in starts soon. */
  remind(accountIds: string[], about: { circleId: string; minutes: number; others: number }): void
}

interface Member {
  booking: BookingRow
  role: Role
  level: Level
  /** For the tally of the evening. */
  spoke: boolean
  hears: number
  answers: number
  /** They were here for the good night, the common one or their own. */
  stayed: boolean
  /** Whom this person has already reported tonight. */
  reports: Set<string>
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

/** For work that nobody waits for: a full disk must not end the evening for everyone. */
function unlessItFails(work: () => void): void {
  try {
    work()
  } catch (error) {
    console.error('The circle could not save something:', error)
  }
}

/** The clock is looked at once a minute. */
const REMINDER_LATE_MS = 3 * 60_000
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
  #people: People | null
  #mic: Mic | null = null
  #ticker: NodeJS.Timeout | null = null

  constructor(
    circle: CircleRow,
    store: Store,
    onClosed: () => void,
    now: () => number = Date.now,
    voice: Voice | null = null,
    people: People | null = null,
  ) {
    this.id = circle.id
    this.#circle = circle
    this.#store = store
    this.#onClosed = onClosed
    this.#now = now
    this.#voice = voice
    this.#people = people
    for (const booking of store.bookings(circle.id)) {
      const blocked = booking.accountId !== null && people?.isBlocked(booking.accountId)
      if (!booking.removed && !blocked) this.#admit(booking)
    }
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
      this.#ticker = setInterval(() => unlessItFails(() => this.tick()), 1_000)
    }
    this.#schedule()
  }

  get phase(): Phase {
    return phaseAt(this.#circle, this.#now())
  }

  get info(): CircleInfo {
    // One by one: who made the circle is nobody's business.
    const { id, kind, startsAt, farewellAt, solo, open } = this.#circle
    return { id, kind, startsAt, farewellAt, solo, open, booked: this.#members.size }
  }

  madeBy(accountId: string): boolean {
    return this.#circle.madeBy === accountId
  }

  placeOf(accountId: string): 'going' | 'left' | null {
    const place = this.#of(accountId)?.booking
    return place ? (place.out ? 'left' : 'going') : null
  }

  /** Tells those who haven't lit their lamp, an open tab may be long forgotten, that it starts soon: each time once, even after a restart. */
  remind(): void {
    const { startsAt, kind } = this.#circle
    if (startsAt === null || kind !== 'evening') return
    const left = startsAt - this.#now()
    const due = REMINDERS.filter((before) => left <= before).length
    const before = REMINDERS[due - 1]
    // Kept first: a letter lost is better than a letter every minute.
    if (before === undefined || left <= 0 || !this.#store.markReminded(this.id, due)) return
    // The circle was made, or the server woke up, long after this moment: "in an hour" would no longer be true.
    if (before - left > REMINDER_LATE_MS) return
    const away = [...this.#members.values()].flatMap(({ booking }) =>
      booking.accountId !== null && !booking.lit ? [booking.accountId] : [],
    )
    if (away.length > 0) this.#people?.remind(away, { circleId: this.id, minutes: before / 60_000, others: this.#members.size - 1 })
  }

  /** Held from now on whoever cancels. */
  makeOfficial(): void {
    this.#circle = { ...this.#circle, made: false, madeBy: null }
  }

  /** Who invites to a private circle: the name its maker goes by there. */
  get inviter(): string | null {
    const { open, madeBy } = this.#circle
    return (!open && madeBy !== null && this.#of(madeBy)?.booking.name) || null
  }

  /** A new key to the place this person already has. */
  enter(accountId: string): string | null {
    const place = this.#of(accountId)?.booking
    return place ? this.#store.rekey(place.personId) : null
  }

  /** Null when there is no room left. Booking again from another device moves the same place there. */
  book(name: string, accountId: string | null = null): string | null {
    const mine = accountId === null ? null : this.#store.bookingOf(this.id, accountId)
    if (mine) return this.#store.rekey(mine.personId)
    if (this.#members.size >= LIMITS.bookings) return null
    const { key } = this.#store.book(this.id, name, this.#now(), accountId)
    const booking = this.#store.findBooking(key)
    if (!booking) throw new Error('A booking disappeared right after it was made')
    this.#admit(booking)
    this.#broadcastPeople()
    return key
  }

  /** False once their lamp is lit: a new booking would be a new person, with nothing to answer for. */
  cancel(personId: string): boolean {
    const member = this.#members.get(personId)
    if (!member) return true
    if (member.booking.lit) return false
    this.#store.cancel(personId)
    this.#members.delete(personId)
    member.connection?.close(CLOSE.unknownKey)
    this.#broadcastPeople()
    this.callOff()
    return true
  }

  /** Nobody is coming to a circle somebody made, so its time is free again. */
  callOff(): void {
    if (this.#circle.made && this.#members.size === 0 && (this.phase === 'booking' || this.phase === 'gather')) {
      this.end()
      unlessItFails(() => this.#store.callOff(this.id))
    }
  }

  /** Was this person asked to leave? Then they can't come back tonight, not even after a restart. */
  isRemoved(accountId: string): boolean {
    return this.#store.bookingOf(this.id, accountId)?.removed ?? false
  }

  /** Takes someone out of the circle for good, together with what they wrote. */
  expel(accountId: string): void {
    const member = this.#of(accountId)
    if (!member) return
    this.#store.markRemoved(member.booking.personId)
    this.#takeOut(member, CLOSE.removed)
    this.callOff()
  }

  /** Takes back the place of someone who deleted their account, together with what they wrote. */
  forgetAccount(accountId: string): void {
    if (this.madeBy(accountId)) this.#circle = { ...this.#circle, madeBy: null }
    const member = this.#of(accountId)
    if (!member) return
    this.#store.cancel(member.booking.personId)
    this.#takeOut(member, CLOSE.unknownKey)
    this.callOff()
  }

  #takeOut(member: Member, code: number): void {
    const { personId, voiceId } = member.booking
    this.#members.delete(personId)
    this.#moments = this.#moments.filter((m) => m.personId !== personId)
    member.connection?.close(code)
    this.#mic?.release(personId)
    this.#mic?.expel(voiceId)
    this.#broadcast({ type: 'gone', personId })
    this.#broadcastPeople()
  }

  /** The owner has just made them a host, or no longer one. */
  roleChanged(accountId: string): void {
    const member = this.#of(accountId)
    if (!member || !this.#people) return
    member.role = this.#people.role(accountId)
    member.connection?.send({ type: 'me', me: this.#me(member) })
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
    if (present(member) && this.phase === 'farewell') member.stayed = true
    if (message.type === 'ping') {
      member.connection.send({ type: 'pong', t: message.t, now })
      return
    }
    // Letting go must always work, however busy the connection has been.
    if (message.type === 'releaseMic') return this.#mic?.release(personId)
    if (message.type === 'marks') return this.phase === 'farewell' ? this.#count(member, message.marks) : undefined
    if (message.type === 'goodnight') {
      // Their own farewell may come sooner than the common one.
      if (message.marks !== undefined && (this.phase === 'circle' || this.phase === 'farewell')) this.#count(member, message.marks)
      return this.#goodNight(member)
    }
    if (message.type === 'quiet') return this.#quiet(member, message.personId)
    if (message.type === 'remove') return this.#remove(member, message.personId)
    if (message.type === 'report') return this.#report(member, message.personId, message.note)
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
        if (this.#mic?.state.holderId === personId) member.spoke = true
        return this.#mic?.opened(personId)
    }
  }

  /** Lets someone in the circle hear the others. Null for everyone else. */
  async voicePass(personId: string): Promise<{ url: string; token: string } | null> {
    const member = this.#members.get(personId)
    const phase = this.phase
    if (!this.#voice || !member || !present(member) || (phase !== 'silence' && phase !== 'circle')) return null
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
    // If the disk refuses, people still get to go to sleep. The next start closes the circle in the database.
    unlessItFails(() => this.#store.close(this.id, answers.length, answers.filter((m) => m.calmer).length))
    unlessItFails(() => this.#tally())
    for (const member of this.#members.values()) {
      member.connection?.close(CLOSE.circleOver)
      member.connection = null
    }
    this.#moments = []
    this.#members.clear()
    this.#onClosed()
  }

  /** Whoever made a private circle looks after it. In an open one everybody is a stranger to them. */
  #hosting({ role, booking }: Member): Role {
    const { open, madeBy } = this.#circle
    return role === 'member' && !open && madeBy !== null && madeBy === booking.accountId ? 'host' : role
  }

  #of(accountId: string): Member | undefined {
    return [...this.#members.values()].find((m) => m.booking.accountId === accountId)
  }

  /** Practice counts for nothing. An evening is as long as each of them needed. */
  #tally(): void {
    if (this.#circle.kind !== 'evening') return
    const whole = [...this.#members.values()].flatMap(({ booking, stayed, spoke, hears, answers }) =>
      booking.accountId !== null && booking.onTime && stayed
        ? [{ accountId: booking.accountId, spoke, hears, heard: answers }]
        : [],
    )
    // Nobody grows their lamp in a circle made for themselves alone.
    if (this.#circle.made && whole.length < 2) return
    this.#people?.finished(this.id, whole)
  }

  /** Hosts look after everyone except each other. The owner looks after the hosts too. */
  #mayLead(member: Member, personId: string): Member | null {
    const other = this.#members.get(personId)
    if (!other || other === member || !present(member) || this.#hosting(member) === 'member') return null
    return member.role === 'owner' || other.role === 'member' ? other : null
  }

  #quiet(member: Member, personId: string): void {
    if (!this.#mayLead(member, personId)) return this.#refuse(member, 'not-now')
    this.#mic?.release(personId)
  }

  #remove(member: Member, personId: string): void {
    const other = this.#mayLead(member, personId)
    const by = member.booking.accountId
    if (!other || other.booking.accountId === null || by === null) return this.#refuse(member, 'not-now')
    const { accountId, name } = other.booking
    this.expel(accountId)
    // Only those the owner trusts leave a mark on an account. Whoever made a private circle just closes its door.
    if (member.role !== 'member') this.#people?.removed(accountId, { circleId: this.id, by, name })
  }

  /** Someone who has already said good night can still be reported. The owner can't: they would read it themselves. */
  #report(member: Member, personId: string, raw: string): void {
    const other = this.#members.get(personId)
    const by = member.booking.accountId
    const note = cleanMoment(raw).slice(0, LIMITS.report)
    if (other?.role === 'owner') return this.#refuse(member, 'not-now')
    if (!other?.booking.lit || other === member || !present(member) || other.booking.accountId === null || by === null) {
      return this.#refuse(member, 'not-now')
    }
    if (!member.reports.has(personId)) {
      this.#people?.reported(other.booking.accountId, { circleId: this.id, by, name: other.booking.name, note })
      member.reports.add(personId)
    }
    member.connection?.send({ type: 'reported' })
  }

  #admit(booking: BookingRow): void {
    const { accountId } = booking
    this.#members.set(booking.personId, {
      booking,
      role: (accountId !== null && this.#people?.role(accountId)) || 'member',
      level: (accountId !== null && this.#people?.level(accountId)) || 0,
      spoke: false,
      hears: 0,
      answers: 0,
      stayed: false,
      reports: new Set(),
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
    const onTime = phase === 'gather' || phase === 'silence'
    // Kept first: if that fails, the lamp is not lit yet and can be tried again.
    this.#store.markLit(booking.personId, onTime)
    booking.lit = true
    booking.onTime = onTime
    this.#sendState(member)
    this.#broadcastPeople()
  }

  #start(): void {
    const { kind } = this.#circle
    const startsAt = this.#now() + DURATIONS[kind].gather
    const farewellAt = planFarewell(kind, startsAt)
    // Kept first: a circle that began only in memory would never end.
    this.#store.setTiming(this.id, startsAt, farewellAt)
    this.#circle = { ...this.#circle, startsAt, farewellAt }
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
    if (!this.#mic || this.phase !== 'circle' || lastCall || !present(member)) return this.#refuse(member, 'not-now')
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
    // Whoever has the microphone must be shown even if this can't be kept.
    unlessItFails(() => this.#store.setTiming(this.id, startsAt, farewellAt))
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
    member.hears += 1
    const author = this.#members.get(moment.personId)
    if (!author) return
    author.answers += 1
    if (present(author)) author.connection?.send({ type: 'heard' })
  }

  #count(member: Member, marks: SharedMarks): void {
    if (present(member)) member.calmer = marks && marks.after > marks.before
  }

  #goodNight(member: Member): void {
    const { booking } = member
    const phase = this.phase
    if (!booking.lit || booking.out || phase === 'closed') return
    // Nobody is held here. Whoever leaves before the circle has simply gone to bed.
    if (phase === 'circle' || phase === 'farewell') member.stayed = true
    this.#mic?.release(booking.personId)
    this.#store.markOut(booking.personId)
    booking.out = true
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
      people: this.#seenBy(member),
      moments: present(member) ? this.#moments : [],
      mic: this.#mic?.state ?? null,
    })
  }

  #me(member: Member): Me {
    const { booking, momentsLeft } = member
    return { id: booking.personId, onTime: booking.onTime, momentsLeft, role: this.#hosting(member) }
  }

  /** Names are for those in the circle. Whoever is still at the door sees only the lamps. */
  #seenBy(viewer: Member): Person[] {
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
          host: known && member.role !== 'member',
          owner: known && member.role === 'owner',
          level: known ? member.level : 0,
        }
      })
  }

  #broadcastPeople(): void {
    for (const member of this.#members.values())
      member.connection?.send({ type: 'people', people: this.#seenBy(member) })
  }

  #broadcast(message: ServerMessage): void {
    for (const { connection } of this.#members.values()) connection?.send(message)
  }
}
