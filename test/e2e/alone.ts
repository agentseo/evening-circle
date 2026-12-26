/**
 * An evening with nobody else in it, gone through at one's own pace. Takes about three minutes: the silence is real.
 * Pictures go to test-artifacts/.
 */
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { type Page, chromium } from 'playwright'
import { createApp } from '../../src/server/app.ts'
import { Store } from '../../src/server/store.ts'
import { addressOf, agreeAs, join, openAccounts } from './people.ts'

const SHOTS = 'test-artifacts'
mkdirSync(SHOTS, { recursive: true })
const app = await createApp({
  store: new Store(':memory:'),
  accounts: await openAccounts(),
  eveningAt: Date.now() + 60_000,
  daily: true,
})
await app.listen({ host: '127.0.0.1', port: 0 })
const url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}/`
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM })
const problems: string[] = []

async function phone(): Promise<Page> {
  const page = await (await browser.newContext({ viewport: { width: 360, height: 640 }, deviceScaleFactor: 2 })).newPage()
  page.on('pageerror', (error) => problems.push(error.message))
  await page.goto(url)
  return page
}
const press = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' }).click()
const says = (page: Page, text: string | RegExp, timeout = 6_000) => page.getByText(text).first().waitFor({ timeout })
const shot = (page: Page, name: string) => page.screenshot({ path: `${SHOTS}/${name}.png` })
async function light(page: Page) {
  await page.locator('.hold').hover()
  await page.mouse.down()
  await page.waitForTimeout(2_200)
  await page.mouse.up()
}
/** The last button must be on the screen, not under it. */
async function fits(page: Page, name: string) {
  const box = await page.getByRole('button', { name, exact: true }).boundingBox()
  assert.ok(box && box.y >= 0 && box.y + box.height <= 640, `“${name}” is on the screen`)
}

try {
  const ana = await phone()
  await says(ana, 'No camera. You can just listen')
  await shot(ana, 'a1-home')
  await join(ana, addressOf('Ana'))
  await agreeAs(ana, 'Ana')
  await says(ana, 'No rush. Your place stays')
  await press(ana, 'Show a QR code')
  const code = await ana.getByRole('img', { name: 'QR code with the link to this circle' }).boundingBox()
  assert.ok(code && code.y >= 0 && code.y + code.height <= 580, 'the whole code can be seen above the menu')
  await shot(ana, 'a2-door')

  // Niran can't come tonight. Nobody asks why, and tomorrow is one tap away.
  const niran = await phone()
  await join(niran, addressOf('Niran'))
  await agreeAs(niran, 'Niran')
  await press(niran, 'Not tonight')
  await says(niran, 'Another evening, then')
  await shot(niran, 'a3-skipped')
  await press(niran, /Keep me a place/)
  await says(niran, /You have a place .* See you there\./)
  await press(niran, 'Back to the first screen')
  await niran.getByRole('button', { name: 'Come in' }).waitFor()

  await light(ana)
  await says(ana, 'Your day is done.')
  await press(ana, 'Tense')
  await says(ana, 'Breathe with the light.', 70_000)
  await fits(ana, 'Say good night')
  // A slip of the finger ends nothing.
  await press(ana, 'Say good night')
  await press(ana, 'Calm')
  const title = await ana.getByRole('heading', { name: 'Time for bed' }).boundingBox()
  const panel = await ana.locator('.panel').boundingBox()
  assert.ok(title && panel && title.y >= panel.y, 'the farewell starts at the top, also in the silence')
  await press(ana, 'Stay a little longer')
  await says(ana, 'Breathe with the light.')
  await says(ana, 'You are the only one here tonight, and that is enough.', 130_000)
  await fits(ana, 'Say good night')
  await shot(ana, 'a4-alone')
  await ana.getByPlaceholder('A good moment from my day…').fill('The river was warm.')
  await press(ana, 'Share')
  await says(ana, 'The river was warm.')
  // Nothing written tonight disappears: it can be scrolled back to.
  const long = 'A long walk home, slowly, along the canal and past the market. '.repeat(4).trim()
  // The keyboard leaves little room, and what was said last still has to be seen above a long new text.
  const box = ana.getByPlaceholder('A good moment from my day…')
  for (const height of [330, 260]) {
    await box.fill(long)
    await ana.setViewportSize({ width: 360, height })
    await ana.waitForTimeout(300)
    await shot(ana, `a4-keyboard-${height}`)
    for (const part of [box, ana.getByRole('button', { name: 'Share' }), ana.locator('.thread')]) {
      const area = await part.boundingBox()
      assert.ok(area && area.y >= 0 && area.height > 40 && area.y + area.height <= height, `all is in sight above a keyboard, ${height}`)
    }
  }
  await box.fill('')
  await ana.setViewportSize({ width: 360, height: 640 })
  for (const text of [long, 'Tea with ginger.']) {
    await ana.getByPlaceholder('A good moment from my day…').fill(text)
    await ana.getByPlaceholder('A good moment from my day…').press('Enter')
    await says(ana, text)
  }
  await says(ana, 'You’ve shared yours.')
  await fits(ana, 'Say good night')
  await shot(ana, 'a4-thread')
  const seen = (text: string) => ana.evaluate((t) => {
    const said = [...document.querySelectorAll('.said')].find((e) => e.textContent?.includes(t))?.getBoundingClientRect()
    const box = document.querySelector('.thread')?.getBoundingClientRect()
    return !!said && !!box && said.bottom <= box.bottom + 1 && said.top >= box.top - 1
  }, text)
  assert.equal(await seen('Tea with ginger.'), true, 'the newest is in sight')
  await ana.locator('.thread').hover()
  await ana.mouse.wheel(0, -2_000)
  await ana.waitForTimeout(200)
  assert.equal(await seen('The river was warm.'), true, 'the first one is still there')

  await press(ana, 'Say good night')
  await press(ana, 'Calm')
  await ana.getByLabel('What did you notice?').fill('The river.')
  await shot(ana, 'a5-farewell')
  await press(ana, 'Good night')
  await says(ana, 'Your words are in your diary.')
  await press(ana, /Keep me a place/)
  await says(ana, /You have a place .* See you there\./)
  await shot(ana, 'a6-night')
  await press(ana, 'Open my diary')
  await says(ana, 'The river was warm.')

  assert.deepEqual(problems, [])
  console.log('An evening alone was enough.')
} catch (error) {
  await Promise.all(browser.contexts().flatMap((c, i) => c.pages().map((p) => p.screenshot({ path: `${SHOTS}/a-failed-${i}.png` }))))
  throw error
} finally {
  await browser.close()
  await app.close()
}
