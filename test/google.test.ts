import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { after, before, test } from 'node:test'
import { createApp } from '../src/server/app.ts'
import { Store } from '../src/server/store.ts'
import type { MeResponse } from '../src/shared/account.ts'
import { post, signIn, testAccounts } from './sign-in.ts'

const cleanups: (() => unknown)[] = []
const realFetch = globalThis.fetch
/** Whom Google vouches for next. */
let person = { sub: '1', email: 'ana@example.org', email_verified: true }
const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')

before(() => {
  globalThis.fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input)
    if (!url.startsWith('https://')) return realFetch(input, init)
    assert.equal(url, 'https://oauth2.googleapis.com/token', 'nobody else is asked anything')
    const now = Math.floor(Date.now() / 1000)
    const claims = { iss: 'https://accounts.google.com', aud: 'our-app', iat: now, exp: now + 3600, name: 'Ana Real-Name', picture: 'https://example.org/ana.jpg', ...person }
    return Response.json({ access_token: 'secret-access', token_type: 'Bearer', expires_in: 3600, id_token: `${part({ alg: 'RS256' })}.${part(claims)}.c2ln` })
  }
})
after(async () => {
  globalThis.fetch = realFetch
  await Promise.all(cleanups.map((c) => c()))
})

async function serve(google: { clientId: string; clientSecret: string } | null = { clientId: 'our-app', clientSecret: 'hush' }) {
  const accounts = await testAccounts({ google })
  const app = await createApp({ store: new Store(':memory:'), eveningAt: Date.now() + 60_000, accounts })
  await app.listen({ host: '127.0.0.1', port: 0 })
  cleanups.push(() => app.close())
  const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
  const me = async (cookie: string) => ((await (await fetch(`${base}/api/me`, { headers: { cookie } })).json()) as MeResponse).account
  const cookies = (answer: Response) => answer.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')
  async function throughGoogle(change: (state: string) => string = (state) => state) {
    const start = await post(`${base}/api/auth/google`, {})
    assert.equal(start.status, 200)
    const url = new URL(((await start.json()) as { url: string }).url)
    const state = change(url.searchParams.get('state') ?? '')
    const back = await fetch(`${base}/api/auth/callback/google?code=abc&state=${state}`, { headers: { cookie: cookies(start) }, redirect: 'manual' })
    return { url, status: back.status, location: back.headers.get('location'), cookie: cookies(back) }
  }
  return { base, accounts, me, throughGoogle }
}

test('someone comes in through Google, and only the address is kept', async () => {
  const s = await serve()
  const visit = await s.throughGoogle()
  assert.equal(visit.url.host, 'accounts.google.com')
  assert.equal(visit.url.searchParams.get('scope'), 'openid email')
  assert.equal(visit.url.searchParams.get('redirect_uri'), `${s.base}/api/auth/callback/google`)
  assert.deepEqual([visit.status, visit.location], [302, '/'])
  assert.equal((await s.me(visit.cookie))?.email, 'ana@example.org')
  const kept = JSON.stringify(['user', 'account'].map((t) => s.accounts.db.prepare(`SELECT * FROM ${t}`).all()))
  assert.ok(!/Real-Name|ana\.jpg|secret-access|c2ln/.test(kept), kept)
})

test('a code and Google lead to the same account', async () => {
  const s = await serve()
  const byCode = await s.me(await signIn(s.base, 'ana@example.org'))
  const byGoogle = await s.me((await s.throughGoogle()).cookie)
  assert.ok(byCode)
  assert.deepEqual([byGoogle?.id, byGoogle?.diary], [byCode.id, byCode.diary])
  // And the second time too.
  assert.equal((await s.me((await s.throughGoogle()).cookie))?.id, byCode.id)
})

test('an address Google has not confirmed, or a foreign answer, lets nobody in', async () => {
  const s = await serve()
  await signIn(s.base, 'ana@example.org')
  for (const email of ['ana@example.org', 'new@example.org']) {
    person = { sub: '2', email, email_verified: false }
    const unproved = await s.throughGoogle()
    assert.deepEqual([unproved.location, await s.me(unproved.cookie)], ['/?error=google', null])
    assert.ok(!/session_token/.test(unproved.cookie))
    // The one who really has this address is not kept out by it.
    person = { sub: `real-${email}`, email, email_verified: true }
    assert.equal((await s.me((await s.throughGoogle()).cookie))?.email, email)
  }
  person = { sub: '1', email: 'ana@example.org', email_verified: true }
  const forged = await s.throughGoogle(() => 'made-up')
  assert.deepEqual([forged.location, await s.me(forged.cookie)], ['/?error=google', null])
})

const secret = 'only this app knows it'
const challenge = createHash('sha256').update(secret).digest('base64url')
/** The app sends somebody through the phone's browser. Returns that browser's last page and all its cookies. */
async function fromApp(base: string, { state = (s: string) => s, answer = 'code=abc' } = {}) {
  const start = await fetch(`${base}/api/auth/google/app?challenge=${challenge}`, { redirect: 'manual' })
  assert.equal(start.status, 302)
  const url = new URL(start.headers.get('location') ?? '')
  assert.equal(url.host, 'accounts.google.com')
  // A neighbouring subdomain has left a cookie with the same name.
  const browser = ['circle.app=x', ...start.headers.getSetCookie().map((c) => c.split(';')[0])].join('; ')
  const back = await fetch(`${base}/api/auth/callback/google?${answer}&state=${state(url.searchParams.get('state') ?? '')}`, { headers: { cookie: browser }, redirect: 'manual' })
  const page = await back.text()
  return { back, page, browser, code: /intent:\/\/signin\?code=([\w-]+)#Intent;scheme=ru\.agentseo\.circle;package=ru\.agentseo\.circle;end/.exec(page)?.[1] ?? '' }
}

test('the app comes in through the browser, and the browser itself stays signed out', async () => {
  const s = await serve()
  const byCode = await s.me(await signIn(s.base, 'ana@example.org'))
  const visit = await fromApp(s.base)
  assert.equal(visit.back.status, 200)
  assert.equal(visit.back.headers.get('cache-control'), 'no-store')
  assert.ok(visit.code)
  assert.ok(!/session/.test(visit.back.headers.getSetCookie().join()), 'no session for the browser')
  const answer = await post(`${s.base}/api/auth/google/app`, { code: visit.code, secret })
  assert.equal(answer.status, 204)
  const cookie = answer.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')
  assert.equal((await s.me(cookie))?.id, byCode?.id)
  assert.ok(answer.headers.getSetCookie().every((c) => /HttpOnly/i.test(c)))
  // The link works once.
  assert.equal((await post(`${s.base}/api/auth/google/app`, { code: visit.code, secret })).status, 401)
})

test('a link caught by someone else opens nothing, and its session ends', async () => {
  const s = await serve()
  const sessions = () => Number(s.accounts.db.prepare('SELECT count(*) AS n FROM session').get()?.n)
  const { code } = await fromApp(s.base)
  assert.equal(sessions(), 1)
  const caught = await post(`${s.base}/api/auth/google/app`, { code, secret: 'a guess' })
  assert.deepEqual([caught.status, caught.headers.getSetCookie()], [401, []])
  assert.equal((await post(`${s.base}/api/auth/google/app`, { code, secret })).status, 401, 'one wrong guess uses it up')
  for (let i = 0; i < 50 && sessions() > 0; i++) await new Promise((done) => setTimeout(done, 20))
  assert.equal(sessions(), 0)
})

test('a visit begun by the app and given up does not touch the next one in the browser', async () => {
  const s = await serve()
  const given = await fetch(`${s.base}/api/auth/google/app?challenge=${challenge}`, { redirect: 'manual' })
  const mark = given.headers.getSetCookie().map((c) => c.split(';')[0]).find((c) => c?.startsWith('circle.app='))
  assert.ok(mark)
  const start = await post(`${s.base}/api/auth/google`, {})
  const state = new URL(((await start.json()) as { url: string }).url).searchParams.get('state')
  const cookie = [mark, ...start.headers.getSetCookie().map((c) => c.split(';')[0])].join('; ')
  const back = await fetch(`${s.base}/api/auth/callback/google?code=abc&state=${state}`, { headers: { cookie }, redirect: 'manual' })
  assert.deepEqual([back.status, back.headers.get('location')], [302, '/'])
  assert.ok(/session_token/.test(back.headers.getSetCookie().join()))
})

test('a refusal leads back to the app too, and nothing strange gets into the page', async () => {
  const s = await serve()
  const refused = await fromApp(s.base, { answer: 'error=access_denied' })
  assert.match(refused.page, /intent:\/\/signin\?error=google#/)
  assert.equal(refused.code, '')
  person = { sub: '9', email: 'ana@example.org', email_verified: false }
  const unproved = await fromApp(s.base)
  person = { sub: '1', email: 'ana@example.org', email_verified: true }
  assert.match(unproved.page, /error=google/)
  for (const bad of ['', '?challenge=short', `?challenge=${encodeURIComponent('"><script>')}${'a'.repeat(33)}`]) {
    assert.equal((await fetch(`${s.base}/api/auth/google/app${bad}`, { redirect: 'manual' })).status, 400)
  }
})

test('without keys there is no such way in', async () => {
  const s = await serve(null)
  assert.equal((await post(`${s.base}/api/auth/google`, {})).status, 404)
  assert.equal((await post(`${s.base}/api/auth/google/app`, { code: 'a', secret })).status, 404)
})

test('the name used last time is remembered, and goes with the account', async () => {
  const s = await serve()
  const cookie = await signIn(s.base, 'mika@example.org')
  assert.equal((await s.me(cookie))?.name, null)
  const { circle } = (await (await fetch(`${s.base}/api/circles/next`)).json()) as { circle: { id: string } }
  await post(`${s.base}/api/circles/${circle.id}/bookings`, { name: 'Mika', adult: true, agreed: true }, { cookie })
  const account = await s.me(cookie)
  assert.equal(account?.name, 'Mika')
  s.accounts.delete(account!.id)
  assert.equal((await s.me(await signIn(s.base, 'mika@example.org')))?.name, null)
})
