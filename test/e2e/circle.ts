/**
 * Three people on three screens go through a whole practice circle, from the invitation to the
 * dark screen. Takes about three minutes, because the phases are real. Screenshots: test-artifacts/.
 */
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { type BrowserContextOptions, type Page, chromium, devices } from 'playwright'
import { createApp } from '../../src/server/app.ts'
import { Store } from '../../src/server/store.ts'

const SHOTS = 'test-artifacts'
mkdirSync(SHOTS, { recursive: true })

const app = await createApp({ store: new Store(':memory:'), eveningAt: null })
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
  page.on('pageerror', (error) => problems.push(`${name}: ${error.message}`))
  page.on('console', (message) => message.type() === 'error' && problems.push(`${name}: ${message.text()}`))
  await page.goto(url)
  return { name, page, touch: options.hasTouch ?? false }
}
type Someone = Awaited<ReturnType<typeof person>>

const shot = (who: Someone, step: string) => who.page.screenshot({ path: `${SHOTS}/${step}-${who.name.toLowerCase()}.png` })
const says = (page: Page, text: string | RegExp, timeout = 5_000) =>
  page.getByText(text).first().waitFor({ state: 'visible', timeout })

async function comeIn({ name, page }: Someone) {
  await page.getByRole('button', { name: 'Join the circle' }).click()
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
  await ana.page.getByRole('button', { name: 'Join the circle' }).click()
  await ana.page.screenshot({ path: `${SHOTS}/2-agreement-ana.png`, fullPage: true })
  await ana.page.getByRole('button', { name: 'Back' }).click()
  await comeIn(ana)
  await comeIn(niran)
  await shot(ana, '3-gather')

  await light(ana, 700)
  await says(ana.page, 'Is your day done?')
  await light(ana)
  await says(ana.page, 'Your day is done.')
  await says(niran.page, /Silence begins in/)
  await light(niran)
  await niran.page.getByLabel('First step for tomorrow').fill('Call the landlord')
  await shot(ana, '4-lit')
  await shot(niran, '4-lit')

  await says(ana.page, 'Breathe with the light.', 25_000)
  await ana.page.waitForTimeout(3_000)
  await shot(ana, '5-silence')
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
  await share.click()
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
  await shot(ana, '8-farewell')
  await niran.page.evaluate(() => {
    const tilt = () => window.dispatchEvent(new DeviceOrientationEvent('deviceorientation', { beta: 178, gamma: 2 }))
    tilt()
    setTimeout(tilt, 1_300)
  })
  await niran.page.locator('.night').waitFor({ timeout: 5_000 })
  await shot(niran, '9-night')
  await ana.page.getByRole('button', { name: 'Good night' }).click()
  await ana.page.locator('.night').waitFor({ timeout: 5_000 })
  assert.equal(await ana.page.getByRole('button').count(), 0, 'nothing is left to press')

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
