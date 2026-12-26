import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Accounts } from './accounts.ts'
import { createApp } from './app.ts'
import { type Mail, createMail } from './mail.ts'
import { Store } from './store.ts'
import { LiveKitVoice, type Voice } from './voice.ts'

// Addresses and names are nobody else's business on this machine.
process.umask(0o077)
const dataDir = process.env.DATA_DIR ?? 'data'
mkdirSync(dataDir, { recursive: true })
const mediaDir = resolve(dataDir, 'media')
mkdirSync(mediaDir, { recursive: true })

const publicUrl = process.env.PUBLIC_URL || null
const accounts = await Accounts.open({
  path: join(dataDir, 'accounts.db'),
  secret: sessionSecret(join(dataDir, 'session-secret')),
  ...mail(),
  google: google(),
  publicUrl,
})

const app = await createApp({
  store: new Store(join(dataDir, 'circle.db')),
  ...evening(process.env.CIRCLE_AT),
  voice: voice(),
  accounts,
  publicUrl,
  mediaDir,
})

const address = await app.listen({
  host: process.env.HOST ?? '127.0.0.1',
  port: Number(process.env.PORT ?? 4300),
})
console.log(`Evening Circle is on ${address}`)

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => void app.close().then(() => {
    accounts.dispose()
    process.exit(0)
  }))
}

/** Signs people in and names them. Made once: with another one everybody would be a stranger. */
function sessionSecret(path: string): string {
  if (!existsSync(path)) writeFileSync(path, randomBytes(32).toString('base64url'), { mode: 0o600, flag: 'wx' })
  const secret = readFileSync(path, 'utf8').trim()
  if (secret.length < 32) throw new Error(`${path} is damaged`)
  return secret
}

function mail(): { mail: Mail | null; ownerEmail: string | null } {
  const { MAIL_HOST: host, MAIL_USER: user, MAIL_PASSWORD: password, OWNER_EMAIL: ownerEmail } = process.env
  if (host && user && password && ownerEmail) return { mail: createMail({ host, user, password }), ownerEmail }
  if (user || password || ownerEmail) throw new Error('Mail needs all of MAIL_HOST, MAIL_USER, MAIL_PASSWORD and OWNER_EMAIL')
  console.warn('No mail service is configured: nobody can sign in, and only a practice for one is open')
  return { mail: null, ownerEmail: null }
}

/** Optional: without it people sign in with a code from an email. */
function google(): { clientId: string; clientSecret: string } | null {
  const { GOOGLE_CLIENT_ID: clientId, GOOGLE_CLIENT_SECRET: clientSecret } = process.env
  if (clientId && clientSecret) return { clientId, clientSecret }
  if (clientId || clientSecret) throw new Error('Google needs both GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET')
  return null
}

function voice(): Voice | null {
  const { LIVEKIT_URL: url, LIVEKIT_API_KEY: key, LIVEKIT_API_SECRET: secret } = process.env
  if (url && key && secret) return new LiveKitVoice(url, key, secret)
  if (url || key || secret) throw new Error('Voice needs all of LIVEKIT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET')
  console.warn('No voice service is configured: the circle runs on written moments alone')
  return null
}

/** CIRCLE_AT is a time with an offset: 23:00+07:00 for every day, 2026-12-26T23:00:00+07:00 for one evening. */
function evening(value: string | undefined): { eveningAt: number | null; daily: boolean } {
  if (!value) return { eveningAt: null, daily: false }
  const daily = /^\d\d:\d\d(?:Z|[+-]\d\d:\d\d)$/.test(value)
  const at = Date.parse(daily ? `2026-01-01T${value}` : value)
  if (Number.isNaN(at) || !/(?:Z|[+-]\d\d:\d\d)$/.test(value)) {
    throw new Error(`CIRCLE_AT must be a time with an offset, such as 23:00+07:00 or 2026-12-26T23:00:00+07:00, got "${value}"`)
  }
  return { eveningAt: at, daily }
}
