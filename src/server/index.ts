import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { createApp } from './app.ts'
import { Store } from './store.ts'

const dataDir = process.env.DATA_DIR ?? 'data'
mkdirSync(dataDir, { recursive: true })

const app = await createApp({
  store: new Store(join(dataDir, 'circle.db')),
  eveningAt: eveningAt(process.env.CIRCLE_AT),
})

const address = await app.listen({
  host: process.env.HOST ?? '127.0.0.1',
  port: Number(process.env.PORT ?? 4300),
})
console.log(`Evening Circle is on ${address}`)

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => void app.close().then(() => process.exit(0)))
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
