import type { Listed } from '../shared/protocol.ts'
import { asMe, loadAccount } from './account.ts'
import type { Session } from './storage.ts'

export type BookingError =
  | 'name' | 'full' | 'over' | 'busy' | 'network' | 'sign-in' | 'blocked' | 'removed' | 'crowded' | 'time' | 'taken' | 'enough'

export interface Refusal {
  error: BookingError
  /** The open circle that already has this time. */
  circleId?: string
}

/** Throws when the server can't be reached. */
export async function listCircles(): Promise<{ now: number; circles: Listed[] }> {
  const response = await fetch('/api/circles', { cache: 'no-store', headers: asMe() })
  if (!response.ok) throw new Error(`Unexpected status ${response.status}`)
  return response.json()
}

/** Null when there is no such circle any more. Throws when the server can't be reached. */
export async function lookAt(circleId: string): Promise<{ now: number; circle: Listed; by: string | null } | null> {
  const response = await fetch(`/api/circles/${circleId}`, { cache: 'no-store', headers: asMe() })
  if (response.status === 404) return null
  if (!response.ok) throw new Error(`Unexpected status ${response.status}`)
  return response.json()
}

const REFUSALS: Record<number, BookingError> = { 400: 'name', 401: 'sign-in', 404: 'over', 409: 'full', 410: 'over', 429: 'busy', 503: 'crowded' }
const REASONS = ['blocked', 'removed', 'time', 'taken', 'enough'] as const

async function claim<T>(path: string, body: object): Promise<T | Refusal> {
  try {
    const response = await fetch(path, {
      method: 'POST',
      headers: { ...asMe(), 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (response.status === 201) return await response.json()
    const { error, circleId } = (await response.json().catch(() => ({}))) as { error?: string; circleId?: string }
    return { circleId, error: REASONS.find((reason) => reason === error) ?? REFUSALS[response.status] ?? 'network' }
  } catch {
    return { error: 'network' }
  }
}

const agreed = (name: string) => ({ name, adult: true, agreed: true })
type Place = { circleId: string; key: string }

export const book = (circleId: string, name: string) => claim<{ key: string }>(`/api/circles/${circleId}/bookings`, agreed(name))

/** Back to a place I already have. */
export const enterAgain = (circleId: string) => claim<{ key: string }>(`/api/circles/${circleId}/enter`, {})

export const makeCircle = (startsAt: number, open: boolean, name: string) =>
  claim<Place>('/api/circles', { startsAt, open, ...agreed(name) })

/** A practice circle for one, open without an account. */
export const practice = (name: string) => claim<Place>('/api/practice', agreed(name))

/** Null when the circle isn't ready to hear us or be heard. */
export async function voicePass({ circleId, key }: Session): Promise<{ url: string; token: string } | null> {
  const response = await fetch(`/api/circles/${circleId}/voice-token`, {
    method: 'POST',
    headers: { authorization: `Bearer ${key}` },
  })
  return response.ok ? response.json() : null
}

/** 'gone' when there was nothing left to cancel. */
export async function cancelBooking(key: string): Promise<'cancelled' | 'gone' | 'failed'> {
  try {
    const response = await fetch('/api/bookings', { method: 'DELETE', headers: { ...asMe(), authorization: `Bearer ${key}` } })
    // Somebody else is signed in by now, and this place isn't theirs to cancel.
    if (response.status === 401) void loadAccount()
    if (response.ok) return 'cancelled'
    // 403: the place was taken away.
    return [403, 404, 410].includes(response.status) ? 'gone' : 'failed'
  } catch {
    return 'failed'
  }
}
