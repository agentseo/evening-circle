/** Finding one's way in a diary of two months: the list, the calendar, one evening and its neighbours. Pictures go to test-artifacts/. */
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { chromium } from 'playwright'
import { createApp } from '../../src/server/app.ts'
import { Store } from '../../src/server/store.ts'
import type { Entry } from '../../src/shared/diary.ts'

const SHOTS = 'test-artifacts'
mkdirSync(SHOTS, { recursive: true })
const app = await createApp({ store: new Store(':memory:'), eveningAt: null })
await app.listen({ host: '127.0.0.1', port: 0 })
const url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}/`
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM })
const problems: string[] = []

const evening = (month: number, day: number, change: Partial<Entry>, hour = 23): Entry => {
  const startedAt = new Date(2026, month - 1, day, hour).getTime()
  return {
    id: `${month}-${day}-${hour}.me`, practice: false, startedAt, before: null, after: null, counted: null,
    shared: [], taking: '', endedAt: startedAt + 21 * 60_000, morning: '', ...change,
  }
}
const entries = [
  evening(11, 28, { before: 1, after: 3, taking: 'Call her for no reason.' }),
  evening(12, 3, { shared: [{ id: 'a', text: 'The rain stopped right when I left the house.' }] }),
  evening(12, 24, { before: 2, after: 4, noticed: 'My shoulders came down.', morning: 'Slept with the window open. The street was quiet, and I woke up before the alarm.' }),
  evening(12, 25, { practice: true, endedAt: null }, 15),
  evening(12, 25, { before: 1, after: 5, shared: [{ id: 'b', text: 'I walked home the long way.' }, { id: 'c', text: 'The whole street smelled of jasmine.' }], noticed: 'I breathe slower.' }),
]

try {
  const page = await (await browser.newContext({ viewport: { width: 360, height: 640 }, deviceScaleFactor: 2 })).newPage()
  page.on('pageerror', (error) => problems.push(error.message))
  await page.clock.setFixedTime(new Date(2026, 11, 26, 12))
  await page.addInitScript((rows) => {
    if (!localStorage.getItem('circle.diary')) localStorage.setItem('circle.diary', JSON.stringify(rows))
  }, entries)
  await page.goto(url)
  await page.getByRole('navigation').getByRole('button', { name: 'Diary' }).click()
  await page.getByRole('heading', { name: 'December 2026' }).waitFor()
  await page.getByRole('heading', { name: 'November 2026' }).waitFor()
  assert.equal(await page.locator('.evenings li').count(), 5)
  await page.screenshot({ path: `${SHOTS}/d1-list.png` })

  await page.getByRole('button', { name: 'Calendar' }).click()
  // The latest day is open, and that day has two circles.
  assert.equal(await page.locator('.evenings li').count(), 2)
  await page.screenshot({ path: `${SHOTS}/d2-calendar.png`, fullPage: true })
  // 1 December 2026 is a Tuesday.
  const first = await page.locator('.days > :nth-child(8)').boundingBox()
  const second = await page.locator('.days > :nth-child(2)').boundingBox()
  assert.ok(first && second && Math.abs(first.x - second.x) < 2, 'the month begins under its weekday')
  await page.getByRole('button', { name: 'Thursday 24 December' }).click()
  await page.getByText('Slept with the window open.').waitFor()
  assert.equal(await page.getByRole('button', { name: 'Later month' }).isDisabled(), true)
  await page.getByRole('button', { name: 'Earlier month' }).click()
  await page.getByText('Call her for no reason.').waitFor()
  assert.equal(await page.getByRole('button', { name: 'Earlier month' }).isDisabled(), true)
  await page.getByRole('button', { name: 'Later month' }).click()

  await page.getByRole('button', { name: /I breathe slower/ }).click()
  await page.getByRole('heading', { name: 'Friday 25 December' }).waitFor()
  await page.getByText('Tense → Calm').waitFor()
  await page.screenshot({ path: `${SHOTS}/d3-evening.png`, fullPage: true })
  await page.getByLabel('What stayed with me?').fill('Jasmine.')
  assert.equal(await page.getByRole('button', { name: 'Later' }).isDisabled(), true)
  for (let i = 0; i < 2; i++) await page.getByRole('button', { name: 'Earlier' }).click()
  await page.getByRole('heading', { name: 'Thursday 24 December' }).waitFor()
  assert.equal(await page.getByLabel('What I noticed').inputValue(), 'My shoulders came down.')
  // However many evenings were leafed through, "back" leads to the diary as it was.
  await page.getByRole('button', { name: 'Back' }).click()
  assert.equal(await page.getByRole('button', { name: 'Calendar' }).getAttribute('aria-pressed'), 'true')
  await page.getByText('Jasmine.').waitFor()

  const wide = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)
  assert.equal(wide, false, 'nothing sticks out sideways')
  assert.deepEqual(problems, [])
  console.log('The diary is easy to walk through.')
} finally {
  await browser.close()
  await app.close()
}
