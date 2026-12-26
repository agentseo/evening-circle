import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, test } from 'node:test'
import { type Connection, Room } from '../src/server/room.ts'
import { Store } from '../src/server/store.ts'
import { LiveKitVoice, type Voice } from '../src/server/voice.ts'
import type { MicState, ServerMessage } from '../src/shared/protocol.ts'

const MIN = 60_000
const start = Date.UTC(2026, 11, 26, 16, 0)
const rooms: Room[] = []
afterEach(() => {
  for (const room of rooms.splice(0)) room.dispose()
})

/** Remembers who may speak, as the real service does, and can stop answering. */
class FakeVoice implements Voice {
  url = 'ws://voice.test'
  speakers = new Set<string>()
  mostAtOnce = 0
  broken = false
  async token(room: string, voiceId: string) {
    return `${room}/${voiceId}`
  }
  async allow(_room: string, voiceId: string) {
    await this.#answer()
    this.speakers.add(voiceId)
    this.mostAtOnce = Math.max(this.mostAtOnce, this.speakers.size)
  }
  async reconcile(_room: string, holder: string | null, isPresent: (id: string) => boolean) {
    await this.#answer()
    for (const id of this.speakers) if (id !== holder || !isPresent(id)) this.speakers.delete(id)
    return holder !== null && this.speakers.has(holder)
  }
  /** Whoever was put out for good, with every pass they held. */
  expelled: string[] = []
  async expel(_room: string, voiceId: string) {
    await this.#answer()
    this.speakers.delete(voiceId)
    this.expelled.push(voiceId)
  }
  async close() {}
  async #answer() {
    await new Promise(setImmediate)
    if (this.broken) throw new Error('No answer')
  }
}

class Tab implements Connection {
  mic: MicState | null = null
  error: string | null = null
  send(message: ServerMessage) {
    if (message.type === 'state' || message.type === 'mic') this.mic = message.mic
    if (message.type === 'error') this.error = message.code
  }
  close() {}
}

const settled = async () => {
  for (let i = 0; i < 30; i++) await new Promise(setImmediate)
}

async function setup() {
  const clock = { now: start - 3 * MIN }
  const store = new Store(':memory:')
  const voice = new FakeVoice()
  const circle = store.createCircle('evening', start, clock.now)
  const open = () => {
    const room = new Room(store.circle(circle.id) ?? circle, store, () => {}, () => clock.now, voice)
    rooms.push(room)
    return room
  }
  const room = open()
  const enter = (name: string) => {
    const booking = store.findBooking(room.book(name) ?? '')
    assert.ok(booking)
    const tab = new Tab()
    room.join(booking.personId, tab)
    room.handle(booking.personId, { type: 'light' })
    return { id: booking.personId, voiceId: booking.voiceId, tab }
  }
  const [ana, bo] = [enter('Ana'), enter('Bo')]
  const at = (minutes: number) => (clock.now = start + minutes * MIN)
  /** Time passes, with both browsers still answering. */
  const pass = async (seconds: number, ...awake: { id: string }[]) => {
    for (let i = 0; i < seconds; i++) {
      clock.now += 1_000
      for (const person of awake) room.handle(person.id, { type: 'ping', t: 0 })
      room.tick()
      await settled()
    }
  }
  at(3)
  await settled()
  return { clock, store, circle, voice, room, open, enter, ana, bo, at, pass }
}

test('of two people reaching for the microphone, one gets it', async () => {
  const { room, voice, ana, bo } = await setup()
  assert.equal(ana.tab.mic?.status, 'free')
  room.handle(ana.id, { type: 'takeMic' })
  room.handle(bo.id, { type: 'takeMic' })
  await settled()
  assert.deepEqual(bo.tab.mic, { status: 'held', holderId: ana.id })
  assert.deepEqual([...voice.speakers], [ana.voiceId])
})

test('two people are never heard at once, however fast the microphone changes hands', async () => {
  const { room, voice, ana, bo } = await setup()
  for (let i = 0; i < 40; i++) {
    const [one, other] = i % 2 ? [ana, bo] : [bo, ana]
    room.handle(one.id, { type: 'takeMic' })
    for (let wait = 0; wait < i % 5; wait++) await new Promise(setImmediate)
    room.tick()
    room.handle(one.id, { type: 'releaseMic' })
    room.handle(other.id, { type: 'takeMic' })
    if (i % 8 === 7) await new Promise((resolve) => setTimeout(resolve, 5))
  }
  await settled()
  assert.equal(voice.mostAtOnce, 1)
})

test('the microphone is free only after the voice service confirms the silence', async () => {
  const { room, voice, ana, bo, pass } = await setup()
  room.handle(ana.id, { type: 'takeMic' })
  await settled()
  voice.broken = true
  room.handle(ana.id, { type: 'releaseMic' })
  assert.equal(bo.tab.mic?.status, 'settling')
  await settled()
  assert.equal(bo.tab.mic?.status, 'off')
  room.handle(bo.id, { type: 'takeMic' })
  assert.equal(bo.tab.mic?.holderId, null)
  voice.broken = false
  await pass(3, ana, bo)
  assert.equal(bo.tab.mic?.status, 'free')
  assert.equal(voice.speakers.size, 0)
})

test('a microphone that never opens, or whose owner disappears, comes back', async () => {
  const { room, voice, ana, bo, pass } = await setup()
  room.handle(ana.id, { type: 'takeMic' })
  await pass(17, ana, bo)
  assert.equal(bo.tab.mic?.status, 'free')

  room.handle(ana.id, { type: 'takeMic' })
  room.handle(ana.id, { type: 'micOpen' })
  await pass(60, ana, bo)
  assert.equal(bo.tab.mic?.holderId, ana.id)
  await pass(12, bo)
  assert.equal(bo.tab.mic?.status, 'free')
  assert.equal(voice.speakers.size, 0)
})

test('a speaker whose voice connection broke does not keep the microphone', async () => {
  const { room, voice, ana, bo, pass } = await setup()
  room.handle(ana.id, { type: 'takeMic' })
  await settled()
  room.handle(ana.id, { type: 'micOpen' })
  voice.speakers.clear()
  await pass(6, ana, bo)
  assert.equal(bo.tab.mic?.status, 'free')
})

test('letting go works even after too many messages', async () => {
  const { room, ana, bo } = await setup()
  room.handle(ana.id, { type: 'takeMic' })
  await settled()
  for (let i = 0; i < 40; i++) room.handle(ana.id, { type: 'heard', momentId: 'none' })
  assert.equal(ana.tab.error, 'slow-down')
  room.handle(ana.id, { type: 'releaseMic' })
  await settled()
  assert.equal(bo.tab.mic?.status, 'free')
})

test('saying good night puts the microphone down', async () => {
  const { room, voice, ana, bo } = await setup()
  room.handle(ana.id, { type: 'takeMic' })
  await settled()
  room.handle(ana.id, { type: 'goodnight' })
  await settled()
  assert.equal(bo.tab.mic?.status, 'free')
  assert.equal(voice.speakers.size, 0)
  assert.equal(await room.voicePass(ana.id), null)
})

test('someone who comes after the silence may speak like everyone else', async () => {
  const { room, enter } = await setup()
  const cy = enter('Cy')
  assert.equal(cy.tab.mic?.status, 'free')
  assert.ok(await room.voicePass(cy.id))
  room.handle(cy.id, { type: 'takeMic' })
  await settled()
  assert.equal(cy.tab.error, null)
  assert.equal(cy.tab.mic?.holderId, cy.id)
})

test('the farewell waits for the last speaker, and nobody else starts', async () => {
  const { room, ana, bo, at, clock } = await setup()
  at(16)
  room.handle(ana.id, { type: 'takeMic' })
  await settled()
  at(20)
  assert.equal(room.phase, 'circle')
  room.handle(ana.id, { type: 'releaseMic' })
  assert.equal(room.phase, 'farewell')
  assert.equal(room.info.farewellAt, clock.now)
  room.handle(bo.id, { type: 'takeMic' })
  assert.equal(bo.tab.error, 'not-now')
})

test('a short turn does not move the farewell, and no turn outlasts the limit', async () => {
  const { room, voice, ana, at, pass } = await setup()
  const planned = room.info.farewellAt
  room.handle(ana.id, { type: 'takeMic' })
  await settled()
  room.handle(ana.id, { type: 'releaseMic' })
  assert.equal(room.info.farewellAt, planned)
  await settled()
  at(16)
  room.handle(ana.id, { type: 'takeMic' })
  await settled()
  at(30)
  assert.equal(room.phase, 'farewell')
  await pass(1, ana)
  assert.equal(voice.speakers.size, 0)
})

test('a restart takes the microphone from whoever held it and forgets their extra time', async () => {
  const { room, voice, open, ana } = await setup()
  const planned = room.info.farewellAt
  room.handle(ana.id, { type: 'takeMic' })
  await settled()
  room.dispose()
  const restarted = open()
  const tab = new Tab()
  restarted.join(ana.id, tab)
  assert.equal(tab.mic?.status, 'settling')
  await settled()
  assert.equal(tab.mic?.status, 'free')
  assert.equal(voice.speakers.size, 0)
  assert.equal(restarted.info.farewellAt, planned)
})

test('only the voice service itself can say that a room is empty', async () => {
  let body = ''
  let type = ''
  const server = createServer((_, response) => response.writeHead(404, { 'content-type': type }).end(body))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const voice = new LiveKitVoice(`ws://127.0.0.1:${(server.address() as AddressInfo).port}`, 'key', 'secret'.repeat(8))
  try {
    ;[body, type] = ['<h1>Not found</h1>', 'text/html']
    await assert.rejects(voice.reconcile('room', null, () => false))
    ;[body, type] = [JSON.stringify({ code: 'not_found', msg: 'no such room' }), 'application/json']
    assert.equal(await voice.reconcile('room', null, () => false), false)
  } finally {
    server.close()
  }
})

test('a host takes the microphone back, or takes the speaker out of the circle', async () => {
  const { store, circle, voice, clock, room: other } = await setup()
  other.dispose()
  const people = {
    role: (id: string) => (id === 'host' ? ('host' as const) : ('member' as const)),
    level: () => 0 as const,
    isBlocked: () => false,
    finished() {},
    removed() {},
    reported() {}, remind() {},
  }
  clock.now = start - MIN
  const room = new Room(circle, store, () => {}, () => clock.now, voice, people)
  rooms.push(room)
  const enter = (accountId: string) => {
    const booking = store.findBooking(room.book(accountId, accountId) ?? '')
    assert.ok(booking)
    const tab = new Tab()
    room.join(booking.personId, tab)
    room.handle(booking.personId, { type: 'light' })
    return { id: booking.personId, voiceId: booking.voiceId, tab }
  }
  const [host, bad, ana] = [enter('host'), enter('bad'), enter('ana')]
  clock.now = start + 3 * MIN
  await settled()

  room.handle(bad.id, { type: 'takeMic' })
  await settled()
  room.handle(ana.id, { type: 'quiet', personId: bad.id })
  assert.equal(host.tab.mic?.holderId, bad.id, 'only hosts can')
  room.handle(host.id, { type: 'quiet', personId: ana.id })
  assert.equal(host.tab.mic?.holderId, bad.id, 'a late press must not silence someone else')
  room.handle(host.id, { type: 'quiet', personId: bad.id })
  await settled()
  assert.deepEqual([ana.tab.mic?.status, voice.speakers.size], ['free', 0])

  room.handle(bad.id, { type: 'takeMic' })
  await settled()
  assert.deepEqual([...voice.speakers], [bad.voiceId])
  let listeners: string[] = []
  const reconcile = voice.reconcile.bind(voice)
  voice.reconcile = (name, holder, isPresent) => {
    listeners = [host, bad, ana].filter((p) => isPresent(p.voiceId)).map((p) => p.id)
    return reconcile(name, holder, isPresent)
  }
  room.handle(host.id, { type: 'remove', personId: bad.id })
  await settled()
  assert.equal(voice.speakers.size, 0)
  assert.deepEqual(listeners, [host.id, ana.id], 'they no longer hear the circle either, without waiting for a tick')
  assert.equal(await room.voicePass(bad.id), null)
  room.handle(ana.id, { type: 'takeMic' })
  await settled()
  assert.deepEqual([...voice.speakers], [ana.voiceId])

  // Removing someone who only listens is just as quick.
  listeners = []
  room.expel('host')
  await settled()
  assert.deepEqual(listeners, [ana.id])
  assert.deepEqual([...voice.speakers], [ana.voiceId], 'and the speaker is not interrupted')
})

test('whoever is removed loses every pass they were given, even one they never used', async () => {
  const { room, voice, enter } = await setup()
  const ana = enter('Ana')
  room.expel(ana.id)
  assert.deepEqual(voice.expelled, [], 'without an account there is nobody to remove')
  assert.ok(room.book('Bo', 'bo'))
  room.expel('bo')
  await settled()
  assert.equal(voice.expelled.length, 1)
})
