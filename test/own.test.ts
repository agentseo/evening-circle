import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import { after, test } from 'node:test'
import { createApp } from '../src/server/app.ts'
import { Store } from '../src/server/store.ts'
import { ACCOUNT_HEADER, type MeResponse } from '../src/shared/account.ts'
import type { Listed } from '../src/shared/protocol.ts'
import { letters, post, signIn, testAccounts } from './sign-in.ts'

const MIN = 60_000
const STEP = 5 * MIN
const AGREED = { adult: true, agreed: true }
const cleanups: (() => unknown)[] = []
after(() => Promise.all(cleanups.map((c) => c())))

async function serve({ eveningIn = null, store = new Store(':memory:') }: { eveningIn?: number | null; store?: Store } = {}) {
  // On a five-minute mark, so that times are easy to name.
  const clock = { now: Math.ceil(Date.now() / STEP) * STEP }
  const at = (minutes: number) => clock.now + minutes * MIN
  const accounts = await testAccounts({ now: () => clock.now })
  const app = await createApp({ store, eveningAt: eveningIn === null ? null : at(eveningIn), accounts, now: () => clock.now })
  await app.listen({ host: '127.0.0.1', port: 0 })
  cleanups.push(() => app.close())
  const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
  const person = async (email: string) => {
    const cookie = await signIn(base, `${email}@example.org`)
    const ask = async (path: string, init: RequestInit = {}) => {
      const answer = await fetch(base + path, { ...init, headers: { cookie, ...init.headers } })
      return { status: answer.status, ...((await answer.json().catch(() => ({}))) as Record<string, unknown>) }
    }
    const say = async (path: string, body: unknown) => {
      const answer = await post(base + path, body, { cookie })
      return { status: answer.status, ...((await answer.json()) as { key: string; circleId: string; error: string }) }
    }
    return {
      list: async () => ((await ask('/api/circles')) as unknown as { circles: Listed[] }).circles,
      look: (id: string) => ask(`/api/circles/${id}`) as Promise<{ status: number; circle: Listed; by: string | null }>,
      make: (startsAt: number, open: boolean) => say('/api/circles', { startsAt, open, name: email, ...AGREED }),
      book: (id: string) => say(`/api/circles/${id}/bookings`, { name: email, ...AGREED }),
      enter: (id: string) => say(`/api/circles/${id}/enter`, {}),
      cancel: (key: string) => ask('/api/bookings', { method: 'DELETE', headers: { authorization: `Bearer ${key}` } }),
      forget: async () => {
        const { account } = (await ask('/api/me')) as unknown as MeResponse
        return ask('/api/me', { method: 'DELETE', headers: { [ACCOUNT_HEADER]: account!.id } })
      },
    }
  }
  const guest = async () => ((await (await fetch(`${base}/api/circles`)).json()) as { circles: Listed[] }).circles
  return { app, base, clock, at, store, person, guest }
}

test('an open circle is seen by everyone, a private one only by those who have its link', async () => {
  const s = await serve()
  const [ana, niran, mika] = [await s.person('ana'), await s.person('niran'), await s.person('mika')]
  const open = await ana.make(s.at(60), true)
  const secret = await ana.make(s.at(120), false)
  assert.deepEqual([open.status, secret.status], [201, 201])

  assert.deepEqual((await ana.list()).map((c) => [c.id, c.mine]), [[open.circleId, 'going'], [secret.circleId, 'going']])
  for (const seen of [await niran.list(), await s.guest()]) {
    assert.deepEqual(seen.map((c) => [c.id, c.open, c.mine, c.booked]), [[open.circleId, true, null, 1]])
  }
  const next = await (await fetch(`${s.base}/api/circles/next`)).json()
  assert.equal(next.circle.id, open.circleId)

  // The link opens it, and says who invites.
  const page = await niran.look(secret.circleId)
  assert.deepEqual([page.circle.open, page.circle.mine, page.by], [false, null, 'ana'])
  assert.equal((await niran.look(open.circleId)).by, null)
  assert.equal((await niran.book(secret.circleId)).status, 201)
  assert.ok((await niran.list()).some((c) => c.id === secret.circleId))
  assert.ok(!(await mika.list()).some((c) => c.id === secret.circleId))
  assert.equal((await mika.look('nothing')).status, 404)
})

test('nobody is told whose account made a circle', async () => {
  const s = await serve()
  const ana = await s.person('ana')
  const { circleId } = await ana.make(s.at(60), false)
  const page = await ana.look(circleId)
  assert.deepEqual(Object.keys(page.circle).sort(), ['booked', 'farewellAt', 'id', 'kind', 'mine', 'open', 'solo', 'startsAt'])
})

test('one time has one open circle, and private ones do not count', async () => {
  const s = await serve()
  const [ana, niran] = [await s.person('ana'), await s.person('niran')]
  const secret = await niran.make(s.at(60), false)
  assert.equal(secret.status, 201)
  const first = await ana.make(s.at(60), true)
  assert.equal(first.status, 201)
  for (const minutes of [35, 60, 85]) {
    const second = await niran.make(s.at(minutes), true)
    assert.deepEqual([second.status, second.error, second.circleId], [409, 'taken', first.circleId])
  }
  assert.equal((await niran.make(s.at(90), true)).status, 201)
  assert.equal((await niran.make(s.at(30), true)).status, 201)
})

test('the official evening counts as an open circle', async () => {
  const s = await serve({ eveningIn: 60 })
  const ana = await s.person('ana')
  const [official] = await ana.list()
  const refused = await ana.make(s.at(60), true)
  assert.deepEqual([refused.status, refused.circleId], [409, official?.id])
  assert.equal((await ana.make(s.at(60), false)).status, 201)
})

test('a circle begins on a five-minute mark, soon enough and not too soon', async () => {
  const s = await serve()
  const ana = await s.person('ana')
  for (const startsAt of [s.at(0), s.at(-60), s.at(7), s.clock.now + 1.5 * STEP, s.at(8 * 24 * 60)]) {
    const refused = await ana.make(startsAt, false)
    assert.deepEqual([refused.status, refused.error], [400, 'time'])
  }
  for (const minutes of [5, 10, 7 * 24 * 60]) assert.equal((await ana.make(s.at(minutes), false)).status, 201)
  assert.deepEqual([(await ana.make(s.at(15), false)).error], ['enough'])
})

test('a circle nobody is coming to is called off, and its time is free', async () => {
  const store = new Store(':memory:')
  const s = await serve({ store })
  const [ana, niran] = [await s.person('ana'), await s.person('niran')]
  const made = await ana.make(s.at(60), true)
  const guest = await niran.book(made.circleId)
  assert.equal((await ana.cancel(made.key)).status, 204)
  assert.equal((await ana.look(made.circleId)).status, 200, 'somebody is still coming')
  assert.equal((await niran.cancel(guest.key)).status, 204)
  assert.equal((await ana.look(made.circleId)).status, 404)
  assert.equal(store.circle(made.circleId), null)

  assert.equal(store.totals(made.circleId), null)

  const again = await niran.make(s.at(60), true)
  assert.equal(again.status, 201)
  await niran.forget()
  assert.equal((await ana.make(s.at(60), true)).status, 201)
})

test('a place can be entered again without the form, and only by its owner', async () => {
  const s = await serve()
  const [ana, niran] = [await s.person('ana'), await s.person('niran')]
  const made = await ana.make(s.at(60), false)
  const again = await ana.enter(made.circleId)
  assert.equal(again.status, 201)
  assert.equal(s.store.findBooking(made.key), null, 'the old key no longer works')
  assert.equal(s.store.bookings(made.circleId).length, 1)
  assert.equal((await niran.enter(made.circleId)).status, 404)
})

test('the official evening takes over an open circle made for its time, never a private one', async () => {
  const store = new Store(':memory:')
  const s = await serve({ store })
  const [ana, niran] = [await s.person('ana'), await s.person('niran')]
  const secret = await niran.make(s.at(60), false)
  const open = await ana.make(s.at(60), true)
  const { Circles } = await import('../src/server/circles.ts')
  const later = new Circles(store, s.at(60), () => s.clock.now)
  cleanups.push(() => later.dispose())
  assert.equal(later.next()?.id, open.circleId)
  assert.equal(later.list(null).length, 1)
  // It is held even if everyone cancels.
  const room = later.get(open.circleId)
  room?.cancel(store.bookings(open.circleId)[0]!.personId)
  assert.equal(later.next()?.id, open.circleId)
  assert.ok(later.get(secret.circleId))
})

test('everyone with a place is reminded an hour and five minutes before, once each', async () => {
  const clock = { now: Math.ceil(Date.now() / STEP) * STEP }
  const start = clock.now + 120 * MIN
  const store = new Store(':memory:')
  const sent: { who: string[]; circleId: string; minutes: number }[] = []
  const people = {
    role: () => 'member' as const,
    level: () => 0 as const,
    isBlocked: () => false,
    finished: () => undefined,
    removed: () => undefined,
    reported: () => undefined,
    remind: (who: string[], about: { circleId: string; minutes: number }) => void sent.push({ who, ...about }),
  }
  const { Circles } = await import('../src/server/circles.ts')
  const open = () => {
    const circles = new Circles(store, start, () => clock.now, null, people)
    cleanups.push(() => circles.dispose())
    return circles
  }
  let circles = open()
  const id = circles.next()?.id ?? ''
  circles.get(id)?.book('Ana', 'ana')
  const pass = (from: number, to: number) => {
    for (let left = from; left >= to; left--) {
      clock.now = start - left * MIN
      circles.remind()
    }
  }
  pass(120, 61)
  assert.equal(sent.length, 0)
  pass(60, 40)
  circles = open()
  circles.get(id)?.book('Niran', 'niran')
  // Somebody makes a circle later than an hour before: "in an hour" is not said.
  const late = circles.make('mika', 'Mika', start + 5 * MIN, false)
  pass(39, -1)
  const mine = sent.filter((s) => s.circleId === id)
  assert.deepEqual(mine.map((s) => [s.who, s.minutes]), [[['ana'], 60], [['ana', 'niran'], 5]])
  assert.ok('circleId' in late)
  assert.deepEqual(sent.filter((s) => s.circleId === late.circleId).map((s) => s.minutes), [5])
})

test('a reminder is a letter with a link into the circle, only for those who asked for it', async () => {
  const accounts = await testAccounts({ publicUrl: 'https://circle.example' })
  const app = await createApp({ store: new Store(':memory:'), eveningAt: null, accounts })
  await app.listen({ host: '127.0.0.1', port: 0 })
  cleanups.push(() => app.close())
  const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
  const cookie = await signIn(base, 'sun@example.org')
  const { account } = (await (await fetch(`${base}/api/me`, { headers: { cookie } })).json()) as MeResponse
  const before = letters.length
  const remind = async (minutes: number) => {
    accounts.remind([account!.id, 'nobody'], { circleId: 'abc', minutes, others: 2 })
    await new Promise((r) => setTimeout(r, 10))
    return letters.length - before
  }
  const choose = (body: object, headers: Record<string, string> = { cookie }) =>
    fetch(`${base}/api/me/reminders`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })
  assert.deepEqual(account!.reminders, { email: false, hour: true, soon: true })
  assert.equal(await remind(60), 0, 'nobody is written to unasked')

  assert.equal((await choose({ email: true }, {})).status, 401)
  assert.equal((await choose({ email: 'yes please' })).status, 400)
  assert.deepEqual(await (await choose({ email: true })).json(), { email: true, hour: true, soon: true })
  assert.equal(await remind(60), 1)
  const letter = letters.at(-1)
  await choose({ soon: false })
  assert.equal(await remind(5), 1, 'five minutes before was turned off')
  await choose({ email: false, soon: true })
  assert.equal(await remind(5), 1, 'letters were turned off')
  assert.match(letter?.text ?? '', /To turn it off, open “You”/)
  assert.deepEqual([letter?.to, letter?.subject], ['sun@example.org', 'Your circle starts in an hour'])
  assert.match(letter?.text ?? '', /https:\/\/circle\.example\/#c=abc/)
  assert.match(letter?.text ?? '', /2 more people have a place beside you\./)
})

test('a daily evening: today and tomorrow are always there, once each, also after a restart', async () => {
  const { Circles } = await import('../src/server/circles.ts')
  const DAY = 24 * 60 * MIN
  const clock = { now: Math.ceil(Date.now() / STEP) * STEP }
  const store = new Store(':memory:')
  // Named by a day long gone, as the server does.
  const today = clock.now + 60 * MIN
  const start = () => {
    const circles = new Circles(store, today - 100 * DAY, () => clock.now, null, null, true)
    cleanups.push(() => circles.dispose())
    return circles
  }
  const times = () => circles.list(null).map((c) => c.startsAt)
  let circles = start()
  const first = circles.next()
  assert.deepEqual(times(), [today, today + DAY])
  first?.book('Ana', 'ana')
  clock.now = today - 1
  circles.plan()
  assert.deepEqual(times(), [today, today + DAY])

  clock.now = today
  circles.plan()
  circles.plan()
  assert.deepEqual(times(), [today, today + DAY, today + 2 * DAY])
  assert.equal(circles.next()?.id, first?.id)
  circles = start()
  assert.deepEqual(times(), [today, today + DAY, today + 2 * DAY])
  assert.equal(circles.next()?.info.booked, 1)

  // Said good night: the next one to join is tomorrow's.
  clock.now = today + 40 * MIN
  circles = start()
  assert.deepEqual(times(), [today + DAY, today + 2 * DAY])
  assert.equal(circles.next()?.info.booked, 0)
})

test('nobody makes an open circle against a daily evening, not even days ahead', async () => {
  const { Circles } = await import('../src/server/circles.ts')
  const DAY = 24 * 60 * MIN
  const clock = { now: Math.ceil(Date.now() / STEP) * STEP }
  const store = new Store(':memory:')
  const today = clock.now + 60 * MIN
  // Made while the evening was not yet a daily one.
  const once = new Circles(store, today, () => clock.now)
  const early = once.make('ana', 'Ana', today + DAY, true)
  assert.ok('key' in early)
  once.dispose()

  const circles = new Circles(store, today, () => clock.now, null, null, true)
  cleanups.push(() => circles.dispose())
  const near = circles.make('mika', 'Mika', today + 3 * DAY - 10 * MIN, true)
  assert.ok('error' in near && near.error === 'taken')
  assert.equal(circles.get(near.circleId)?.info.startsAt, today + 3 * DAY)
  assert.ok('key' in circles.make('mika', 'Mika', today + 3 * DAY - 30 * MIN, true))
  assert.ok('key' in circles.make('mika', 'Mika', today + 3 * DAY, false))

  // Hers has become the official one: it stays when she leaves.
  const room = circles.get(early.circleId)
  assert.equal(room?.madeBy('ana'), false)
  room?.forgetAccount('ana')
  assert.equal(circles.get(early.circleId)?.info.booked, 0)
  assert.equal(circles.list(null).filter((c) => c.startsAt === today + DAY).length, 1)
})
