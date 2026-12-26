import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, test } from 'node:test'
import { Circles, calendarEvent } from '../src/server/circles.ts'
import { type Connection, Room } from '../src/server/room.ts'
import { Store } from '../src/server/store.ts'
import { CLOSE, LIMITS, cleanMoment, type ServerMessage } from '../src/shared/protocol.ts'

const MIN = 60_000
const start = Date.UTC(2026, 11, 26, 16, 0)
const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

class Tab implements Connection {
  messages: ServerMessage[] = []
  closed: number | null = null
  send(message: ServerMessage) {
    this.messages.push(message)
  }
  close(code: number) {
    this.closed = code
  }
  all<T extends ServerMessage['type']>(type: T) {
    return this.messages.filter((m): m is Extract<ServerMessage, { type: T }> => m.type === type)
  }
  last<T extends ServerMessage['type']>(type: T) {
    return this.all(type).at(-1)
  }
}

let sent = 0
const say = (text: string, id = `moment-${++sent}`) => ({ type: 'moment', id, text }) as const

function setup(minutes = -3) {
  const clock = { now: start + minutes * MIN }
  const now = () => clock.now
  const store = new Store(':memory:')
  const circle = store.createCircle('evening', start, clock.now)
  let closed = false
  const open = () => {
    const room = new Room(store.circle(circle.id) ?? circle, store, () => (closed = true), now)
    cleanups.push(() => room.dispose())
    return room
  }
  const room = open()
  const at = (m: number) => (clock.now = start + m * MIN)
  const enter = (name: string, target = room) => {
    const key = target.book(name)
    assert.ok(key)
    const id = store.findBooking(key)?.personId
    assert.ok(id)
    const tab = new Tab()
    assert.ok(target.join(id, tab))
    return { id, key, tab }
  }
  return { clock, store, circle, room, open, at, enter, isClosed: () => closed }
}

test('people see each other arrive, light up and say good night', () => {
  const { room, at, enter } = setup()
  const ana = enter('Ana')
  const bo = enter('Bo')
  room.handle(ana.id, { type: 'light' })
  room.handle(bo.id, { type: 'light' })
  assert.deepEqual(
    bo.tab.last('people')?.people.map((p) => [p.name, p.lit, p.online]),
    [['Ana', true, true], ['Bo', true, true]],
  )
  at(18)
  room.handle(ana.id, { type: 'goodnight' })
  assert.equal(bo.tab.last('people')?.people[0]?.out, true)
})

test('a lamp cannot be lit before the doors open', () => {
  const { room, enter } = setup(-10)
  const ana = enter('Ana')
  room.handle(ana.id, { type: 'light' })
  assert.equal(ana.tab.last('error')?.code, 'too-early')
  assert.equal(ana.tab.last('people')?.people[0]?.lit, false)
})

test('those who come after the silence are latecomers, and may still write', () => {
  const { room, at, enter } = setup()
  const ana = enter('Ana')
  at(1)
  room.handle(ana.id, { type: 'light' })
  at(3)
  const bo = enter('Bo')
  room.handle(bo.id, { type: 'light' })
  assert.equal(ana.tab.last('state')?.me.onTime, true)
  assert.equal(bo.tab.last('state')?.me.onTime, false)
  room.handle(bo.id, say('Rain on the roof'))
  assert.equal(ana.tab.last('moment')?.moment.text, 'Rain on the roof')
})

test('moments are shared only during the circle, and only by those who lit a lamp', () => {
  const { room, at, enter } = setup()
  const ana = enter('Ana')
  const bo = enter('Bo')
  room.handle(ana.id, { type: 'light' })
  at(1)
  room.handle(ana.id, say('Too soon'))
  at(3)
  room.handle(bo.id, say('No lamp'))
  assert.equal(ana.tab.all('moment').length, 0)
  assert.equal(ana.tab.last('error')?.code, 'not-now')
  assert.equal(bo.tab.last('error')?.code, 'not-now')
})

test('moments have limits', () => {
  const { room, at, enter } = setup()
  const ana = enter('Ana')
  room.handle(ana.id, { type: 'light' })
  at(3)
  room.handle(ana.id, say('join us at example.com'))
  assert.equal(ana.tab.last('error')?.code, 'no-links')
  room.handle(ana.id, say('x'.repeat(LIMITS.moment + 1)))
  assert.equal(ana.tab.last('error')?.code, 'too-long')
  for (let i = 0; i < LIMITS.momentsPerPerson; i++) room.handle(ana.id, say(`Good ${i}`))
  assert.equal(ana.tab.last('me')?.me.momentsLeft, 0)
  room.handle(ana.id, say('One more'))
  assert.equal(ana.tab.last('error')?.code, 'too-many-moments')
  assert.equal(ana.tab.all('moment').length, LIMITS.momentsPerPerson)
})

test('"I hear you" reaches only the author, once per listener', () => {
  const { room, at, enter } = setup()
  const [ana, bo, cy] = [enter('Ana'), enter('Bo'), enter('Cy')]
  for (const p of [ana, bo, cy]) room.handle(p.id, { type: 'light' })
  at(3)
  room.handle(ana.id, say('A long swim'))
  const momentId = ana.tab.last('moment')?.moment.id ?? ''
  room.handle(bo.id, { type: 'heard', momentId })
  room.handle(bo.id, { type: 'heard', momentId })
  room.handle(ana.id, { type: 'heard', momentId })
  assert.equal(ana.tab.all('heard').length, 1)
  assert.equal(cy.tab.all('heard').length, 0)
})

test('a flood of messages is refused, but clock checks still work', () => {
  const { clock, room, at, enter } = setup()
  const ana = enter('Ana')
  room.handle(ana.id, { type: 'light' })
  at(3)
  for (let i = 0; i < 40; i++) room.handle(ana.id, { type: 'heard', momentId: 'none' })
  assert.equal(ana.tab.last('error')?.code, 'slow-down')
  room.handle(ana.id, { type: 'ping', t: 7 })
  assert.deepEqual(ana.tab.last('pong'), { type: 'pong', t: 7, now: clock.now })
})

test('a second tab replaces the first, and the old one closing changes nothing', () => {
  const { room, enter } = setup()
  const ana = enter('Ana')
  const second = new Tab()
  room.join(ana.id, second)
  assert.equal(ana.tab.closed, CLOSE.replaced)
  room.leave(ana.id, ana.tab)
  assert.equal(second.last('people')?.people[0]?.online, true)
})

test('names are only for those in the circle', () => {
  const { room, at, enter } = setup()
  const [ana, bo] = [enter('Ana'), enter('Bo')]
  room.handle(ana.id, { type: 'light' })
  const seen = (tab: Tab) => tab.last('people')?.people.map((p) => [p.name, p.voiceId !== ''])
  assert.deepEqual(seen(bo.tab), [['', false], ['Bo', true]])
  room.handle(bo.id, { type: 'light' })
  assert.deepEqual(seen(bo.tab), [['Ana', true], ['Bo', true]])
  at(18)
  room.handle(bo.id, { type: 'goodnight' })
  assert.deepEqual(seen(bo.tab), [['', false], ['Bo', true]])
})

test('an old tab that wakes up neither pushes out the new one nor speaks for it', () => {
  const { room, at, enter } = setup()
  const ana = enter('Ana')
  const [first, second, woken] = [new Tab(), new Tab(), new Tab()]
  room.join(ana.id, first, 'one')
  room.join(ana.id, second, 'two')
  room.handle(ana.id, { type: 'light' }, second)
  room.join(ana.id, woken, 'one', true)
  assert.equal(woken.closed, CLOSE.replaced)
  assert.equal(second.closed, null)
  at(18)
  room.handle(ana.id, { type: 'goodnight' }, first)
  assert.equal(second.last('people')?.people[0]?.out, false)
  // Its own connection may come back, and "Continue here" may take over.
  const again = new Tab()
  room.join(ana.id, again, 'two', true)
  assert.equal(again.closed, null)
  const chosen = new Tab()
  room.join(ana.id, chosen, 'one')
  assert.equal(again.closed, CLOSE.replaced)
})

test('a restart keeps the timer, the lamps and who came on time', () => {
  const { room, open, at, enter } = setup()
  const ana = enter('Ana')
  room.handle(ana.id, { type: 'light' })
  at(5)
  const restarted = open()
  assert.equal(restarted.phase, 'circle')
  const tab = new Tab()
  assert.ok(restarted.join(ana.id, tab))
  const state = tab.last('state')
  assert.equal(state?.me.onTime, true)
  assert.equal(state?.people[0]?.lit, true)
})

test('people who booked but did not come take no seat', () => {
  const { room, enter } = setup()
  for (let i = 0; i < LIMITS.lamps; i++) assert.ok(room.book(`No-show ${i}`))
  const guests = Array.from({ length: LIMITS.lamps + 1 }, (_, i) => enter(`Guest ${i}`))
  for (const guest of guests) room.handle(guest.id, { type: 'light' })
  const [first, last] = [guests[0], guests.at(-1)]
  assert.equal(last?.tab.last('error')?.code, 'full')
  const people = first?.tab.last('people')?.people ?? []
  assert.equal(people.filter((p) => p.lit).length, LIMITS.lamps)
  assert.ok(!people.some((p) => p.name.startsWith('No-show')))
})

test('what people say reaches only those in the circle', () => {
  const { room, at, enter } = setup()
  const [ana, bo, cy] = [enter('Ana'), enter('Bo'), enter('Cy')]
  room.handle(ana.id, { type: 'light' })
  room.handle(cy.id, { type: 'light' })
  at(3)
  room.handle(cy.id, { type: 'goodnight' })
  room.handle(ana.id, say('Between us'))
  assert.equal(bo.tab.all('moment').length + cy.tab.all('moment').length, 0)
  const again = new Tab()
  room.join(bo.id, again)
  assert.deepEqual(again.last('state')?.moments, [])
  room.handle(bo.id, { type: 'light' })
  assert.deepEqual(again.last('state')?.moments.map((m) => m.text), ['Between us'])
})

test('a moment sent twice after a lost connection counts once', () => {
  const { room, at, enter } = setup()
  const [ana, bo] = [enter('Ana'), enter('Bo')]
  room.handle(ana.id, { type: 'light' })
  room.handle(bo.id, { type: 'light' })
  at(3)
  room.handle(ana.id, say('Mango rice', 'same-moment'))
  room.handle(ana.id, say('Mango rice', 'same-moment'))
  assert.equal(bo.tab.all('moment').length, 1)
  assert.equal(ana.tab.last('me')?.me.momentsLeft, LIMITS.momentsPerPerson - 1)
})

test('forgotten names are gone from the disk, not just from the table', () => {
  const dir = mkdtempSync(join(tmpdir(), 'circle-'))
  cleanups.push(() => rmSync(dir, { recursive: true }))
  const store = new Store(join(dir, 'circle.db'))
  const { id } = store.createCircle('evening', start, start)
  store.book(id, 'Unforgettable', start)
  const onDisk = () => readdirSync(dir).some((file) => readFileSync(join(dir, file)).includes('Unforgettable'))
  assert.ok(onDisk())
  store.forget(id)
  assert.ok(!onDisk())
})

test('after the end only numbers remain, and an hour later the names are gone', async () => {
  const { store, circle, room, at, enter, open, isClosed, clock } = setup()
  const ana = enter('Ana')
  enter('Bo')
  room.handle(ana.id, { type: 'light' })
  at(18)
  room.handle(ana.id, { type: 'goodnight' })
  room.dispose()
  at(20)
  open()
  await new Promise((resolve) => setTimeout(resolve, 5))
  assert.ok(isClosed())
  assert.deepEqual(store.totals(circle.id), { booked: 2, arrived: 1, onTime: 1, out: 1, answered: 0, calmer: 0 })

  const circles = new Circles(store, null, () => clock.now)
  cleanups.push(() => circles.dispose())
  assert.equal(store.bookings(circle.id).length, 2)
  at(20 + 60)
  circles.sweep()
  assert.equal(store.bookings(circle.id).length, 0)
  assert.equal(store.findBooking(ana.key), null)
})

test('only counts remain of how people felt, and only of those who agreed to the end', async () => {
  const { store, circle, room, at, enter } = setup()
  const [ana, bo, cy, dee] = [enter('Ana'), enter('Bo'), enter('Cy'), enter('Dee')]
  for (const p of [ana, bo, cy, dee]) room.handle(p.id, { type: 'light' })
  at(10)
  room.handle(dee.id, { type: 'marks', marks: { before: 1, after: 5 } })
  at(18)
  room.handle(ana.id, { type: 'marks', marks: { before: 2, after: 4 } })
  room.handle(ana.id, { type: 'marks', marks: { before: 2, after: 5 } })
  room.handle(bo.id, { type: 'marks', marks: { before: 4, after: 4 } })
  room.handle(cy.id, { type: 'marks', marks: { before: 1, after: 5 } })
  room.handle(cy.id, { type: 'marks', marks: null })
  room.handle(ana.id, { type: 'goodnight' })
  at(20)
  room.end()
  const totals = store.totals(circle.id)
  assert.deepEqual([totals?.answered, totals?.calmer], [2, 1])
})

test('nobody is held: one can say good night before the others, and still be counted', () => {
  const { store, circle, room, at, enter } = setup()
  const [ana, bo] = [enter('Ana'), enter('Bo')]
  for (const p of [ana, bo]) room.handle(p.id, { type: 'light' })
  at(1)
  room.handle(bo.id, { type: 'goodnight' })
  assert.equal(ana.tab.last('people')?.people.find((p) => p.id === bo.id)?.out, true)
  at(5)
  room.handle(ana.id, { type: 'goodnight', marks: { before: 1, after: 4 } })
  room.end()
  const totals = store.totals(circle.id)
  assert.deepEqual([totals?.out, totals?.answered, totals?.calmer], [2, 1, 1])
})

test('consent taken back while offline is respected, even after too many messages', () => {
  const { store, circle, room, at, enter } = setup()
  const ana = enter('Ana')
  room.handle(ana.id, { type: 'light' })
  at(18)
  room.handle(ana.id, { type: 'marks', marks: { before: 1, after: 5 } })
  for (let i = 0; i < 40; i++) room.handle(ana.id, { type: 'heard', momentId: 'none' })
  room.handle(ana.id, { type: 'goodnight', marks: null })
  room.end()
  assert.equal(store.totals(circle.id)?.answered, 0)
})

test('a practice circle starts with the first lamp', () => {
  const clock = { now: start }
  const store = new Store(':memory:')
  const circles = new Circles(store, null, () => clock.now)
  cleanups.push(() => circles.dispose())
  const room = circles.next()
  assert.ok(room)
  assert.equal(circles.next(), room)
  const key = room.book('Ana') ?? ''
  const id = store.findBooking(key)?.personId ?? ''
  const tab = new Tab()
  room.join(id, tab)
  room.handle(id, { type: 'light' })
  assert.equal(tab.last('circle')?.circle.startsAt, start + 20_000)
  clock.now += 21_000
  assert.equal(room.phase, 'silence')
  assert.notEqual(circles.next(), room)
})

test('a practice circle nobody starts is forgotten', () => {
  const clock = { now: start }
  const store = new Store(':memory:')
  const circles = new Circles(store, null, () => clock.now)
  cleanups.push(() => circles.dispose())
  const room = circles.next()
  const key = room?.book('Ana') ?? ''
  clock.now += 61 * MIN
  circles.sweep()
  assert.equal(store.findBooking(key), null)
})

test('a moment keeps its lines, without the empty ones', () => {
  assert.equal(cleanMoment(' Rain.\r\n\n  Tea \t with\u0007 ginger. \n'), 'Rain.\nTea with ginger.')
  assert.equal(cleanMoment(' \n '), '')
})

test('the calendar event reminds an hour and five minutes ahead', () => {
  const { store, circle } = setup()
  const event = calendarEvent(store.circle(circle.id) ?? circle, 'https://example.org/', start) ?? ''
  assert.match(event, /DTSTART:20261226T160000Z/)
  assert.match(event, /DTEND:20261226T162000Z/)
  assert.match(event, /TRIGGER:-PT60M/)
  assert.match(event, /TRIGGER:-PT5M/)
})

/** An evening somebody made, with people in it and an ear for what is told about them. */
function ownCircle(open: boolean, names: string[]) {
  const clock = { now: start - 4 * MIN }
  const store = new Store(':memory:')
  const finished: string[][] = []
  const removed: string[] = []
  const people = {
    role: (id: string) => (id === 'Olga' ? ('host' as const) : ('member' as const)),
    level: () => 0 as const,
    isBlocked: () => false,
    finished: (_: string, who: { accountId: string }[]) => void finished.push(who.map((p) => p.accountId)),
    removed: (id: string) => void removed.push(id),
    reported: () => undefined,
    remind: () => undefined,
  }
  const circle = store.createCircle('evening', start, clock.now, { open, madeBy: 'Ana' })
  const room = new Room(circle, store, () => undefined, () => clock.now, null, people)
  cleanups.push(() => room.dispose())
  const tabs = names.map((name) => {
    const tab = new Tab()
    const id = store.findBooking(room.book(name, name) ?? '')?.personId ?? ''
    room.join(id, tab)
    room.handle(id, { type: 'light' })
    return { id, tab }
  })
  return { clock, room, tabs, finished, removed }
}

test('whoever makes a private circle looks after it, but not after the hosts', () => {
  const { room, tabs, removed } = ownCircle(false, ['Ana', 'Niran', 'Olga'])
  const [ana, niran, olga] = tabs
  assert.equal(ana?.tab.last('state')?.me.role, 'host')
  room.handle(ana!.id, { type: 'remove', personId: olga!.id })
  room.handle(ana!.id, { type: 'remove', personId: niran!.id })
  assert.ok(room.isRemoved('Niran') && !room.isRemoved('Olga'))
  assert.deepEqual(removed, [], 'only a host of the whole place leaves a mark on an account')
  // And a host can still stop the maker.
  room.handle(olga!.id, { type: 'remove', personId: ana!.id })
  assert.deepEqual(removed, ['Ana'])
})

test('whoever makes an open circle has no power over strangers', () => {
  const { room, tabs, removed } = ownCircle(true, ['Ana', 'Niran'])
  assert.equal(tabs[0]?.tab.last('state')?.me.role, 'member')
  room.handle(tabs[0]!.id, { type: 'remove', personId: tabs[1]!.id })
  assert.deepEqual(removed, [])
})

test('a circle made for oneself alone counts for nothing', () => {
  for (const names of [['Ana'], ['Ana', 'Niran']]) {
    const { clock, room, tabs, finished } = ownCircle(false, names)
    clock.now = start + 18 * MIN
    for (const { id } of tabs) room.handle(id, { type: 'ping', t: 0 })
    room.end()
    assert.deepEqual(finished, names.length > 1 ? [names] : [])
  }
})
