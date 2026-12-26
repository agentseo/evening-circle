import type { CircleInfo } from '../shared/protocol.ts'
import { asMe, loadAccount } from './account.ts'
import type { Session } from './storage.ts'

export type BookingError = 'name' | 'full' | 'over' | 'busy' | 'network' | 'sign-in' | 'blocked' | 'removed' | 'crowded'

export async function nextCircle(): Promise<{ now: number; circle: CircleInfo | null }> {
  const response = await fetch('/api/circles/next', { cache: 'no-store' })
  if (!response.ok) throw new Error(`Unexpected status ${response.status}`)
  return response.json()
}

async function claim<T>(path: string, name: string): Promise<T | { error: BookingError }> {
  try {
    const response = await fetch(path, {
      method: 'POST',
      headers: { ...asMe(), 'content-type': 'application/json' },
      body: JSON.stringify({ name, adult: true, agreed: true }),
    })
    if (response.status === 201) return await response.json()
    if (response.status === 400) return { error: 'name' }
    if (response.status === 401) return { error: 'sign-in' }
    if (response.status === 403) {
      const { error } = (await response.json()) as { error: string }
      if (error === 'blocked' || error === 'removed') return { error }
    }
    if (response.status === 409) return { error: 'full' }
    if (response.status === 410) return { error: 'over' }
    if (response.status === 429) return { error: 'busy' }
    if (response.status === 503) return { error: 'crowded' }
  } catch {
    // Falls through to the network error.
  }
  return { error: 'network' }
}

export const book = (circleId: string, name: string) => claim<{ key: string }>(`/api/circles/${circleId}/bookings`, name)

/** A practice circle for one, open without an account. */
export const practice = (name: string) => claim<{ circleId: string; key: string }>('/api/practice', name)

/** Null when the circle isn't ready to hear us or be heard. */
export async function voicePass({ circleId, key }: Session): Promise<{ url: string; token: string } | null> {
  const response = await fetch(`/api/circles/${circleId}/voice-token`, {
    method: 'POST',
    headers: { authorization: `Bearer ${key}` },
  })
  return response.ok ? response.json() : null
}

export async function cancelBooking(key: string): Promise<boolean> {
  try {
    const response = await fetch('/api/bookings', { method: 'DELETE', headers: { ...asMe(), authorization: `Bearer ${key}` } })
    // Somebody else is signed in by now, and this place isn't theirs to cancel.
    if (response.status === 401) void loadAccount()
    // 403: the place was taken away, so there is nothing left to cancel.
    return response.ok || [403, 404, 410].includes(response.status)
  } catch {
    return false
  }
}
