import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import Fastify from 'fastify'
import { Diaries, diaryRoutes } from '../src/server/diaries.ts'
import { type Entry, MAX_ROWS, type Row } from '../src/shared/diary.ts'
import type { CircleInfo } from '../src/shared/protocol.ts'

/** The browser of the device in hand. Swapping the disk swaps the device. */
let disk = new Map<string, string>()
const page = new EventTarget()
const tab = new EventTarget()
const set = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { value, configurable: true })
set('localStorage', {
  getItem: (key: string) => disk.get(key) ?? null,
  setItem: (key: string, value: string) => void disk.set(key, value),
  removeItem: (key: string) => void disk.delete(key),
})
set('window', tab)
set('document', Object.assign(page, { visibilityState: 'visible' }))

const START = Date.UTC(2026, 11, 26, 16, 0)
let serverNow = START
/** How wrong the clock of the device in hand is. */
let drift = 0
Date.now = () => serverNow + drift

const db = new DatabaseSync(':memory:')
const diaries = new Diaries(db, () => serverNow)
const app = Fastify({ bodyLimit: 4096 })
diaryRoutes(app, diaries, async (request) => {
  const id = request.headers.cookie
  return id ? { diary: id } : null
})

/** The session cookie of the browser. */
let cookie = ''
let online = true
/** Runs while a request is on its way. */
let during: (() => void) | null = null
let requests = 0
set('fetch', async (url: string, init: RequestInit) => {
  requests++
  if (!online) throw new TypeError('Failed to fetch')
  const response = await app.inject({
    method: 'POST',
    url,
    headers: { 'content-type': 'application/json', ...(cookie && { cookie }) },
    payload: String(init.body),
  })
  during?.()
  during = null
  return new Response(response.body, { status: response.statusCode })
})

const { claimGuest, clearDiary, diaryRows, guestCount, keepCircle, removeEntry, updateEntry } = await import(
  '../src/client/diary.ts'
)
const { dropDiary, leaveDiary, openAccount, syncDiary } = await import('../src/client/diary-sync.ts')

const circle = (id: string): CircleInfo => ({
  id,
  kind: 'evening',
  startsAt: START,
  farewellAt: START + 17 * 60_000,
  booked: 2,
  solo: false,
  open: true,
})
const entry = (id: string, change: Partial<Entry> = {}): Entry => ({
  id, practice: false, startedAt: START, before: null, after: null, counted: null,
  shared: [], taking: '', endedAt: null, morning: '', ...change,
})
const stored = (account: string) => diaries.sync(account, [])
const entries = (rows: Row[]) => rows.flatMap((row) => (row.entry ? [row.entry] : []))
const takings = (rows: Row[]) => entries(rows).map((e) => e.taking)

const signedOut = async () => true

/** Lets what was started by an event or a sign-in finish. */
const settle = async () => {
  for (let i = 0; i < 3; i++) await new Promise((resolve) => setTimeout(resolve, 20))
}

async function signIn(account: string) {
  cookie = account
  openAccount(account)
  await settle()
}

/** Puts one device down and takes another up. */
async function take(device: Map<string, string>, account: string, clock = 0) {
  openAccount(undefined)
  // Time passes between two sittings, on the server too.
  serverNow += 1_000
  disk = device
  drift = clock
  await signIn(account)
}

let nobody = 0
beforeEach(() => {
  openAccount(undefined)
  disk = new Map()
  cookie = ''
  online = true
  during = null
  drift = 0
  serverNow += 60_000
})
/** An account no other test has touched. */
const someone = () => `account-${++nobody}`

test('two devices converge', async () => {
  const [me, phone, laptop] = [someone(), new Map(), new Map()]
  await take(phone, me)
  keepCircle(circle('a'), 'me', [])
  await syncDiary()
  await take(laptop, me)
  keepCircle(circle('b'), 'me', [])
  updateEntry('a.me', { taking: 'From the laptop' })
  await syncDiary()
  await take(phone, me)
  await syncDiary()
  assert.deepEqual(diaryRows(me), stored(me))
  assert.deepEqual(entries(diaryRows(me)).map((e) => [e.id, e.taking]), [['a.me', 'From the laptop'], ['b.me', '']])
})

test('joining the same circle on a second device does not empty the entry', async () => {
  const [me, phone, laptop] = [someone(), new Map(), new Map()]
  await take(phone, me)
  keepCircle(circle('a'), 'me', [])
  updateEntry('a.me', { taking: 'From the phone' })
  await syncDiary()
  online = false
  await take(laptop, me)
  keepCircle(circle('a'), 'me', [])
  online = true
  await syncDiary()
  assert.deepEqual(takings(diaryRows(me)), ['From the phone'])
  assert.deepEqual(takings(stored(me)), ['From the phone'])
})

for (const [name, clock] of [['slow', -3 * 3_600_000], ['fast', 3 * 3_600_000]] as const) {
  test(`a ${name} clock does not keep devices apart`, async () => {
    const [me, odd, right] = [someone(), new Map(), new Map()]
    await take(right, me)
    keepCircle(circle('a'), 'me', [])
    await syncDiary()
    await take(odd, me, clock)
    updateEntry('a.me', { taking: 'Odd clock' })
    await syncDiary()
    assert.deepEqual(takings(stored(me)), ['Odd clock'])
    assert.ok(stored(me)[0]!.updatedAt <= serverNow, 'nothing is from the future')
    await take(right, me)
    await syncDiary()
    updateEntry('a.me', { taking: 'Right clock, later' })
    await syncDiary()
    await take(odd, me, clock)
    await syncDiary()
    assert.deepEqual(takings(diaryRows(me)), ['Right clock, later'])
  })
}

test('a deleted entry does not come back', async () => {
  const [me, phone, laptop] = [someone(), new Map(), new Map()]
  await take(phone, me)
  keepCircle(circle('a'), 'me', [])
  keepCircle(circle('b'), 'me', [])
  await syncDiary()
  await take(laptop, me)
  removeEntry('a.me')
  await syncDiary()
  await take(phone, me)
  await syncDiary()
  keepCircle(circle('a'), 'me', [{ id: 'm', personId: 'me', text: 'Rain', at: START }])
  await syncDiary()
  assert.deepEqual(entries(stored(me)).map((e) => e.id), ['b.me'])
  clearDiary()
  await syncDiary()
  await take(laptop, me)
  await syncDiary()
  assert.deepEqual(entries(diaryRows(me)), [])
  assert.deepEqual(stored(me).map((row) => row.entry), [null, null])
})

test('accounts do not see each other’s rows, and forgetting one leaves the other', () => {
  const [ana, bo] = [someone(), someone()]
  diaries.sync(ana, [{ id: 'a', updatedAt: 1, entry: entry('a') }])
  assert.deepEqual(diaries.sync(bo, []), [])
  diaries.sync(bo, [{ id: 'a', updatedAt: 2, entry: null }])
  assert.equal(stored(ana)[0]!.entry?.id, 'a')
  diaries.forget(ana)
  assert.deepEqual([stored(ana).length, stored(bo).length], [0, 1])
})

test('equal times keep what the server has', () => {
  const me = someone()
  diaries.sync(me, [{ id: 'a', updatedAt: 5, entry: entry('a', { taking: 'First' }) }])
  diaries.sync(me, [{ id: 'a', updatedAt: 5, entry: entry('a', { taking: 'Second' }) }])
  assert.deepEqual(takings(stored(me)), ['First'])
})

test('an edit made during a request stays, and is sent next', async () => {
  const me = someone()
  await signIn(me)
  keepCircle(circle('a'), 'me', [])
  updateEntry('a.me', { taking: 'Sent' })
  during = () => updateEntry('a.me', { taking: 'Typed meanwhile' })
  await syncDiary()
  assert.deepEqual([takings(diaryRows(me)), takings(stored(me))], [['Typed meanwhile'], ['Sent']])
  // The server's clock moves on between two requests.
  serverNow += 1_000
  assert.equal(await leaveDiary(signedOut), 'done')
  assert.deepEqual(takings(stored(me)), ['Typed meanwhile'])
})

test('offline loses nothing, and coming back online sends it', async () => {
  const me = someone()
  await signIn(me)
  online = false
  keepCircle(circle('a'), 'me', [])
  assert.equal(await syncDiary(), 'failed')
  assert.equal(await leaveDiary(signedOut), 'unsent')
  assert.equal(entries(diaryRows(me)).length, 1, 'nothing is erased')
  online = true
  tab.dispatchEvent(new Event('online'))
  await settle()
  assert.equal(entries(stored(me)).length, 1)
})

test('forcing the way out erases what could not be sent', async () => {
  const me = someone()
  await signIn(me)
  online = false
  keepCircle(circle('a'), 'me', [])
  assert.equal(await leaveDiary(signedOut, true), 'done')
  assert.equal(disk.get(`circle.diary.${me}`), undefined)
})

test('an edit is sent two seconds later, and coming back to the screen syncs', async () => {
  const me = someone()
  await signIn(me)
  keepCircle(circle('a'), 'me', [])
  await new Promise((resolve) => setTimeout(resolve, 2_100))
  assert.equal(entries(stored(me)).length, 1)
  diaries.sync(me, [{ id: 'b', updatedAt: serverNow, entry: entry('b') }])
  page.dispatchEvent(new Event('visibilitychange'))
  await settle()
  assert.equal(entries(diaryRows(me)).length, 2)
})

test('an answer that arrives after sign-out is thrown away', async () => {
  const me = someone()
  diaries.sync(me, [{ id: 'a', updatedAt: 1, entry: entry('a', { taking: 'Private' }) }])
  cookie = me
  during = () => {
    openAccount(null)
    disk.delete(`circle.diary.${me}`)
  }
  openAccount(me)
  await settle()
  assert.ok(![...disk.values()].join().includes('Private'))
})

test('after leaving, the next person sees nothing, here or in another tab', async () => {
  const me = someone()
  await signIn(me)
  keepCircle(circle('a'), 'me', [])
  updateEntry('a.me', { taking: 'Private' })
  assert.equal(await leaveDiary(signedOut), 'done')
  const sent = requests
  page.dispatchEvent(new Event('visibilitychange'))
  await settle()
  assert.equal(requests, sent, 'it is not fetched back before the sign-out is over')
  openAccount(null)
  assert.ok(![...disk.values()].join().includes('Private'))
  assert.equal(guestCount(), 0)
  await signIn(someone())
  assert.ok(![...disk.values()].join().includes('Private'))

  await signIn(me)
  const event = Object.assign(new Event('storage'), { key: `circle.diary.${me}`, newValue: null })
  disk.delete(`circle.diary.${me}`)
  tab.dispatchEvent(event)
  await syncDiary()
  assert.equal(disk.get(`circle.diary.${me}`), undefined)
})

test('a tab does not send one person’s diary with another’s cookie', async () => {
  const [me, other] = [someone(), someone()]
  await signIn(me)
  keepCircle(circle('a'), 'me', [])
  disk.set('circle.diaryOf', JSON.stringify(other))
  cookie = other
  await syncDiary()
  assert.deepEqual(stored(other), [])
})

test('a deleted account’s diary is dropped here without being sent', async () => {
  const me = someone()
  await signIn(me)
  keepCircle(circle('a'), 'me', [])
  const sent = requests
  openAccount(null)
  dropDiary()
  assert.equal(disk.get(`circle.diary.${me}`), undefined)
  assert.equal(requests, sent)
})

test('a guest’s entries move only when asked, and overwrite nothing newer', async () => {
  const me = someone()
  openAccount(null)
  keepCircle(circle('a'), 'me', [])
  keepCircle(circle('b'), 'me', [])
  updateEntry('a.me', { taking: 'Guest' })
  updateEntry('b.me', { taking: 'Guest' })
  serverNow += 1_000
  diaries.sync(me, [{ id: 'b.me', updatedAt: serverNow, entry: entry('b.me', { taking: 'Newer' }) }])
  await signIn(me)
  assert.deepEqual(takings(stored(me)), ['Newer'])
  assert.equal(guestCount(), 2)
  claimGuest()
  await syncDiary()
  assert.equal(guestCount(), 0)
  assert.deepEqual(takings(stored(me)).sort(), ['Guest', 'Newer'])
})

test('a diary far over 4 KB goes through, and only here', async () => {
  const me = someone()
  await signIn(me)
  for (let i = 0; i < 20; i++) {
    keepCircle(circle(`c${i}`), 'me', [])
    updateEntry(`c${i}.me`, { morning: 'x'.repeat(1_000) })
  }
  assert.equal(await syncDiary(), 'done')
  assert.equal(entries(stored(me)).length, 20)
})

test('without an account the answer is 401, and a body without rows is 400', async () => {
  const post = (headers: Record<string, string>, payload: object) =>
    app.inject({ method: 'POST', url: '/api/diary/sync', headers, payload })
  const me = someone()
  const anonymous = await post({}, { diary: me, rows: [] })
  assert.deepEqual([anonymous.statusCode, anonymous.json()], [401, { error: 'sign-in' }])
  assert.equal((await post({ cookie: me }, { diary: me, rows: 'all' })).statusCode, 400)
  assert.equal((await post({ cookie: me }, { rows: [] })).statusCode, 400, 'whose rows are they?')
  const fine = await post({ cookie: me }, { diary: me, rows: [] })
  assert.deepEqual(fine.json(), { now: serverNow, rows: [] })
})

test('an invalid row is skipped, the rest are kept, and unknown fields are dropped', () => {
  const me = someone()
  const bad: unknown[] = [
    null,
    'row',
    { id: 'b', updatedAt: 1, entry: entry('other') },
    { id: 'c', updatedAt: '1', entry: null },
    { id: 'd', updatedAt: 1, entry: entry('d', { taking: 'x'.repeat(201) }) },
    { id: 'e', updatedAt: 1, entry: entry('e', { morning: 'x'.repeat(1_001) }) },
    { id: 'f', updatedAt: 1, entry: entry('f', { before: 6 as never }) },
    { id: 'g', updatedAt: 1, entry: entry('g', { shared: [{ id: 'm', text: 'x'.repeat(281) }] }) },
    { id: 'h', updatedAt: 1, entry: { id: 'h' } },
    { id: '', updatedAt: 1, entry: null },
  ]
  const good = { id: 'a', updatedAt: 1, extra: 1, entry: { ...entry('a'), extra: 'no' } }
  const rows = diaries.sync(me, [...bad, good] as Row[])
  assert.deepEqual(rows, [{ id: 'a', updatedAt: 1, entry: entry('a') }])
})

test('words the server would not take stay on the device', async () => {
  const me = someone()
  diaries.sync(me, [{ id: 'a.me', updatedAt: 1, entry: entry('a.me') }])
  await signIn(me)
  updateEntry('a.me', { taking: 'x'.repeat(201) })
  assert.equal(await leaveDiary(signedOut), 'unsent')
  assert.equal(takings(diaryRows(me))[0]!.length, 201)
})

test('an account holds a limited number of rows', () => {
  const me = someone()
  const many = Array.from({ length: MAX_ROWS + 5 }, (_, i) => ({ id: `r${i}`, updatedAt: 1, entry: entry(`r${i}`) }))
  assert.equal(diaries.sync(me, many).length, MAX_ROWS)
  assert.equal(diaries.sync(me, [{ id: 'r0', updatedAt: 2, entry: entry('r0') }])[0]!.updatedAt, 2)
})

test('rows never land in the diary of whoever signed in next', async () => {
  const [ana, bo] = [someone(), someone()]
  await signIn(ana)
  // Another tab has changed the cookie, and the browser kept no note of it.
  disk.delete('circle.diaryOf')
  cookie = bo
  keepCircle(circle('a'), 'me', [])
  updateEntry('a.me', { taking: 'Private' })
  assert.equal(await syncDiary(), 'refused')
  assert.deepEqual(stored(bo), [])
  assert.deepEqual(takings(diaryRows(ana)), ['Private'])
})

test('an edit made offline does not bring a deleted entry back', async () => {
  const [me, phone, laptop] = [someone(), new Map(), new Map()]
  await take(phone, me)
  keepCircle(circle('a'), 'me', [])
  await syncDiary()
  await take(laptop, me)
  await take(phone, me)
  removeEntry('a.me')
  await syncDiary()
  online = false
  await take(laptop, me)
  updateEntry('a.me', { taking: 'Later' })
  online = true
  await syncDiary()
  assert.deepEqual(entries(diaryRows(me)), [])
  assert.deepEqual(entries(stored(me)), [])
})

test('when signing out fails, the diary stays and is still sent', async () => {
  const me = someone()
  await signIn(me)
  keepCircle(circle('a'), 'me', [])
  assert.equal(await leaveDiary(async () => false), 'failed')
  updateEntry('a.me', { taking: 'Still here' })
  assert.equal(await syncDiary(), 'done')
  assert.deepEqual(takings(stored(me)), ['Still here'])
})

test('a tab that wakes up late does not stop the next person’s diary', async () => {
  const [ana, bo] = [someone(), someone()]
  await signIn(bo)
  // Another tab still took the browser for Ana's when it wrote this.
  disk.set('circle.diaryOf', JSON.stringify(ana))
  keepCircle(circle('a'), 'me', [])
  assert.equal(await syncDiary(), 'done')
  assert.equal(entries(stored(bo)).length, 1)
})
