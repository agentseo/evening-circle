import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { createApp } from './app.ts'
import { Store } from './store.ts'
import { LiveKitVoice, type Voice } from './voice.ts'

const dataDir = process.env.DATA_DIR ?? 'data'
mkdirSync(dataDir, { recursive: true })

const app = await createApp({
  store: new Store(join(dataDir, 'circle.db')),
  eveningAt: eveningAt(process.env.CIRCLE_AT),
  voice: voice(),
})

const address = await app.listen({
  host: process.env.HOST ?? '127.0.0.1',
  port: Number(process.env.PORT ?? 4300),
})
console.log(`Evening Circle is on ${address}`)

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => void app.close().then(() => process.exit(0)))
}

function voice(): Voice | null {
  const { LIVEKIT_URL: url, LIVEKIT_API_KEY: key, LIVEKIT_API_SECRET: secret } = process.env
  if (url && key && secret) return new LiveKitVoice(url, key, secret)
  if (url || key || secret) throw new Error('Voice needs all of LIVEKIT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET')
  console.warn('No voice service is configured: the circle runs on written moments alone')
  return null
}

/** CIRCLE_AT is an ISO time with an offset, for example 2026-12-26T23:00:00+07:00. */
function eveningAt(value: string | undefined): number | null {
  if (!value) return null
  const at = Date.parse(value)
  if (Number.isNaN(at) || !/(?:Z|[+-]\d\d:\d\d)$/.test(value)) {
    throw new Error(`CIRCLE_AT must be an ISO time with an offset, got "${value}"`)
  }
  return at
}
