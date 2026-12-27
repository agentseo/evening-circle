/**
 * Signing in with Google from the Android app: out to the phone's browser and back by a link.
 * The phone, its browser and Google are played here; the page and the server are real.
 */
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { type Page, chromium, devices } from 'playwright'
import { Accounts } from '../../src/server/accounts.ts'
import { createApp } from '../../src/server/app.ts'
import { Store } from '../../src/server/store.ts'

const SHOTS = 'test-artifacts'
mkdirSync(SHOTS, { recursive: true })
const small = { ...devices['Pixel 7'], viewport: { width: 360, height: 640 } }
const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
const realFetch = globalThis.fetch
globalThis.fetch = async (input, init) => {
  const to = String(input instanceof Request ? input.url : input)
  if (to !== 'https://oauth2.googleapis.com/token') return realFetch(input, init)
  const now = Math.floor(Date.now() / 1000)
  const claims = { iss: 'https://accounts.google.com', aud: 'our-app', iat: now, exp: now + 3600, sub: '1', email: 'ana@example.test', email_verified: true }
  return Response.json({ access_token: 'a', token_type: 'Bearer', expires_in: 3600, id_token: `${part({ alg: 'RS256' })}.${part(claims)}.c2ln` })
}
const accounts = await Accounts.open({ path: ':memory:', secret: 'only for the scenarios, never for a server', ownerEmail: null, mail: async () => undefined, google: { clientId: 'our-app', clientSecret: 'hush' } })
const app = await createApp({ store: new Store(':memory:'), accounts, eveningAt: Date.now() + 2 * 3_600_000, daily: true })
await app.listen({ host: '127.0.0.1', port: 0 })
const url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}/`
const chrome = await chromium.launch({ executablePath: process.env.CHROMIUM })
const problems: string[] = []

interface Phone {
  opened: string[]
  heard: ((opened: { url: string }) => void)[]
}
const phoneIn = (page: Page) => page.evaluate(() => (globalThis as unknown as { phone: Phone }).phone.opened)

async function openApp(old = false) {
  const page = await (await chrome.newContext(small)).newPage()
  page.on('pageerror', (error) => problems.push(error.message))
  await page.addInitScript((old) => {
    const phone: Phone = { opened: [], heard: [] }
    const Plugins = {
      Browser: { open: async ({ url }: { url: string }) => void phone.opened.push(url) },
      App: {
        // As in Capacitor: the link that started the app waits for the first listener and is told once.
        addListener: (_: string, heard: Phone['heard'][number]) => {
          phone.heard.push(heard)
          const launch = sessionStorage.launch as string | undefined
          sessionStorage.removeItem('launch')
          if (launch) setTimeout(() => heard({ url: launch }))
        },
      },
    }
    Object.assign(globalThis, { phone, Capacitor: { isNativePlatform: () => true, Plugins: old ? {} : Plugins } })
  }, old)
  await page.goto(url)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.getByLabel('Your email address').waitFor()
  return page
}

/** The phone's browser goes to Google and stops at our last page. Returns the link as Android would hand it over. */
async function throughBrowser(start: string, answer: string, shot?: string): Promise<string> {
  const page = await (await chrome.newContext(small)).newPage()
  // The step at Google itself is skipped; the cookies are this browser's own.
  const out = await page.context().request.get(start, { maxRedirects: 0 })
  const google = new URL(out.headers().location ?? '')
  assert.equal(google.host, 'accounts.google.com')
  await page.goto(`${url}api/auth/callback/google?${answer}&state=${google.searchParams.get('state')}`, { waitUntil: 'commit' })
  const link = await page.getByRole('link', { name: 'Back to Evening Circle' }).getAttribute('href')
  if (shot) await page.screenshot({ path: `${SHOTS}/${shot}.png` })
  assert.match(link ?? '', /^intent:\/\/signin\?.*#Intent;scheme=ru\.agentseo\.circle;package=ru\.agentseo\.circle;end$/)
  const me = (await (await page.context().request.get(`${url}api/me`)).json()) as { account: unknown }
  assert.equal(me.account, null, 'nobody stays signed in in the browser')
  await page.context().close()
  return `ru.agentseo.circle:${(link ?? '').slice('intent:'.length).split('#')[0]}`
}
const comeBack = (page: Page, link: string) =>
  page.evaluate((url) => (globalThis as unknown as { phone: Phone }).phone.heard.forEach((heard) => heard({ url })), link)
const google = (page: Page) => page.getByRole('button', { name: 'Continue with Google' })
async function begin(page: Page): Promise<string> {
  const before = (await phoneIn(page)).length
  await google(page).click()
  await page.waitForFunction((n) => (globalThis as unknown as { phone: Phone }).phone.opened.length > n, before)
  return (await phoneIn(page)).at(-1) ?? ''
}

try {
  const phone = await openApp()
  await phone.screenshot({ path: `${SHOTS}/google-1-app.png` })
  const refusal = phone.getByRole('alert')
  // Refused twice: it is said both times, and the button works again.
  for (let i = 0; i < 2; i++) {
    const link = await throughBrowser(await begin(phone), 'error=access_denied', 'google-2-refused')
    assert.equal(await refusal.count(), 0, 'the old refusal is gone')
    await comeBack(phone, link)
    await refusal.waitFor()
  }
  // What was said once is not said again on the next visit.
  const tab = (name: string) => phone.getByRole('navigation').getByRole('button', { name }).click()
  await tab('Circle')
  await tab('You')
  await google(phone).waitFor()
  assert.equal(await refusal.count(), 0)
  const link = await throughBrowser(await begin(phone), 'code=abc', 'google-3-back')
  await comeBack(phone, link)
  await google(phone).waitFor({ state: 'detached' })
  const mine = () => phone.evaluate(async () => ((await (await fetch('/api/me')).json()) as { account: { email: string } | null }).account?.email)
  assert.equal(await mine(), 'ana@example.test')
  await phone.screenshot({ path: `${SHOTS}/google-4-in.png` })
  // Both the button and the page itself may open the link.
  await comeBack(phone, link)
  await phone.waitForTimeout(300)
  assert.equal(await mine(), 'ana@example.test')

  // Android has dropped the app while the browser was open.
  const dropped = await openApp()
  const again = await throughBrowser(await begin(dropped), 'code=abc')
  await dropped.evaluate((url) => sessionStorage.setItem('launch', url), again)
  await dropped.reload()
  await dropped.waitForFunction(async () => ((await (await fetch('/api/me')).json()) as { account: unknown }).account !== null)

  // A link nobody here asked for does nothing.
  const stranger = await openApp()
  const theirs = await openApp()
  await comeBack(stranger, await throughBrowser(await begin(theirs), 'code=abc'))
  await stranger.waitForTimeout(300)
  assert.equal(await stranger.evaluate(async () => ((await (await fetch('/api/me')).json()) as { account: unknown }).account), null)
  assert.equal(await stranger.getByRole('alert').count(), 0)

  // On the way into a circle a refusal doesn't lead away from it.
  const going = await openApp()
  await going.getByRole('navigation').getByRole('button', { name: 'Circle' }).click()
  await going.getByRole('button', { name: 'Join the circle' }).click()
  const refused = await throughBrowser(await begin(going), 'error=access_denied')
  await comeBack(going, refused)
  await going.getByRole('alert').waitFor()
  await comeBack(going, await throughBrowser(await begin(going), 'code=abc'))
  await going.getByLabel('Your name').waitFor()

  const old = await openApp(true)
  assert.equal(await google(old).count(), 0, 'a build that cannot leave does not offer it')
  assert.deepEqual(problems, [])
  console.log('Google lets people into the app, and only into the one that asked.')
} finally {
  await chrome.close()
  await app.close()
}
