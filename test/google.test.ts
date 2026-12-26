import assert from 'node:assert/strict'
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

test('without keys there is no such way in', async () => {
  const s = await serve(null)
  assert.equal((await post(`${s.base}/api/auth/google`, {})).status, 404)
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
