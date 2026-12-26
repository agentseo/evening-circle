/**
 * Two people pass one microphone through a real voice server. Takes about two and a half minutes.
 * Needs LIVEKIT_SERVER, the path to a `livekit-server` binary, and starts it with its public test keys.
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { resolve } from 'node:path'
import { type Page, chromium } from 'playwright'
import { createApp } from '../../src/server/app.ts'
import { Store } from '../../src/server/store.ts'
import { LiveKitVoice } from '../../src/server/voice.ts'
import { DURATIONS } from '../../src/shared/phase.ts'
import { addressOf, join, openAccounts } from './people.ts'

const SHOTS = 'test-artifacts'
const LIVEKIT = 'http://127.0.0.1:7880'
mkdirSync(SHOTS, { recursive: true })
const binary = process.env.LIVEKIT_SERVER
assert.ok(binary, 'Set LIVEKIT_SERVER to the path of a livekit-server binary')

/** Six seconds of something like a voice, then a long silence. */
function forgottenMicrophone(): string {
  const rate = 48_000
  const samples = new Int16Array(rate * 90)
  for (let i = 0; i < rate * 6; i++) {
    const t = i / rate
    const syllable = Math.max(0, Math.sin(2 * Math.PI * 3 * t))
    let wave = 0
    for (let k = 1; k <= 12; k++) wave += Math.sin(2 * Math.PI * (140 + 15 * Math.sin(5 * t)) * k * t) / k
    samples[i] = wave * syllable * 9_000
  }
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + samples.byteLength, 4)
  header.write('WAVEfmt ', 8)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(rate, 24)
  header.writeUInt32LE(rate * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(samples.byteLength, 40)
  const path = resolve(SHOTS, 'forgotten.wav')
  writeFileSync(path, Buffer.concat([header, Buffer.from(samples.buffer)]))
  return path
}

const answers = () => fetch(LIVEKIT).then((r) => r.ok, () => false)
assert.equal(await answers(), false, 'Another voice server is already running')
const livekit = spawn(binary, ['--dev', '--bind', '127.0.0.1'], { stdio: 'ignore' })
for (let i = 0; ; i++) {
  if (await answers()) break
  assert.ok(i < 50, 'The voice server did not start')
  await new Promise((r) => setTimeout(r, 200))
}
const app = await createApp({
  store: new Store(':memory:'),
  accounts: await openAccounts(),
  eveningAt: null,
  voice: new LiveKitVoice('ws://127.0.0.1:7880', 'devkey', 'secret'),
})
await app.listen({ host: '127.0.0.1', port: 0 })
const url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}/`
const problems: string[] = []

const media = ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream']
const browsers = await Promise.all(
  [[...media, `--use-file-for-fake-audio-capture=${forgottenMicrophone()}%noloop`], media].map((args) =>
    chromium.launch({ executablePath: process.env.CHROMIUM, args }),
  ),
)

/** The highest the line of the voice gets within a second. */
const tallestBar = (page: Page) =>
  page.locator('.wave').evaluate(async (wave) => {
    let top = 0
    for (let i = 0; i < 20; i++) {
      for (const bar of wave.children) top = Math.max(top, new DOMMatrix(getComputedStyle(bar).transform).d)
      await new Promise((done) => setTimeout(done, 50))
    }
    return top
  })

async function person(name: string, index: number): Promise<Page> {
  const context = await browsers[index]?.newContext({ viewport: { width: 360, height: 640 }, deviceScaleFactor: 2 })
  assert.ok(context)
  await context.addInitScript(() => {
    const peers: RTCPeerConnection[] = []
    const sockets: WebSocket[] = []
    Object.assign(window, { peers, sockets })
    window.WebSocket = class extends WebSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols)
        if (String(url).includes('/ws/')) sockets.push(this)
      }
    }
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
  await join(page, addressOf(name))
  await page.getByLabel('Your name').fill(name)
  await page.getByLabel('I am 18 or older').check()
  await page.getByRole('button', { name: 'I agree, count me in' }).click()
  await says(page, 'Is your day done?')
  return page
}

async function says(page: Page, text: string | RegExp, timeout = 6_000) {
  await page.getByText(text).first().waitFor({ state: 'visible', timeout })
}

async function light(page: Page) {
  await page.locator('.hold').hover()
  await page.mouse.down()
  await page.waitForTimeout(2_200)
  await page.mouse.up()
}

/** How much sound has reached this browser so far. */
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
const putDown = (page: Page) => page.getByRole('button', { name: 'Put the microphone down' })

try {
  const ana = await person('Ana', 0)
  const niran = await person('Niran', 1)
  await light(ana)
  await light(niran)
  await says(ana, 'Good moments from today', 45_000)
  const began = Date.now()
  await take(ana).waitFor()
  await ana.screenshot({ path: `${SHOTS}/v1-free-ana.png` })

  // Niran asks for the microphone and at once goes to say good night: nobody may be heard from there.
  await niran.getByRole('button', { name: 'Say good night' }).evaluate((goodNight: HTMLButtonElement) => {
    for (const button of document.querySelectorAll('button')) if (button.textContent === 'Take the microphone') button.click()
    goodNight.click()
  })
  await says(niran, 'Time for bed')
  assert.equal(await hearsWithin(ana, 3_000), false, 'the farewell is silent')
  await take(ana).waitFor()
  await niran.getByRole('button', { name: 'Stay a little longer' }).click()

  await take(ana).click()
  await says(ana, 'Everyone can hear you.')
  await says(niran, 'Ana is speaking')
  assert.equal(await take(niran).count(), 0, 'there is one microphone')
  assert.ok(await hearsWithin(niran, 4_000), 'Niran hears Ana')
  assert.ok((await tallestBar(ana)) > 0.3, 'Ana sees her own voice')
  assert.equal(await niran.locator('.wave').count(), 0, 'the line is for whoever speaks')
  await ana.screenshot({ path: `${SHOTS}/v2-speaking-ana.png` })
  await niran.screenshot({ path: `${SHOTS}/v2-listening-niran.png` })

  await niran.getByPlaceholder('A good moment from my day…').fill('Rain on a tin roof.')
  await niran.getByRole('button', { name: 'Share' }).click()
  await ana.waitForTimeout(1_000)
  assert.equal(await ana.getByText('Rain on a tin roof.').count(), 0, 'written moments wait for the speaker')

  await says(ana, 'Are you still speaking?', 30_000)
  assert.ok((await tallestBar(ana)) < 0.15, 'silence looks like silence')
  await ana.screenshot({ path: `${SHOTS}/v3-still-there-ana.png` })
  const [stay, down] = await Promise.all([
    ana.getByRole('button', { name: 'I’m still speaking' }).boundingBox(),
    putDown(ana).boundingBox(),
  ])
  assert.ok(stay && down && stay.y + stay.height <= down.y && down.y + down.height <= 640, 'both buttons can be pressed')
  await take(niran).waitFor({ timeout: 14_000 })
  await says(ana, 'Rain on a tin roof.')

  await take(niran).click()
  await says(ana, 'Niran is speaking')
  assert.ok(await hearsWithin(ana, 5_000), 'Ana hears Niran')
  await niran.reload()
  await take(ana).waitFor({ timeout: 8_000 })

  await ana.getByRole('button', { name: 'Niran' }).click()
  await ana.getByRole('button', { name: 'Hide this person' }).click()
  await take(niran).click({ timeout: 8_000 })
  await says(niran, 'Everyone can hear you.')
  assert.equal(await hearsWithin(ana, 4_000), false, 'a hidden person is not heard')

  // The planned end passes while Niran speaks: the circle waits for them.
  await says(niran, 'Everyone can hear you.')
  await niran.waitForTimeout(began + DURATIONS.practice.circle + 4_000 - Date.now())
  assert.equal(await niran.getByText('Time for bed').count(), 0)
  // The connection breaks at the very moment they let go. The circle must still get the microphone back.
  await niran.evaluate(() => {
    for (const socket of (window as unknown as { sockets: WebSocket[] }).sockets) socket.close()
  })
  await putDown(niran).click()
  await says(niran, 'Time for bed')
  await says(ana, 'Time for bed')

  assert.deepEqual(problems, [])
  console.log('The microphone went round the circle.')
} catch (error) {
  await Promise.all(
    browsers.flatMap((b, i) => b.contexts().flatMap((c) => c.pages().map((p) => p.screenshot({ path: `${SHOTS}/v-failed-${i}.png` })))),
  )
  console.error(problems)
  throw error
} finally {
  await Promise.all(browsers.map((browser) => browser.close()))
  await app.close()
  // A polite signal would keep it running until the rooms are empty.
  livekit.kill('SIGKILL')
}
