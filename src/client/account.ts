import { useEffect, useSyncExternalStore } from 'react'
import { ACCOUNT_HEADER, type MeResponse, type MyAccount, type OwnerView, type ReminderChoice } from '../shared/account.ts'
import { openInBrowser } from './native.ts'

interface State {
  /** Undefined: not known yet, which is not the same as a guest (null). */
  account: MyAccount | null | undefined
  canSignIn: boolean
  google: boolean
  film: string | null
  /** The first question about the account got no answer. */
  failed: boolean
}

export type SignInError = 'email' | 'code' | 'spent' | 'slow-down' | 'mail' | 'network' | 'google'

let state: State = { account: undefined, canSignIn: false, google: false, film: null, failed: false }
const listeners = new Set<() => void>()
/** An answer to an older question must not bring back an account that has since left. */
let asked = 0

function publish(next: Partial<State>): void {
  state = { ...state, ...next }
  for (const listener of listeners) listener()
}

/** Tells the server whom this page takes for the signed-in person, so it never acts for someone else. A guest is nobody. */
export const asMe = (): Record<string, string> =>
  state.account === undefined ? {} : { [ACCOUNT_HEADER]: state.account?.id ?? '' }

/** Null when the server could not be reached. */
async function call(path: string, method = 'GET', body?: unknown): Promise<Response | null> {
  const headers = { ...(path !== '/api/me' || method !== 'GET' ? asMe() : {}), ...(body !== undefined && { 'content-type': 'application/json' }) }
  try {
    return await fetch(path, {
      method,
      cache: 'no-store',
      signal: AbortSignal.timeout(20_000),
      headers,
      ...(body !== undefined && { body: JSON.stringify(body) }),
    })
  } catch {
    return null
  }
}

/** False when the server did not answer. What was known before stays. */
export async function loadAccount(): Promise<boolean> {
  const mine = ++asked
  if (state.failed) publish({ failed: false })
  const response = await call('/api/me')
  const me = response?.ok ? ((await response.json().catch(() => null)) as MeResponse | null) : null
  if (mine !== asked) return me !== null
  if (me) publish({ account: me.account, canSignIn: me.canSignIn, google: me.google, film: me.film })
  else if (state.account === undefined) publish({ failed: true })
  return me !== null
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export function useAccount(): State {
  useEffect(() => {
    if (state.account === undefined) void loadAccount()
  }, [])
  return useSyncExternalStore(subscribe, () => state)
}

export async function sendCode(email: string): Promise<SignInError | null> {
  const response = await call('/api/auth/email-otp/send-verification-otp', 'POST', { email, type: 'sign-in' })
  if (response?.ok) return null
  if (response?.status === 400) return 'email'
  if (response?.status === 429) return 'slow-down'
  if (response?.status === 503) return 'mail'
  return 'network'
}

export async function signIn(email: string, code: string): Promise<SignInError | null> {
  const response = await call('/api/auth/sign-in/email-otp', 'POST', { email, otp: code })
  if (response?.ok) {
    // A visit to Google still open in the browser must not change who this is.
    takeSecret()
    return (await loadAccount()) ? null : 'network'
  }
  if (response?.status === 400) return 'code'
  // Three wrong tries use a code up.
  if (response?.status === 403) return 'spent'
  if (response?.status === 429) return 'slow-down'
  return 'network'
}

/** Leaves for Google. It comes back to the first screen. */
export async function goToGoogle(onLeave?: () => void): Promise<SignInError | null> {
  const response = await call('/api/auth/google', 'POST', {})
  const { url } = ((await response?.json().catch(() => null)) ?? {}) as { url?: string }
  if (response?.status === 429) return 'slow-down'
  if (!response?.ok || !url) return response ? 'google' : 'network'
  onLeave?.()
  location.assign(url)
  return null
}

const SECRET = 'circle.google'
const SECRET_MS = 15 * 60_000
const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')

/** What this app began its visit to Google with. It works once. */
function takeSecret(): string | null {
  try {
    const { secret, at } = JSON.parse(localStorage.getItem(SECRET) ?? '{}') as { secret?: string; at?: number }
    localStorage.removeItem(SECRET)
    return secret && at && Date.now() - at < SECRET_MS ? secret : null
  } catch {
    return null
  }
}

/** From the Android app: Google opens in the phone's browser, and a link brings the person back. See src/server/app-door.ts. */
export async function goToGoogleFromApp(): Promise<SignInError | null> {
  try {
    const secret = base64url(crypto.getRandomValues(new Uint8Array(32)))
    const challenge = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret))))
    // Android may drop the app while the browser is open, so it is kept on the phone.
    localStorage.setItem(SECRET, JSON.stringify({ secret, at: Date.now() }))
    return (await openInBrowser(`${location.origin}/api/auth/google/app?challenge=${challenge}`)) ? null : 'google'
  } catch {
    return 'google'
  }
}

/** The link has come back. Null when it is not for us, or all went well. */
export async function backFromGoogle(link: URL): Promise<SignInError | null> {
  if (!link.href.startsWith('ru.agentseo.circle://signin?')) return null
  const secret = takeSecret()
  // An old link, or somebody else's.
  if (!secret) return null
  const code = link.searchParams.get('code')
  if (!code) return link.searchParams.get('error') === 'slow-down' ? 'slow-down' : 'google'
  const response = await call('/api/auth/google/app', 'POST', { code, secret })
  if (response?.ok) return (await loadAccount()) ? null : 'network'
  return response ? (response.status === 429 ? 'slow-down' : 'google') : 'network'
}

export async function setReminders(change: Partial<ReminderChoice>): Promise<boolean> {
  // An answer to what was asked before this change would bring the old choice back.
  const mine = ++asked
  const response = await call('/api/me/reminders', 'POST', change)
  const reminders = response?.ok ? ((await response.json().catch(() => null)) as ReminderChoice | null) : null
  if (reminders && mine === asked && state.account) publish({ account: { ...state.account, reminders } })
  // Something newer is on its way, or the account has gone: ask how things stand now.
  else if (reminders || response?.status === 401) void loadAccount()
  return reminders !== null
}

function leftBehind(): void {
  asked += 1
  publish({ account: null })
}

export async function signOut(): Promise<boolean> {
  const response = await call('/api/auth/sign-out', 'POST', {})
  if (response?.status === 401) void loadAccount()
  if (!response?.ok) return false
  leftBehind()
  return true
}

/** `gone` runs before anyone hears that there is no account any more. */
export async function deleteAccount(gone: () => void): Promise<boolean> {
  const response = await call('/api/me', 'DELETE')
  if (response?.status === 401) void loadAccount()
  if (response?.status !== 204) return false
  gone()
  leftBehind()
  return true
}

if (typeof window !== 'undefined') {
  // Someone may have signed in or out in another tab of this browser.
  // While the first question is still open, it is asked again: its answer may already be old.
  const again = () => (state.account !== undefined || asked > 0) && void loadAccount()
  window.addEventListener('storage', (event) => event.key === 'circle.diaryOf' && again())
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && again())
}

export async function ownerView(): Promise<OwnerView | null> {
  const response = await call('/api/owner')
  return response?.ok ? response.json().catch(() => null) : null
}

export async function judge(eventId: string, verdict: 'upheld' | 'dismissed'): Promise<boolean> {
  const response = await call(`/api/owner/events/${encodeURIComponent(eventId)}`, 'POST', { verdict })
  return response?.ok ?? false
}

export async function changeStanding(id: string, change: { blocked?: boolean; host?: boolean }): Promise<boolean> {
  const response = await call(`/api/owner/accounts/${encodeURIComponent(id)}`, 'POST', change)
  return response?.ok ?? false
}
