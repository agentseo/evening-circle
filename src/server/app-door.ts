import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

/** The way back must be short: from the browser to the app on the same phone. */
const WAIT_MS = 2 * 60_000
const MARK = 'circle.app'
const MARK_PATH = '/api/auth/callback/google'
const APP = 'ru.agentseo.circle'

/** SHA-256 in base64url. */
export const CHALLENGE = '^[A-Za-z0-9_-]{43}$'

interface Waiting {
  challenge: string
  cookies: string[]
  timer: NodeJS.Timeout
}

/**
 * Google refuses to open inside an app, so the app sends the person to the phone's browser and gets them back by a link.
 * The link carries a code, not the session: it works once, for two minutes, and only for the app that began,
 * because only that app knows the secret whose hash came along at the start.
 */
export class AppDoor {
  #waiting = new Map<string, Waiting>()
  #giveUp: (cookies: string[]) => void

  /** `giveUp` ends a session nobody came for. */
  constructor(giveUp: (cookies: string[]) => void) {
    this.#giveUp = giveUp
  }

  /** The code for the link. */
  leave(challenge: string, cookies: string[]): string {
    const code = randomBytes(32).toString('base64url')
    const timer = setTimeout(() => {
      this.#waiting.delete(code)
      this.#giveUp(cookies)
    }, WAIT_MS)
    timer.unref()
    this.#waiting.set(code, { challenge, cookies, timer })
    return code
  }

  /** The cookies of the session, or null. A wrong secret uses the code up too. */
  collect(code: string, secret: string): string[] | null {
    const waiting = this.#waiting.get(code)
    if (!waiting) return null
    this.#waiting.delete(code)
    clearTimeout(waiting.timer)
    const given = createHash('sha256').update(secret).digest()
    if (timingSafeEqual(given, Buffer.from(waiting.challenge, 'base64url'))) return waiting.cookies
    this.#giveUp(waiting.cookies)
    return null
  }
}

/** Marks this one visit to Google as the app's. Tied to its state, so a visit given up never touches the next one. */
export const markOf = (state: string, challenge: string, secure: boolean) =>
  `${MARK}=${state}.${challenge}; Path=${MARK_PATH}; Max-Age=600; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`

/** Looks for the mark of exactly this visit: a neighbouring subdomain may have left a cookie with the same name. */
export function challengeIn(cookie: string, state: string | null): string | null {
  if (!state) return null
  const mark = `${MARK}=${state}.`
  const challenge = cookie.split(/;\s*/).find((c) => c.startsWith(mark))?.slice(mark.length)
  return challenge && new RegExp(CHALLENGE).test(challenge) ? challenge : null
}

/**
 * The last page in the browser. It opens the app by itself, and the button is there for browsers that wait for a tap.
 * The link names our app, so no other one can take it.
 */
export function backToApp(result: { code: string } | { error: 'google' | 'slow-down' }): string {
  const link = `intent://signin?${new URLSearchParams(result)}#Intent;scheme=${APP};package=${APP};end`.replaceAll('&', '&amp;')
  const text = 'code' in result ? 'You’re almost in.' : 'Google didn’t let you in.'
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<meta http-equiv="refresh" content="0;url=${link}">
<title>Evening Circle</title>
<style>
body { margin: 0; min-height: 100vh; display: grid; place-content: center; justify-items: center; gap: 24px; background: #060b0c; color: #e9ece8; font: 20px/1.4 sans-serif; text-align: center }
p { margin: 0 }
a { padding: 16px 28px; border-radius: 999px; background: #ffbe78; color: #1a1006; text-decoration: none }
</style>
<p>${text}</p>
<a href="${link}">Back to Evening Circle</a>
</html>`
}
