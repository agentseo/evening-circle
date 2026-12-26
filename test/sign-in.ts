import assert from 'node:assert/strict'
import { Accounts, type AccountsOptions, type Letter } from '../src/server/accounts.ts'

export const OWNER = 'owner@example.org'
/** Every letter the tests have sent, instead of a mail server. */
export const letters: Letter[] = []

export const testAccounts = (options: Partial<AccountsOptions> = {}): Promise<Accounts> =>
  Accounts.open({
    path: ':memory:',
    secret: 'a secret for the tests only, long enough',
    mail: async (letter) => void letters.push(letter),
    ownerEmail: OWNER,
    ...options,
  })

export const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })

export const askForCode = (base: string, email: string) =>
  post(`${base}/api/auth/email-otp/send-verification-otp`, { email, type: 'sign-in' })

export function codeFor(email: string): string {
  const code = /\d{6}/.exec(letters.findLast((l) => l.to === email.trim().toLowerCase())?.text ?? '')?.[0]
  assert.ok(code, `a code was sent to ${email}`)
  return code
}

/** The whole way in, as a browser goes. Returns the cookie. */
export async function signIn(base: string, email: string): Promise<string> {
  assert.equal((await askForCode(base, email)).status, 200)
  const answer = await post(`${base}/api/auth/sign-in/email-otp`, { email, otp: codeFor(email) })
  assert.equal(answer.status, 200)
  return answer.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')
}
