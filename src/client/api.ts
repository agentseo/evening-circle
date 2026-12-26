import type { CircleInfo } from '../shared/protocol.ts'
import type { Session } from './storage.ts'

export type BookingError = 'name' | 'full' | 'over' | 'busy' | 'network'

export async function nextCircle(): Promise<{ now: number; circle: CircleInfo | null }> {
  const response = await fetch('/api/circles/next', { cache: 'no-store' })
  if (!response.ok) throw new Error(`Unexpected status ${response.status}`)
  return response.json()
}

export async function book(circleId: string, name: string): Promise<{ key: string } | { error: BookingError }> {
  try {
    const response = await fetch(`/api/circles/${circleId}/bookings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, adult: true, agreed: true }),
    })
    if (response.status === 201) return response.json()
    if (response.status === 400) return { error: 'name' }
    if (response.status === 409) return { error: 'full' }
    if (response.status === 410) return { error: 'over' }
    if (response.status === 429) return { error: 'busy' }
  } catch {
    // Falls through to the network error.
  }
  return { error: 'network' }
}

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
    const response = await fetch('/api/bookings', { method: 'DELETE', headers: { authorization: `Bearer ${key}` } })
    return response.ok || response.status === 404 || response.status === 410
  } catch {
    return false
  }
}
