/**
 * Three people on three screens go through a whole practice circle, from the invitation to the
 * dark screen. Takes about three minutes, because the phases are real. Screenshots: test-artifacts/.
 */
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { type BrowserContextOptions, type Page, chromium, devices } from 'playwright'
import { createApp } from '../../src/server/app.ts'
import { Store } from '../../src/server/store.ts'
import { addressOf, join, openAccounts } from './people.ts'

const SHOTS = 'test-artifacts'
mkdirSync(SHOTS, { recursive: true })

const app = await createApp({ store: new Store(':memory:'), accounts: await openAccounts(), eveningAt: null })
await app.listen({ host: '127.0.0.1', port: 0 })
const url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}/`
// CHROMIUM lets a run reuse a browser that is already on the machine.
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM })
const problems: string[] = []

async function person(name: string, options: BrowserContextOptions) {
  const context = await browser.newContext(options)
  await context.addInitScript(() => {
    const sockets: WebSocket[] = []
    Object.assign(window, { sockets })
    window.WebSocket = class extends WebSocket {
      constructor(url: string | URL) {
        super(url)
        sockets.push(this)
      }
    }
  })
  const page = await context.newPage()
  const sent: string[] = []
  page.on('websocket', (socket) => socket.on('framesent', (frame) => sent.push(String(frame.payload))))
  page.on('pageerror', (error) => problems.push(`${name}: ${error.message}`))
  page.on('console', (message) => message.type() === 'error' && problems.push(`${name}: ${message.text()}`))
  await page.goto(url)
  return { name, page, sent, touch: options.hasTouch ?? false }
}
type Someone = Awaited<ReturnType<typeof person>>

const shot = (who: Someone, step: string) => who.page.screenshot({ path: `${SHOTS}/${step}-${who.name.toLowerCase()}.png` })
const says = (page: Page, text: string | RegExp, timeout = 5_000) =>
  page.getByText(text).first().waitFor({ state: 'visible', timeout })

async function comeIn({ name, page }: Someone) {
  await join(page, addressOf(name))
  const agree = page.getByRole('button', { name: 'I agree, count me in' })
  assert.ok(await agree.isDisabled(), 'agreeing needs a name and an age')
  await page.getByLabel('Your name').fill(name)
  await page.getByLabel('I am 18 or older').check()
  await agree.click()
  await says(page, 'Is your day done?')
}

async function light({ page, touch }: Someone, holdMs = 2_200) {
  const lamp = page.locator('.hold')
  if (touch) {
    const send = (type: string) =>
      lamp.evaluate((element, type) => element.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true })), type)
    await send('touchstart')
    await page.waitForTimeout(holdMs)
    await send('touchend')
  } else {
    await lamp.hover()
    await page.mouse.down()
    await page.waitForTimeout(holdMs)
    await page.mouse.up()
  }
}

try {
  const small = { viewport: { width: 360, height: 640 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }
  const ana = await person('Ana', { ...devices['iPhone 14'], defaultBrowserType: undefined } as BrowserContextOptions)
  const niran = await person('Niran', small)
  const mika = await person('Mika', { viewport: { width: 1280, height: 800 } })

  await shot(ana, '1-home')
  await join(ana.page, addressOf('Ana'))
  await ana.page.screenshot({ path: `${SHOTS}/2-agreement-ana.png`, fullPage: true })
  await ana.page.getByRole('button', { name: 'Back' }).click()
  await comeIn(ana)
  await comeIn(niran)
  await shot(ana, '3-gather')

  await light(ana, 700)
  await says(ana.page, 'Is your day done?')
  await light(ana)
  await says(ana.page, 'Your day is done.')
  // While the lamp is lit, the phone's "back" does not lead out of the room.
  for (let i = 0; i < 3; i++) {
    await ana.page.evaluate(() => history.back())
    await ana.page.waitForTimeout(150)
  }
  await says(ana.page, 'Your day is done.')
  assert.equal(await ana.page.getByRole('button', { name: 'Diary', exact: true }).count(), 0)
  await says(niran.page, /Silence begins in/)
  await light(niran)
  await ana.page.getByRole('button', { name: 'Tense', exact: true }).click()
  await niran.page.getByRole('button', { name: 'In between' }).click()
  await shot(ana, '4-lit')
  await shot(niran, '4-lit')

  await says(ana.page, 'Breathe with the light.', 25_000)
  await ana.page.getByText('Breathe out', { exact: true }).waitFor({ timeout: 11_000 })
  await shot(ana, '5-silence')
  await shot(niran, '5-silence')
  await ana.page.getByText('Breathe in', { exact: true }).waitFor({ timeout: 11_000 })
  await shot(ana, '5-silence-in')
  await says(ana.page, 'Good moments from today', 20_000)

  // Mika is late: a new visitor is offered the next circle, not this one.
  await says(mika.page, 'Practice circle')
  await comeIn(mika)
  await shot(mika, '3-gather')

  const box = ana.page.getByPlaceholder('A good moment from my day…')
  const share = ana.page.getByRole('button', { name: 'Share' })
  await box.fill('I called my sister and we laughed about nothing.')
  // An open keyboard leaves about this much of the screen.
  const full = ana.page.viewportSize()
  await ana.page.setViewportSize({ width: 390, height: 330 })
  await ana.page.waitForTimeout(300)
  await shot(ana, '6-keyboard')
  for (const part of [box, share]) {
    const area = await part.boundingBox()
    assert.ok(area && area.y >= 0 && area.y + area.height <= 330, 'the keyboard must not cover the box or the button')
  }
  // The connection drops just as she shares. Her words must survive it.
  await ana.page.evaluate(() => {
    for (const socket of (window as unknown as { sockets: WebSocket[] }).sockets) socket.close()
  })
  // As in any messenger: Shift+Enter is a new line, Enter sends.
  await box.press('Enter')
  if (full) await ana.page.setViewportSize(full)
  await says(niran.page, 'I called my sister and we laughed about nothing.')
  await niran.page.waitForTimeout(1_300)
  await shot(niran, '6-moment')
  await niran.page.getByRole('button', { name: 'I hear you' }).click()
  await says(ana.page, 'Someone heard you.')
  await shot(ana, '6-heard')

  await niran.page.reload()
  await niran.page.getByPlaceholder('A good moment from my day…').waitFor({ timeout: 5_000 })
  assert.equal(await niran.page.locator('.hold').count(), 0, 'a reload keeps the lamp lit')

  await ana.page.getByRole('button', { name: 'Niran' }).click()
  await says(ana.page, 'Here, in silence.')
  await shot(ana, '7-person')
  await ana.page.getByRole('button', { name: 'Hide this person' }).click()
  assert.equal(await ana.page.getByRole('button', { name: 'Niran' }).count(), 0)

  await says(ana.page, 'Time for bed', 95_000)
  await ana.page.getByRole('button', { name: 'Calm', exact: true }).click()
  await ana.page.getByLabel('What did you notice?').fill('Call her for no reason.')
  await shot(ana, '8-farewell')
  await niran.page.getByRole('button', { name: 'Almost calm' }).click()
  await niran.page.getByLabel('Help us see whether the circle helps').check()
  await niran.page.waitForTimeout(300)
  await niran.page.getByLabel('What did you notice?').fill('Half a thou')
  await shot(niran, '8-farewell')
  for (const { page } of [ana, niran]) {
    const button = await page.getByRole('button', { name: 'Good night' }).boundingBox()
    assert.ok(button && button.y + button.height <= (page.viewportSize()?.height ?? 0), 'the last button is on the screen')
  }
  await niran.page.evaluate(() => {
    const tilt = () => window.dispatchEvent(new DeviceOrientationEvent('deviceorientation', { beta: 178, gamma: 2 }))
    tilt()
    setTimeout(tilt, 1_300)
  })
  await niran.page.locator('.night').waitFor({ timeout: 5_000 })
  await shot(niran, '9-night')
  await ana.page.getByRole('button', { name: 'Good night' }).click()
  await ana.page.locator('.night').waitFor({ timeout: 5_000 })
  // The night says what comes next, and leads to this evening's page.
  await says(ana.page, 'Your words are in your diary.')
  await ana.page.getByRole('button', { name: 'Open my diary' }).click()
  assert.equal(await ana.page.getByText('Call her for no reason.').count(), 1)
  await ana.page.goBack()
  await ana.page.locator('.night').waitFor()
  await ana.page.getByRole('button', { name: 'Back to the first screen' }).waitFor()
  assert.ok(!ana.sent.some((m) => m.includes('"marks"')), 'answers stay here without consent')
  assert.ok(niran.sent.some((m) => m.includes('"marks":{"before":3,"after":4}')))
  for (const { sent } of [ana, niran]) assert.ok(!sent.some((m) => /Call her|Half a thou/.test(m)), 'the diary stays here')

  // Mika never lit a lamp, answered nothing and has no diary. The practice morning comes to the others.
  await niran.page.getByRole('button', { name: 'Write about last night' }).click({ timeout: 60_000 })
  await says(niran.page, 'Half a thou')
  await shot(niran, '10-morning')
  await niran.page.getByLabel('What stayed with me?').fill('Slept with the window open.')
  await niran.page.reload()
  await niran.page.getByRole('button', { name: 'Diary', exact: true }).click()
  await niran.page.getByRole('button', { name: /Slept with the window open/ }).click()
  assert.equal(await niran.page.getByLabel('What stayed with me?').inputValue(), 'Slept with the window open.')
  await says(niran.page, 'In between → Almost calm')
  assert.equal(await niran.page.getByText('I called my sister').count(), 0, 'only my own words are kept')
  // The phone's own "back" goes to the list, and from there to the circle.
  await niran.page.goBack()
  await says(niran.page, 'Your diary')
  await niran.page.goBack()
  await niran.page.getByRole('button', { name: 'Join the circle' }).waitFor()

  await ana.page.getByRole('button', { name: 'Diary', exact: true }).click({ timeout: 20_000 })
  await ana.page.screenshot({ path: `${SHOTS}/11-diary-list-ana.png` })
  await ana.page.getByRole('button', { name: /circle at/ }).click()
  await says(ana.page, 'I called my sister and we laughed about nothing.')
  await ana.page.screenshot({ path: `${SHOTS}/11-diary-ana.png`, fullPage: true })
  await ana.page.getByRole('button', { name: 'Back' }).click()
  const [file] = await Promise.all([
    ana.page.waitForEvent('download'),
    ana.page.getByRole('button', { name: 'Download the diary' }).click(),
  ])
  const text = readFileSync(await file.path(), 'utf8')
  for (const part of ['Tense → Calm', '> I called my sister', '> Call her for no reason.', 'My day ended at'])
    assert.ok(text.includes(part), `the file has "${part}"`)
  assert.ok(!/Niran|Mika/.test(text))
  await ana.page.getByRole('button', { name: 'Delete the whole diary' }).click()
  await ana.page.getByRole('button', { name: 'Delete', exact: true }).click()
  await says(ana.page, 'Nothing here yet.')

  for (const { name, page } of [ana, niran, mika]) {
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
    assert.ok(overflow <= 0, `${name}'s page scrolls sideways by ${overflow}px`)
  }
  assert.deepEqual(problems, [])
  console.log('The whole circle went well.')
} finally {
  await browser.close()
  await app.close()
}
