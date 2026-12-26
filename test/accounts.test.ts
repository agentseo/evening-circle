import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, test } from 'node:test'
import { WebSocket } from 'ws'
import type { Accounts, AccountsOptions } from '../src/server/accounts.ts'
import { createApp } from '../src/server/app.ts'
import { type Connection, Room } from '../src/server/room.ts'
import { Store } from '../src/server/store.ts'
import { ACCOUNT_HEADER, type MeResponse, type OwnerView } from '../src/shared/account.ts'
import { CLOSE, type ServerMessage } from '../src/shared/protocol.ts'
import { OWNER, askForCode, codeFor, letters, post, signIn, testAccounts } from './sign-in.ts'

const MIN = 60_000
const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const AGREED = { adult: true, agreed: true }

async function serve(options: { accounts?: Partial<AccountsOptions>; eveningAt?: number | null; store?: Store; publicUrl?: string } = {}) {
  const clock = { now: Date.now() }
  const accounts = await testAccounts({ now: () => clock.now, ...options.accounts })
  const store = options.store ?? new Store(':memory:')
  const eveningAt = options.eveningAt === undefined ? clock.now + 2 * MIN : options.eveningAt
  const app = await createApp({ store, eveningAt, accounts, now: () => clock.now, publicUrl: options.publicUrl })
  await app.listen({ host: '127.0.0.1', port: 0 })
  cleanups.push(() => app.close())
  const host = `127.0.0.1:${(app.server.address() as AddressInfo).port}`
  const base = `http://${host}`
  const { circle } = (await (await fetch(`${base}/api/circles/next`)).json()) as { circle: { id: string } }

  const book = (cookie: string, name = 'Ana', id = circle.id) =>
    post(`${base}/api/circles/${id}/bookings`, { name, ...AGREED }, { cookie })
  const me = async (cookie: string) =>
    ((await (await fetch(`${base}/api/me`, { headers: { cookie } })).json()) as MeResponse).account
  const owner = async (cookie: string) =>
    (await (await fetch(`${base}/api/owner`, { headers: { cookie } })).json()) as OwnerView

  /** Signs in, books, comes in and lights a lamp. */
  async function come(email: string, name: string) {
    const cookie = await signIn(base, email)
    const { key } = (await (await book(cookie, name)).json()) as { key: string }
    const person = { ...(await connect(key, circle.id, cookie)), cookie, key }
    person.send({ type: 'light' })
    await person.until((m) => m.type === 'state' && m.people.some((p) => p.id === person.id && p.lit))
    return person
  }
  async function connect(key: string, id: string, cookie = '') {
    const messages: ServerMessage[] = []
    const ws = new WebSocket(`ws://${host}/ws/${id}`, { headers: { cookie } })
    const closed = new Promise<number>((resolve) => ws.once('close', resolve))
    ws.on('message', (data) => messages.push(JSON.parse(String(data))))
    ws.on('open', () => ws.send(JSON.stringify({ type: 'join', key, tab: 'tab-1', returning: false })))
    const until = async (wanted: (m: ServerMessage) => boolean) => {
      for (let i = 0; i < 200; i++) {
        const found = messages.findLast(wanted)
        if (found) return found
        await new Promise((r) => setTimeout(r, 5))
      }
      assert.fail(`nothing like that came: ${JSON.stringify(messages.at(-1))}`)
    }
    const state = await Promise.race([until((m) => m.type === 'state'), closed])
    const personId = typeof state === 'object' && state.type === 'state' ? state.me.id : ''
    return { id: personId, messages, until, closed, send: (m: object) => ws.send(JSON.stringify(m)) }
  }
  /** As the page of this very account does it. */
  const forget = async (cookie: string) =>
    (await fetch(`${base}/api/me`, { method: 'DELETE', headers: { cookie, [ACCOUNT_HEADER]: (await me(cookie))!.id } })).status
  return { base, forget, clock, accounts, store, circleId: circle.id, book, me, owner, come, connect }
}

test('a circle with strangers needs an account, a practice for one does not', async () => {
  const { base, book, connect } = await serve()
  assert.equal((await book('')).status, 401)
  const answer = await post(`${base}/api/practice`, { name: 'Guest', ...AGREED })
  assert.equal(answer.status, 201)
  const { circleId, key } = (await answer.json()) as { circleId: string; key: string }
  const guest = await connect(key, circleId)
  const state = await guest.until((m) => m.type === 'state')
  assert.ok(state.type === 'state' && state.circle.solo && state.circle.kind === 'practice' && state.mic === null)

  const stranger = await signIn(base, 'stranger@example.org')
  assert.equal((await book(stranger, 'Stranger', circleId)).status, 410, 'nobody else gets into it')
  const next = (await (await fetch(`${base}/api/circles/next`)).json()) as { circle: { id: string; solo: boolean } }
  assert.ok(next.circle.id !== circleId && !next.circle.solo)
})

test('a shared practice needs an account too', async () => {
  const { base, book } = await serve({ eveningAt: null })
  assert.equal((await book('')).status, 401)
  assert.equal((await book(await signIn(base, 'ana@example.org'))).status, 201)
})

test('signing in takes a code from a letter', async () => {
  const { base, me } = await serve()
  assert.equal(await me(''), null)
  const cookie = await signIn(base, 'Ana@Example.org')
  const account = await me(cookie)
  assert.equal(account?.email, 'ana@example.org')
  assert.equal(account?.role, 'member')
  assert.deepEqual(account?.tally, { circles: 0, spoke: 0, hears: 0, heard: 0 })
  assert.equal((await post(`${base}/api/auth/sign-out`, {}, { cookie })).status, 200)
  assert.equal(await me(cookie), null, 'the old cookie is worth nothing')
})

test('a pasted address may carry spaces and capitals', async () => {
  const { base } = await serve()
  assert.equal((await askForCode(base, '  Spaces@Example.org ')).status, 200)
  const otp = ` ${codeFor('spaces@example.org')} `
  assert.equal((await post(`${base}/api/auth/sign-in/email-otp`, { email: ' SPACES@example.org', otp })).status, 200)
})

test('three wrong guesses spoil the code', async () => {
  const { base } = await serve()
  const email = 'guess@example.org'
  await askForCode(base, email)
  const right = codeFor(email)
  const wrong = right === '000000' ? '000001' : '000000'
  const attempt = async (otp: string) => (await post(`${base}/api/auth/sign-in/email-otp`, { email, otp })).status
  for (let i = 0; i < 3; i++) assert.notEqual(await attempt(wrong), 200)
  assert.notEqual(await attempt(right), 200)
})

test('nobody is flooded with codes', async () => {
  const { base, clock } = await serve()
  for (let i = 0; i < 5; i++) assert.equal((await askForCode(base, 'flood@example.org')).status, 200)
  assert.equal((await askForCode(base, 'FLOOD@example.org')).status, 429)
  clock.now += 11 * MIN
  assert.equal((await askForCode(base, 'flood@example.org')).status, 200)
})

test('a letter that could not be sent is said so, and the log keeps no address or code', async (t) => {
  const logged: unknown[] = []
  for (const way of ['error', 'warn', 'log'] as const) t.mock.method(console, way, (...all: unknown[]) => logged.push(...all))
  const mail = async (letter: { to: string; text: string }) => {
    throw Object.assign(new Error(`550 ${letter.to} ${letter.text}`), { code: 'EENVELOPE' })
  }
  const { base } = await serve({ accounts: { mail } })
  const answer = await askForCode(base, 'lost@example.org')
  assert.equal(answer.status, 503)
  assert.deepEqual(await answer.json(), { error: 'mail' })
  assert.ok(logged.some((line) => String(line).includes('EENVELOPE')))
  assert.ok(!/lost@|\d{6}/.test(logged.map(String).join('\n')))
})

test('without a mail service only a practice for one is open', async () => {
  const { base } = await serve({ accounts: { mail: null, ownerEmail: null } })
  assert.deepEqual(await (await fetch(`${base}/api/me`)).json(), { account: null, canSignIn: false, google: false, film: null })
  assert.equal((await askForCode(base, 'ana@example.org')).status, 503)
  assert.equal((await post(`${base}/api/practice`, { name: 'Guest', ...AGREED })).status, 201)
})

test('the rest of the library is out of reach, and so are other sites', async () => {
  const { base, book } = await serve()
  const cookie = await signIn(base, 'ana@example.org')
  for (const route of ['get-session', 'update-user', 'sign-up/email', 'email-otp/request-password-reset', 'change-email'])
    assert.equal((await post(`${base}/api/auth/${route}`, {}, { cookie })).status, 404, route)
  const evil = { origin: 'https://evil.example', cookie }
  await askForCode(base, 'evil@example.org')
  const otp = codeFor('evil@example.org')
  assert.equal((await post(`${base}/api/auth/sign-in/email-otp`, { email: 'evil@example.org', otp }, evil)).status, 403)
  assert.equal((await post(`${base}/api/auth/sign-out`, {}, evil)).status, 403)
  assert.equal((await fetch(`${base}/api/me`, { method: 'DELETE', headers: evil })).status, 403)
  assert.equal((await book(cookie)).status, 201, 'nothing has happened to the account')
})

test('only the owner sees the owner page', async () => {
  const { base, owner } = await serve()
  const ana = await signIn(base, 'ana@example.org')
  for (const cookie of ['', ana]) {
    assert.equal((await fetch(`${base}/api/owner`, { headers: { cookie } })).status, 404)
    assert.equal((await post(`${base}/api/owner/accounts/any`, { blocked: true }, { cookie })).status, 404)
    assert.equal((await post(`${base}/api/owner/events/any`, { verdict: 'upheld' }, { cookie })).status, 404)
  }
  const view = await owner(await signIn(base, OWNER))
  assert.deepEqual(view.accounts.map((a) => [a.email, a.role]).sort(), [['ana@example.org', 'member'], [OWNER, 'owner']])
})

test('booking again brings the same place to another device', async () => {
  const { base, book, connect, circleId, come } = await serve()
  const phone = await come('ana@example.org', 'Ana')
  const again = await book(phone.cookie, 'Someone else')
  assert.equal(again.status, 201)
  const { key } = (await again.json()) as { key: string }
  const laptop = await connect(key, circleId, phone.cookie)
  assert.equal(laptop.id, phone.id)
  const state = await laptop.until((m) => m.type === 'state')
  assert.ok(state.type === 'state' && state.people.length === 1 && state.people[0]?.name === 'Ana' && state.people[0].lit)
  assert.equal(await phone.closed, CLOSE.replaced)
  assert.equal(await (await connect(phone.key, circleId, phone.cookie)).closed, CLOSE.unknownKey)
  assert.equal((await fetch(`${base}/api/circles/next`)).status, 200)
})

test('a removed person is out for the evening, whatever they try', async () => {
  const s = await serve()
  const owner = await s.come(OWNER, 'Olga')
  const ana = await s.come('ana@example.org', 'Ana')
  const bad = await s.come('bad@example.org', 'Bad')
  s.clock.now += 5 * MIN
  bad.send({ type: 'moment', id: 'moment-1', text: 'Something nasty' })
  await ana.until((m) => m.type === 'moment')

  ana.send({ type: 'remove', personId: bad.id })
  await ana.until((m) => m.type === 'error' && m.code === 'not-now')
  owner.send({ type: 'remove', personId: bad.id })
  assert.equal(await bad.closed, CLOSE.removed)
  await ana.until((m) => m.type === 'gone' && m.personId === bad.id)
  await ana.until((m) => m.type === 'people' && m.people.length === 2)
  const late = await s.connect(ana.key, s.circleId, ana.cookie)
  const state = await late.until((m) => m.type === 'state')
  assert.ok(state.type === 'state' && state.moments.length === 0, 'their words are gone with them')

  const old = { headers: { authorization: `Bearer ${bad.key}` } }
  assert.equal(await (await s.connect(bad.key, s.circleId, bad.cookie)).closed, CLOSE.removed)
  assert.equal((await fetch(`${s.base}/api/bookings`, { method: 'DELETE', ...old })).status, 403)
  assert.equal((await fetch(`${s.base}/api/circles/${s.circleId}/voice-token`, { method: 'POST', ...old })).status, 403)
  const refused = await s.book(bad.cookie)
  assert.deepEqual([refused.status, await refused.json()], [403, { error: 'removed' }])

  assert.equal(await s.forget(bad.cookie), 204)
  const again = await signIn(s.base, 'bad@example.org')
  assert.equal((await s.book(again)).status, 403, 'a new account with the same address is the same person')
  assert.deepEqual((await s.me(again))?.history.map((h) => h.kind), ['removed'])

  const room = new Room(s.store.circle(s.circleId)!, s.store, () => {}, () => s.clock.now, null, s.accounts)
  cleanups.push(() => room.dispose())
  assert.equal(room.info.booked, 2, 'a restart does not let them back in')
  assert.ok(room.isRemoved((await s.me(again))!.id))
})

test('hosts look after people, and only the owner looks after hosts', async () => {
  const s = await serve()
  const owner = await s.come(OWNER, 'Olga')
  const hana = await s.come('hana@example.org', 'Hana')
  const hugo = await s.come('hugo@example.org', 'Hugo')
  for (const { cookie } of [hana, hugo]) {
    const { id } = (await s.me(cookie))!
    assert.equal((await post(`${s.base}/api/owner/accounts/${id}`, { host: true })).status, 404, 'no cookie, no power')
    assert.equal((await post(`${s.base}/api/owner/accounts/${id}`, { host: true }, { cookie: owner.cookie })).status, 204)
  }
  await hana.until((m) => m.type === 'me' && m.me.role === 'host')
  await hugo.until((m) => m.type === 'people' && m.people.filter((p) => p.host).length === 3)
  for (const personId of [hugo.id, owner.id, hana.id, 'nobody']) {
    const before = hana.messages.length
    hana.send({ type: 'remove', personId })
    await hana.until((m) => m.type === 'error' && hana.messages.indexOf(m) >= before)
  }
  owner.send({ type: 'remove', personId: hugo.id })
  assert.equal(await hugo.closed, CLOSE.removed)
})

test('a blocked person leaves at once and stays out, even as a new account', async () => {
  const s = await serve()
  const owner = await signIn(s.base, OWNER)
  const act = async (id: string, body: object) =>
    (await post(`${s.base}/api/owner/accounts/${id}`, body, { cookie: owner })).status
  const bad = await s.come('bad@example.org', 'Bad')
  const { id } = (await s.me(bad.cookie))!
  await act(id, { host: true })
  assert.equal(await act(id, { blocked: true }), 204)
  assert.equal(await bad.closed, CLOSE.removed)
  const account = await s.me(bad.cookie)
  assert.ok(account?.blocked && account.role === 'member')
  assert.equal(await act(id, { host: true }), 404, 'a blocked person cannot host')

  await s.forget(bad.cookie)
  const view = (await s.owner(owner)).accounts.find((a) => a.id === id)
  assert.deepEqual([view?.email, view?.blocked], [null, true])
  assert.equal(await act(id, { host: true }), 404)
  const again = await signIn(s.base, 'bad@example.org')
  assert.deepEqual([(await s.book(again)).status, (await s.me(again))?.id], [403, id])

  assert.equal(await act(id, { blocked: false }), 204)
  assert.equal((await s.me(again))?.blocked, false)
  assert.equal(await act('nobody', { blocked: true }), 404)
  assert.equal(await act((await s.me(owner))!.id, { blocked: true }), 404, 'the owner cannot be locked out')
})

test('a report reaches the owner, once, and the person is not told', async () => {
  const s = await serve()
  const ana = await s.come('ana@example.org', 'Ana')
  const bad = await s.come('bad@example.org', 'Bad')
  const before = letters.length
  for (const note of ['He laughed at me', 'again']) ana.send({ type: 'report', personId: bad.id, note })
  await ana.until((m) => m.type === 'reported')
  ana.send({ type: 'report', personId: ana.id, note: '' })
  await ana.until((m) => m.type === 'error')
  const sent = letters.slice(before)
  assert.equal(sent.length, 1)
  assert.equal(sent[0]?.to, OWNER)
  assert.match(sent[0]?.text ?? '', /Bad \(bad@example\.org\).*ana@example\.org[^]*He laughed at me/)
  assert.deepEqual((await s.me(bad.cookie))?.history, [])
  assert.ok(!JSON.stringify(bad.messages).includes('report'))

  const owner = await signIn(s.base, OWNER)
  const event = (await s.owner(owner)).accounts.find((a) => a.email === 'bad@example.org')?.events[0]
  assert.deepEqual([event?.kind, event?.by, event?.name], ['reported', 'ana@example.org', 'Bad'])
  const judge = (verdict: string) => post(`${s.base}/api/owner/events/${event?.id}`, { verdict }, { cookie: owner })
  assert.equal((await judge('nonsense')).status, 400)
  assert.equal((await judge('upheld')).status, 204)
})

class Tab implements Connection {
  send() {}
  close() {}
}

/** Two minutes of silence, fifteen of the circle, three of the farewell. */
async function evening() {
  const start = Date.UTC(2026, 11, 26, 16)
  const clock = { now: start - 3 * MIN }
  const accounts = await testAccounts({ now: () => clock.now })
  cleanups.push(() => accounts.dispose())
  const store = new Store(':memory:')
  const hold = (kind: 'evening' | 'practice' = 'evening') => {
    clock.now = start - 3 * MIN
    const room = new Room(store.createCircle(kind, start, clock.now), store, () => {}, () => clock.now, null, accounts)
    cleanups.push(() => room.dispose())
    const enter = (accountId: string) => {
      const { personId } = store.findBooking(room.book('Someone', accountId)!)!
      const tab = new Tab()
      room.join(personId, tab)
      return { id: personId, tab, do: (message: Parameters<Room['handle']>[1]) => room.handle(personId, message) }
    }
    return { room, enter, at: (minute: number) => (clock.now = start + minute * MIN) }
  }
  return { accounts, hold, level: (id: string) => accounts.level(id) }
}

test('an evening counts from the silence to one’s own good night, and only once', async () => {
  const { accounts, hold, level } = await evening()
  const { room, enter, at } = hold()
  const [whole, slept, early, removed, late] = ['whole', 'slept', 'early', 'removed', 'late'].map(enter)
  for (const person of [whole, slept, early, removed]) person!.do({ type: 'light' })
  at(5)
  late!.do({ type: 'light' })
  early!.do({ type: 'goodnight' })
  whole!.do({ type: 'moment', id: 'moment-1', text: 'Rain' })
  slept!.do({ type: 'heard', momentId: `${whole!.id}.moment-1` })
  at(18)
  // Even those who left keep answering from the night screen.
  for (const person of [whole, slept, early, removed, late]) person!.do({ type: 'ping', t: 1 })
  whole!.do({ type: 'goodnight' })
  room.expel('removed')
  at(20)
  room.end()
  accounts.finished(room.id, [{ accountId: 'whole', spoke: true, hears: 5, heard: 5 }])
  assert.deepEqual(['whole', 'slept', 'early', 'removed', 'late'].map(level), [1, 1, 1, 0, 0])
  const tally = accounts.db.prepare('SELECT * FROM tallies ORDER BY account_id').all().map((row) => ({ ...row }))
  assert.deepEqual(tally, [
    { account_id: 'early', circles: 1, spoke: 0, hears: 0, heard: 0 },
    { account_id: 'slept', circles: 1, spoke: 0, hears: 1, heard: 0 },
    { account_id: 'whole', circles: 1, spoke: 0, hears: 0, heard: 1 },
  ])
})

test('practice counts for nothing', async () => {
  const { hold, level } = await evening()
  const { room, enter, at } = hold('practice')
  const ana = enter('ana')
  ana.do({ type: 'light' })
  at(2)
  ana.do({ type: 'ping', t: 1 })
  room.end()
  assert.equal(level('ana'), 0)
})

test('after more than ten whole circles, and nothing upheld, a person is ready to host', async () => {
  const s = await serve()
  const cookie = await signIn(s.base, 'ana@example.org')
  const { id } = (await s.me(cookie))!
  const view = () => s.accounts.overview().accounts.find((a) => a.id === id)!
  const attend = (circle: string) => s.accounts.finished(circle, [{ accountId: id, spoke: false, hears: 0, heard: 0 }])
  for (let i = 0; i < 10; i++) attend(`circle-${i}`)
  assert.equal(view().readyToHost, false)
  attend('circle-10')
  assert.equal(view().readyToHost, true)
  s.accounts.removed(id, { circleId: 'x', by: 'someone', name: 'Ana' })
  assert.equal(view().readyToHost, true, 'undecided is not a judgement')
  const eventId = view().events[0]!.id
  s.accounts.judge(eventId, 'upheld')
  assert.equal(view().readyToHost, false)
  s.accounts.judge(eventId, 'dismissed')
  assert.equal(view().readyToHost, true)
  assert.deepEqual((await s.me(cookie))?.history, [], 'what was dismissed is not held against anyone')
})

test('deleting an account forgets everything but what matters to others', async () => {
  const s = await serve()
  const ana = await s.come('ana@example.org', 'Ana')
  const { id } = (await s.me(ana.cookie))!
  s.accounts.finished('old', [{ accountId: id, spoke: true, hears: 1, heard: 1 }])
  await askForCode(s.base, 'ana@example.org')
  assert.equal(await s.forget(ana.cookie), 204)
  assert.equal(await s.me(ana.cookie), null)
  const rest = ['user', 'session', 'account', 'verification', 'people', 'standing', 'tallies', 'events'].map(
    (table) => s.accounts.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n,
  )
  assert.deepEqual(rest, [0, 0, 0, 0, 0, 0, 0, 0])
  assert.equal(s.store.bookings(s.circleId).length, 0, 'the place in the circle is free again')
})

test('a database from before there were accounts still works', () => {
  const dir = mkdtempSync(join(tmpdir(), 'circle-'))
  cleanups.push(() => rmSync(dir, { recursive: true }))
  const path = join(dir, 'circle.db')
  const old = new DatabaseSync(path)
  // As written by commit 48bc7c6.
  old.exec(`
    CREATE TABLE circles (id TEXT PRIMARY KEY, kind TEXT NOT NULL, starts_at INTEGER, farewell_at INTEGER,
      created_at INTEGER NOT NULL, closed INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE bookings (key_hash TEXT PRIMARY KEY, person_id TEXT NOT NULL UNIQUE, voice_id TEXT NOT NULL UNIQUE,
      circle_id TEXT NOT NULL REFERENCES circles(id), name TEXT NOT NULL, booked_at INTEGER NOT NULL,
      lit INTEGER NOT NULL DEFAULT 0, on_time INTEGER NOT NULL DEFAULT 0, out INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE totals (circle_id TEXT PRIMARY KEY REFERENCES circles(id), booked INTEGER NOT NULL, arrived INTEGER NOT NULL,
      on_time INTEGER NOT NULL, out INTEGER NOT NULL, answered INTEGER NOT NULL, calmer INTEGER NOT NULL);
    INSERT INTO circles (id, kind, created_at, closed) VALUES ('old', 'practice', 1, 1), ('open', 'practice', 1, 0);
    INSERT INTO bookings (key_hash, person_id, voice_id, circle_id, name, booked_at) VALUES ('h1', 'p1', 'v1', 'old', 'Ana', 1), ('h2', 'p2', 'v2', 'open', 'Bo', 2);`)
  old.close()
  for (let i = 0; i < 2; i++) {
    const store = new Store(path)
    assert.equal(store.circle('old')?.solo, false)
    assert.deepEqual(store.bookings('old').map((b) => [b.name, b.accountId, b.removed]), [['Ana', null, false]])
    // Without an account nobody could be removed or reported, so they have to book again.
    assert.deepEqual(store.bookings('open'), [])
    store.dispose()
  }
})

test('a place belongs to the account, and signing out closes it in every tab', async () => {
  const s = await serve()
  const ana = await s.come('ana@example.org', 'Ana')
  const bo = await signIn(s.base, 'bo@example.org')
  const pass = (cookie: string) =>
    post(`${s.base}/api/circles/${s.circleId}/voice-token`, {}, { cookie, authorization: `Bearer ${ana.key}` })
  for (const cookie of ['', bo]) {
    assert.equal(await (await s.connect(ana.key, s.circleId, cookie)).closed, CLOSE.unknownKey)
    assert.equal((await pass(cookie)).status, 401)
  }
  assert.equal((await pass(ana.cookie)).status, 409, 'her own pass is refused only because there is no voice here')

  const other = await signIn(s.base, 'ana@example.org')
  assert.equal((await post(`${s.base}/api/auth/sign-out`, {}, { cookie: other })).status, 200)
  ana.send({ type: 'ping', t: 7 })
  await ana.until((m) => m.type === 'pong' && m.t === 7)
  assert.equal((await post(`${s.base}/api/auth/sign-out`, {}, { cookie: ana.cookie })).status, 200)
  assert.equal(await ana.closed, CLOSE.unknownKey)
})

test('a page left open by one person does nothing to the account of the next', async () => {
  const s = await serve()
  const ana = await signIn(s.base, 'ana@example.org')
  const bo = await signIn(s.base, 'bo@example.org')
  const old = { cookie: bo, [ACCOUNT_HEADER]: (await s.me(ana))!.id }
  assert.equal((await fetch(`${s.base}/api/me`, { method: 'DELETE', headers: old })).status, 401)
  assert.equal((await fetch(`${s.base}/api/me`, { method: 'DELETE', headers: { cookie: bo } })).status, 401)
  assert.equal((await post(`${s.base}/api/auth/sign-out`, {}, old)).status, 401)
  assert.equal((await post(`${s.base}/api/circles/${s.circleId}/bookings`, { name: 'Ana', ...AGREED }, old)).status, 401)
  const now = (await (await fetch(`${s.base}/api/me`, { headers: old })).json()) as MeResponse
  assert.equal(now.account?.email, 'bo@example.org', 'the page can find out who is signed in now')
})

test('the owner reads the reports, so nobody is led to report the owner', async () => {
  const s = await serve()
  const owner = await s.come(OWNER, 'Olga')
  const ana = await s.come('ana@example.org', 'Ana')
  await ana.until((m) => m.type === 'people' && m.people.some((p) => p.id === owner.id && p.owner))
  const before = letters.length
  ana.send({ type: 'report', personId: owner.id, note: 'Secret' })
  await ana.until((m) => m.type === 'error' && m.code === 'not-now')
  assert.equal(letters.length, before)
  assert.ok(!JSON.stringify(await s.owner(owner.cookie)).includes('Secret'))
})

test('nobody slips out of a circle they have come into by cancelling', async () => {
  const s = await serve()
  const ana = await s.come('ana@example.org', 'Ana')
  const cancel = async (cookie: string) =>
    (await fetch(`${s.base}/api/bookings`, { method: 'DELETE', headers: { cookie, authorization: `Bearer ${ana.key}` } })).status
  assert.equal(await cancel(''), 401, 'the key alone is not enough')
  assert.equal(await cancel(ana.cookie), 409)
  assert.equal(s.store.bookings(s.circleId).length, 1)
})

test('deleting an account takes the words out of the circle, and the diary never comes back', async () => {
  const s = await serve()
  const ana = await s.come('ana@example.org', 'Ana')
  const bo = await s.come('bo@example.org', 'Bo')
  s.clock.now += 5 * MIN
  ana.send({ type: 'moment', id: 'moment-1', text: 'Rain' })
  await bo.until((m) => m.type === 'moment')
  const { diary } = (await s.me(ana.cookie))!
  const rows = [{ id: 'a', updatedAt: 1, entry: null }]
  const sync = (cookie: string, whose: string) => post(`${s.base}/api/diary/sync`, { diary: whose, rows }, { cookie })
  assert.equal((await sync(ana.cookie, diary)).status, 200)
  assert.equal(await s.forget(ana.cookie), 204)
  await bo.until((m) => m.type === 'gone' && m.personId === ana.id)

  const again = await signIn(s.base, 'ana@example.org')
  assert.notEqual((await s.me(again))!.diary, diary)
  assert.equal((await sync(again, diary)).status, 401, 'an old device still knows the old diary')
  assert.equal(s.accounts.db.prepare('SELECT COUNT(*) AS n FROM diary').get()?.n, 0)
})

test('asking too often for one address leaves the others at the venue their codes', async () => {
  const { base } = await serve()
  for (let i = 0; i < 70; i++) await askForCode(base, 'flood@example.org')
  assert.equal((await askForCode(base, 'neighbour@example.org')).status, 200)
})

test('a full disk loses a report, not the circle', async (t) => {
  t.mock.method(console, 'error', () => {})
  const s = await serve()
  const ana = await s.come('ana@example.org', 'Ana')
  const bad = await s.come('bad@example.org', 'Bad')
  s.accounts.db.exec('PRAGMA query_only = ON')
  ana.send({ type: 'report', personId: bad.id, note: 'First try' })
  await ana.until((m) => m.type === 'error' && m.code === 'failed')
  s.accounts.db.exec('PRAGMA query_only = OFF')
  ana.send({ type: 'report', personId: bad.id, note: 'Second try' })
  await ana.until((m) => m.type === 'reported')
  assert.match(letters.at(-1)?.text ?? '', /Second try/)
})

test('the plain-text twin of the site is another site', async () => {
  const { base } = await serve({ publicUrl: 'https://circle.example.org' })
  const ask = (origin: string) =>
    post(`${base}/api/auth/email-otp/send-verification-otp`, { email: 'ana@example.org', type: 'sign-in' }, { origin })
  assert.equal((await ask(base)).status, 403)
  assert.equal((await ask(base.replace('http:', 'https:'))).status, 200)
})

test('a lamp that could not be kept can be lit again', async (t) => {
  t.mock.method(console, 'error', () => {})
  const s = await serve()
  const cookie = await signIn(s.base, 'ana@example.org')
  const { key } = (await (await s.book(cookie)).json()) as { key: string }
  const ana = await s.connect(key, s.circleId, cookie)
  const markLit = t.mock.method(s.store, 'markLit', () => {
    throw new Error('disk full')
  })
  ana.send({ type: 'light' })
  await ana.until((m) => m.type === 'error' && m.code === 'failed')
  markLit.mock.restore()
  ana.send({ type: 'light' })
  await ana.until((m) => m.type === 'state' && m.people.some((p) => p.id === ana.id && p.lit))
})

test('a practice whose beginning could not be kept begins at the next try', async (t) => {
  t.mock.method(console, 'error', () => {})
  const s = await serve({ eveningAt: null })
  const cookie = await signIn(s.base, 'ana@example.org')
  const { key } = (await (await s.book(cookie)).json()) as { key: string }
  const ana = await s.connect(key, s.circleId, cookie)
  const setTiming = t.mock.method(s.store, 'setTiming', () => {
    throw new Error('disk full')
  })
  ana.send({ type: 'light' })
  await ana.until((m) => m.type === 'error' && m.code === 'failed')
  setTiming.mock.restore()
  ana.send({ type: 'light' })
  await ana.until((m) => m.type === 'circle' && m.circle.startsAt !== null)
  assert.notEqual(s.store.circle(s.circleId)?.startsAt, null)
})
