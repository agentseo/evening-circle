/**
 * What the first screen offers whom: the Android app, the film, signing in, a try without an account.
 * FILM=path/to/film.mp4 plays a real one; open Chromium builds know VP9 but not H.264. Pictures go to test-artifacts/.
 */
import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join as pathTo } from 'node:path'
import { type BrowserContextOptions, chromium, devices } from 'playwright'
import { createApp } from '../../src/server/app.ts'
import { Store } from '../../src/server/store.ts'
import { addressOf, join, openAccounts } from './people.ts'

const SHOTS = 'test-artifacts'
const GET = 'Get the Android app'
mkdirSync(SHOTS, { recursive: true })
const mediaDir = mkdtempSync(pathTo(tmpdir(), 'circle-media-'))
const film = pathTo(mediaDir, 'about.mp4')
if (process.env.FILM) copyFileSync(process.env.FILM, film)
else writeFileSync(film, 'not a real film')
const app = await createApp({ store: new Store(':memory:'), accounts: await openAccounts(), eveningAt: Date.now() + 3_600_000, daily: true, mediaDir })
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

  await android.getByRole('button', { name: 'Watch the video' }).click()
  await android.getByRole('heading', { name: 'What is Evening Circle?' }).waitFor()
  if (process.env.FILM) await android.waitForFunction(() => (document.querySelector('video')?.currentTime ?? 0) > 2)
  await android.screenshot({ path: `${SHOTS}/app-5-film.png` })
  const src = await android.locator('video').getAttribute('src')
  const part = await fetch(new URL(src ?? '', url), { headers: { range: 'bytes=0-3' } })
  assert.equal(part.status, 206, 'an iPhone plays only what can be asked for in parts')
  await android.getByRole('button', { name: 'Back' }).click()

  await android.getByText('Try it now, 3 minutes').waitFor()
  await android.getByRole('button', { name: 'Sign in' }).click()
  await android.getByLabel('Your email address').waitFor()
  await android.screenshot({ path: `${SHOTS}/app-6-sign-in.png` })
  await android.goto(url)

  // Whoever has an account knows what this is.
  await join(android, addressOf('Ana'))
  await android.goto(url)
  await android.getByRole('button', { name: 'Join the circle' }).waitFor()
  for (const name of ['Sign in', 'Watch the video', 'Try it now, 3 minutes']) {
    assert.equal(await android.getByRole('button', { name }).count(), 0, `“${name}” is for guests`)
  }
  await android.screenshot({ path: `${SHOTS}/app-7-member.png` })

  // Without a film there is nothing to watch.
  rmSync(film)
  const later = await visit({ viewport: { width: 360, height: 640 } })
  assert.equal(await later.getByText('Watch the video').count(), 0)

  const answer = await fetch(`${url}evening-circle.apk`)
  assert.equal(answer.headers.get('content-type'), 'application/vnd.android.package-archive')
  assert.deepEqual(Buffer.from(await answer.arrayBuffer()), readFileSync('public/evening-circle.apk'))
  assert.deepEqual(problems, [])
  console.log('The first screen offers everyone what they need.')
} finally {
  await browser.close()
  await app.close()
  rmSync(mediaDir, { recursive: true })
}
