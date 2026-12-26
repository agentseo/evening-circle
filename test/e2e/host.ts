/**
 * The owner removes the person who is speaking. Three people, one evening circle, a real voice server.
 * Takes about three minutes. Run it with LIVEKIT_SERVER=<path> npm run test:host
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { type Page, chromium } from 'playwright'
import { createApp } from '../../src/server/app.ts'
import { Store } from '../../src/server/store.ts'
import { LiveKitVoice } from '../../src/server/voice.ts'
import { OWNER, addressOf, join, openAccounts } from './people.ts'

const SHOTS = 'test-artifacts'
const LIVEKIT = 'http://127.0.0.1:7880'
const WORDS = 'The neighbour brought mangoes.'
mkdirSync(SHOTS, { recursive: true })
const binary = process.env.LIVEKIT_SERVER
assert.ok(binary, 'Set LIVEKIT_SERVER to the path of a livekit-server binary')

const answers = () => fetch(LIVEKIT).then((r) => r.ok, () => false)
assert.equal(await answers(), false, 'Another voice server is already running')
const livekit = spawn(binary, ['--dev', '--bind', '127.0.0.1'], { stdio: 'ignore' })
for (let i = 0; ; i++) {
  if (await answers()) break
  assert.ok(i < 50, 'The voice server did not start')
  await new Promise((r) => setTimeout(r, 200))
}
// An evening circle, not a practice one: after a removal there must be no other circle to slip into.
// Its doors are already open, and the silence begins shortly.
const app = await createApp({
  store: new Store(':memory:'),
  accounts: await openAccounts(),
  eveningAt: Date.now() + 30_000,
  voice: new LiveKitVoice('ws://127.0.0.1:7880', 'devkey', 'secret'),
})
await app.listen({ host: '127.0.0.1', port: 0 })
const url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}/`
const problems: string[] = []

const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM,
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
})

async function says(page: Page, text: string | RegExp, timeout = 6_000) {
  await page.getByText(text).first().waitFor({ state: 'visible', timeout })
}

async function comeIn(name: string, email: string): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 360, height: 640 }, deviceScaleFactor: 2 })
  await context.addInitScript(() => {
    const peers: RTCPeerConnection[] = []
    Object.assign(window, { peers })
    window.RTCPeerConnection = class extends RTCPeerConnection {
      constructor(config?: RTCConfiguration) {
        super(config)
        peers.push(this)
      }
    }
  })
  const page = await context.newPage()
  page.on('pageerror', (error) => problems.push(`${name}: ${error.message}`))
  await page.goto(url)
  await agree(page, name, email)
  await says(page, 'Is your day done?')
  return page
}

async function agree(page: Page, name: string, email: string) {
  await join(page, email)
  await page.getByLabel('Your name').fill(name)
  await page.getByLabel('I am 18 or older').check()
  await page.getByRole('button', { name: 'I agree, count me in' }).click()
}

async function light(page: Page) {
  await page.locator('.hold').hover()
  await page.mouse.down()
  await page.waitForTimeout(2_200)
  await page.mouse.up()
}

/** How much sound has reached this page so far. */
const heard = (page: Page) =>
  page.evaluate(async () => {
    let energy = 0
    for (const peer of (window as unknown as { peers: RTCPeerConnection[] }).peers)
      for (const report of (await peer.getStats()).values())
        if (report.type === 'inbound-rtp' && report.kind === 'audio') energy += report.totalAudioEnergy ?? 0
    return energy
  })
async function hearsWithin(page: Page, ms: number): Promise<boolean> {
  const before = await heard(page)
  const until = Date.now() + ms
  while (Date.now() < until) {
    await page.waitForTimeout(250)
    if ((await heard(page)) > before + 1e-5) return true
  }
  return false
}
const take = (page: Page) => page.getByRole('button', { name: 'Take the microphone' })
const lampOf = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

try {
  const ana = await comeIn('Ana', OWNER)
  const niran = await comeIn('Niran', addressOf('Niran'))
  const mika = await comeIn('Mika', addressOf('Mika'))
  for (const page of [ana, niran, mika]) await light(page)
  await says(ana, 'Good moments from today', 180_000)

  await niran.getByPlaceholder('A good moment from my day…').fill(WORDS)
  await niran.getByRole('button', { name: 'Share' }).click()
  await says(mika, WORDS)

  await take(niran).click()
  await says(ana, 'Niran is speaking')
  assert.ok(await hearsWithin(mika, 5_000), 'Mika hears Niran')

  // A member has no say over anyone.
  await lampOf(mika, 'Niran').click()
  await says(mika, WORDS)
  assert.equal(await mika.getByRole('button', { name: 'Remove from the circle' }).count(), 0)
  assert.equal(await mika.getByRole('button', { name: 'Turn off their microphone' }).count(), 0)

  // The owner reads every report, so there is nobody to report the owner to.
  await mika.getByRole('button', { name: 'Close' }).click()
  await lampOf(mika, 'Ana').click()
  await says(mika, 'This is the circle’s owner')
  assert.equal(await mika.getByRole('button', { name: 'Report' }).count(), 0)
  await mika.getByRole('button', { name: 'Close' }).click()

  await lampOf(ana, 'Niran').click()
  await ana.getByRole('button', { name: 'Turn off their microphone' }).waitFor()
  await ana.screenshot({ path: `${SHOTS}/h1-host-sheet.png` })
  // A report must not take the person out of the hands of whoever can remove them.
  await ana.getByRole('button', { name: 'Report', exact: true }).click()
  await ana.getByRole('button', { name: 'Send report' }).click()
  await says(ana, 'Your report was sent.')
  // Looking at the reports doesn't take the owner out of the circle.
  await ana.getByRole('button', { name: 'Reports and people' }).click()
  await says(ana, 'Report about Niran')
  assert.ok(await hearsWithin(ana, 5_000), 'the owner still hears the circle')
  await ana.screenshot({ path: `${SHOTS}/h6-reports.png` })
  await ana.getByRole('button', { name: 'Back' }).click()
  await lampOf(ana, 'Niran').click()
  await ana.getByRole('button', { name: 'Remove from the circle' }).click()
  await ana.screenshot({ path: `${SHOTS}/h2-remove-sure.png` })
  await ana.getByRole('button', { name: 'Remove', exact: true }).click()

  await says(niran, 'The host asked you to leave tonight’s circle.')
  assert.equal(await niran.getByRole('button').count(), 1, 'only the way back to the first screen')
  await niran.screenshot({ path: `${SHOTS}/h3-removed.png` })

  for (const page of [ana, mika]) {
    await lampOf(page, 'Niran').waitFor({ state: 'detached' })
    await page.getByText(WORDS).first().waitFor({ state: 'detached', timeout: 2_000 })
    await take(page).waitFor({ timeout: 8_000 })
  }
  assert.equal(await hearsWithin(mika, 3_000), false, 'nobody is heard any more')
  await take(mika).click()
  await says(mika, 'Everyone can hear you.')
  await mika.screenshot({ path: `${SHOTS}/h4-microphone-free.png` })

  await niran.getByRole('button', { name: 'Back to the first screen' }).click()
  await agree(niran, 'Niran', addressOf('Niran'))
  await says(niran, 'You were asked to leave this circle')
  await niran.screenshot({ path: `${SHOTS}/h5-cannot-return.png` })

  // Signing out in one tab ends the visit in the other.
  const second = await mika.context().newPage()
  await second.goto(url)
  const left = await second.evaluate(() =>
    fetch('/api/auth/sign-out', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).then((r) => r.status),
  )
  assert.equal(left, 200)
  await mika.getByRole('button', { name: 'Join the circle' }).or(mika.getByText('Try it alone first')).first().waitFor({ timeout: 8_000 })
  await mika.screenshot({ path: `${SHOTS}/h7-signed-out.png` })

  // The place moves to another device. The old one is told so, and is not sent to sleep.
  const laptop = await (await browser.newContext({ viewport: { width: 360, height: 640 } })).newPage()
  await laptop.goto(url)
  await agree(laptop, 'Ana', OWNER)
  await ana.getByRole('button', { name: 'Continue here' }).click()
  // Her place is still hers, so one tap brings her back in.
  await ana.getByRole('button', { name: 'Come in' }).click()
  await laptop.getByRole('button', { name: 'Continue here' }).waitFor()

  assert.deepEqual(problems, [])
  console.log('The host kept the circle safe.')
} finally {
  await browser.close()
  await app.close()
  // A polite signal would keep it running until the rooms are empty.
  livekit.kill('SIGKILL')
}
