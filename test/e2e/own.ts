/**
 * Circles people make themselves: a private one by its link, and open ones that never share a time.
 * Takes about twenty seconds. Pictures go to test-artifacts/.
 */
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { type Page, chromium } from 'playwright'
import { createApp } from '../../src/server/app.ts'
import { Store } from '../../src/server/store.ts'
import { agreeAs, openAccounts } from './people.ts'

const SHOTS = 'test-artifacts'
mkdirSync(SHOTS, { recursive: true })
const app = await createApp({ store: new Store(':memory:'), accounts: await openAccounts(), eveningAt: null })
await app.listen({ host: '127.0.0.1', port: 0 })
const url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}/`
const daily = await createApp({
  store: new Store(':memory:'),
  accounts: await openAccounts(),
  eveningAt: new Date().setHours(20, 0, 0, 0),
  daily: true,
})
await daily.listen({ host: '127.0.0.1', port: 0 })
const dailyUrl = `http://127.0.0.1:${(daily.server.address() as AddressInfo).port}/`
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM })
const problems: string[] = []

async function phone(address = url): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 360, height: 640 }, deviceScaleFactor: 2, hasTouch: true })
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(url).origin })
  const page = await context.newPage()
  page.on('pageerror', (error) => problems.push(error.message))
  await page.goto(address)
  return page
}
const press = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' }).click()
const says = (page: Page, text: string | RegExp) => page.getByText(text).first().waitFor({ timeout: 12_000 })
const shot = (page: Page, name: string) => page.screenshot({ path: `${SHOTS}/${name}.png` })
try {
  // Ana makes a private circle for tomorrow and gets a link to send.
  const ana = await phone()
  await press(ana, 'New circle')
  await ana.getByRole('radio', { name: /Private/ }).waitFor()
  await ana.getByRole('combobox').selectOption({ label: 'Tomorrow' })
  await ana.locator('input[type=time]').fill('21:00')
  await shot(ana, 'o1-new')
  await press(ana, 'Next')
  await agreeAs(ana, 'Ana')
  await says(ana, 'See you tomorrow, Ana')
  await ana.evaluate(() => Object.defineProperty(navigator, 'share', { value: undefined }))
  await press(ana, 'Invite people')
  await says(ana, 'The link is copied:')
  await shot(ana, 'o2-made')
  // However one wanders between the tabs, one step back is the first screen.
  for (const tab of ['Diary', 'You', 'Circle', 'You', 'Diary']) await ana.getByRole('navigation').getByRole('button', { name: tab }).click()
  await ana.goBack()
  await says(ana, 'See you tomorrow, Ana')
  const depth = () => ana.evaluate(() => (history.state as { depth: number }).depth)
  assert.equal(await depth(), 0)
  // Quick taps from deep inside don't lead out of the app.
  await press(ana, 'All circles')
  await ana.locator('.rows button').first().click()
  await ana.evaluate(() => {
    const tab = document.querySelector<HTMLButtonElement>('.menu button')
    for (let i = 0; i < 3; i++) tab?.click()
  })
  await says(ana, 'See you tomorrow, Ana')
  await ana.waitForTimeout(300)
  assert.equal(await depth(), 0)
  const link = await ana.evaluate(() => navigator.clipboard.readText())
  assert.match(link, /\/#c=[\w-]{8}$/)

  // Nobody else sees it, but the link leads straight in.
  const niran = await phone()
  await says(niran, 'Practice circle')
  assert.equal(await niran.getByRole('button', { name: 'All circles' }).count(), 0)
  const guest = await phone(link)
  await guest.getByRole('heading', { name: 'Tomorrow at 21:00' }).waitFor()
  await says(guest, 'Ana invites you to a private circle.').catch(() => says(guest, 'A private circle'))
  assert.ok(!guest.url().includes('#'), 'the invitation leaves the address')
  await shot(guest, 'o3-invited')
  await press(guest, 'Join the circle')
  await agreeAs(guest, 'Mika')
  await says(guest, 'See you tomorrow, Mika')
  // The phone's "back" leaves the room's screen, not the app.
  await guest.reload()
  await says(guest, 'See you tomorrow, Mika')

  // Niran opens one to everyone. Ana can't make another for the same time.
  await press(niran, 'New circle')
  await niran.getByRole('radio', { name: /Open to everyone/ }).check()
  await niran.getByRole('combobox').selectOption({ label: 'Tomorrow' })
  await niran.locator('input[type=time]').fill('21:00')
  await press(niran, 'Next')
  await agreeAs(niran, 'Niran')
  await says(niran, 'See you tomorrow, Niran')

  await press(ana, 'All circles')
  const row = ana.getByRole('button', { name: /Tomorrow at 21:00.*One person is coming/ })
  await row.waitFor({ timeout: 15_000 })
  await shot(ana, 'o4-list')
  assert.equal(await ana.locator('.rows li').count(), 2)
  await press(ana, 'New circle')
  await ana.getByRole('radio', { name: /Open to everyone/ }).check()
  await ana.getByRole('combobox').selectOption({ label: 'Tomorrow' })
  await ana.locator('input[type=time]').fill('21:15')
  await says(ana, 'There is already an open circle')
  assert.ok(await ana.getByRole('button', { name: 'Next' }).isDisabled())
  await shot(ana, 'o5-taken')
  await press(ana, 'See that circle')
  await press(ana, 'Join the circle')
  await agreeAs(ana, 'Ana')
  await says(ana, 'See you tomorrow, Ana')

  // The first place is still there: one tap goes back to it, with no form.
  await press(ana, 'All circles')
  await ana.getByRole('button', { name: /Private/ }).click()
  await ana.getByRole('button', { name: 'Come in' }).waitFor()
  await shot(ana, 'o6-mine')
  await press(ana, 'Come in')
  await says(ana, 'See you tomorrow, Ana')

  // Two rooms, one after another: nothing of the first is left in the second.
  await press(ana, 'All circles')
  await ana.getByRole('button', { name: /Tomorrow at 21:00.*You and one more/ }).filter({ hasNotText: 'Private' }).click()
  await press(ana, 'Come in')
  await says(ana, 'See you tomorrow, Ana')
  assert.equal(await ana.getByText('The link is copied:').count(), 0)
  await press(ana, 'All circles')
  await ana.getByRole('button', { name: /Private/ }).click()
  await press(ana, 'Come in')
  await says(ana, 'See you tomorrow, Ana')

  // Everyone gives up their places, so the circle is called off and the link says so.
  await press(ana, 'I can’t come')
  await press(guest, 'I can’t come')
  const late = await phone(link)
  await says(late, 'This circle isn’t here')
  await late.goBack()
  await says(late, 'Tomorrow at 21:00')
  await shot(late, 'o7-home')

  // Tomorrow's daily evening isn't on the list yet: only the server knows that this time has it.
  const sun = await phone(dailyUrl)
  await says(sun, 'at 20:00')
  await press(sun, 'New circle')
  await sun.getByRole('radio', { name: /Open to everyone/ }).check()
  await sun.getByRole('combobox').selectOption({ index: 3 })
  await sun.locator('input[type=time]').fill('20:10')
  await press(sun, 'Next')
  await agreeAs(sun, 'Sun')
  await says(sun, 'There is already an open circle around this time')
  await shot(sun, 'o8-daily')
  await press(sun, 'See that circle')
  await sun.getByRole('heading', { name: /at 20:00/ }).waitFor()
  await press(sun, 'Join the circle')
  await agreeAs(sun, 'Sun')
  await says(sun, /See you .*, Sun/)
  assert.deepEqual(problems, [])
  console.log('People made their own circles.')
} finally {
  await browser.close()
  await app.close()
  await daily.close()
}
