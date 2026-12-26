/** Who is offered the Android app on the first screen, and whether the file really comes. Pictures go to test-artifacts/. */
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, statSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { type BrowserContextOptions, chromium, devices } from 'playwright'
import { createApp } from '../../src/server/app.ts'
import { Store } from '../../src/server/store.ts'
import { openAccounts } from './people.ts'

const SHOTS = 'test-artifacts'
const GET = 'Get the Android app'
mkdirSync(SHOTS, { recursive: true })
const app = await createApp({ store: new Store(':memory:'), accounts: await openAccounts(), eveningAt: Date.now() + 3_600_000, daily: true })
await app.listen({ host: '127.0.0.1', port: 0 })
const url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}/`
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM })
const problems: string[] = []

async function visit(options: BrowserContextOptions, prepare?: () => void) {
  const page = await (await browser.newContext(options)).newPage()
  page.on('pageerror', (error) => problems.push(error.message))
  if (prepare) await page.addInitScript(prepare)
  await page.goto(url)
  await page.getByRole('button', { name: 'Join the circle' }).waitFor()
  return page
}

try {
  const android = await visit({ ...devices['Pixel 7'], viewport: { width: 360, height: 640 } })
  await android.screenshot({ path: `${SHOTS}/app-1-android.png` })
  const [file] = await Promise.all([android.waitForEvent('download'), android.getByRole('link', { name: GET }).click()])
  assert.equal(file.suggestedFilename(), 'evening-circle.apk')
  assert.equal(statSync(await file.path()).size, statSync('public/evening-circle.apk').size)
  const hint = android.getByText('Android will ask you to allow the install')
  await hint.waitFor()
  const box = await hint.boundingBox()
  assert.ok(box && box.y >= 0 && box.y + box.height <= 580, 'what to do next can be seen above the menu')
  await android.screenshot({ path: `${SHOTS}/app-2-android-after.png` })

  const computer = await visit({ viewport: { width: 1280, height: 800 } })
  await computer.screenshot({ path: `${SHOTS}/app-3-computer.png` })
  await computer.getByRole('button', { name: GET }).click()
  await computer.getByRole('img', { name: 'QR code that downloads the Android app' }).waitFor()
  await computer.screenshot({ path: `${SHOTS}/app-4-computer-code.png` })

  const iphone = await visit(devices['iPhone 15'])
  assert.equal(await iphone.getByText(GET).count(), 0, 'an iPhone is not offered an Android app')
  const inside = await visit(devices['Pixel 7'], () => Object.assign(globalThis, { Capacitor: { isNativePlatform: () => true } }))
  assert.equal(await inside.getByText(GET).count(), 0, 'the app does not offer itself')

  const answer = await fetch(`${url}evening-circle.apk`)
  assert.equal(answer.headers.get('content-type'), 'application/vnd.android.package-archive')
  assert.deepEqual(Buffer.from(await answer.arrayBuffer()), readFileSync('public/evening-circle.apk'))
  assert.deepEqual(problems, [])
  console.log('The Android app is offered where it can be used.')
} finally {
  await browser.close()
  await app.close()
}
