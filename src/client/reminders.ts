import { useEffect, useSyncExternalStore } from 'react'
import type { ReminderChoice } from '../shared/account.ts'
import type { Listed } from '../shared/protocol.ts'
import { planReminders } from './native.ts'
import { slot } from './storage.ts'

/** Whether this very phone rings. Another phone of the same person may be silent. */
const kept = slot<true>('circle.phoneReminders')
let on = kept.read() === true
const listeners = new Set<() => void>()

export function setPhoneReminders(next: boolean): void {
  on = next
  kept.write(next || null)
  for (const listener of listeners) listener()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}
export const usePhoneReminders = () => useSyncExternalStore(subscribe, () => on)

/** Keeps what the phone will ring for in step with my places and my choices. */
export function usePlannedReminders(circles: Listed[] | null, choice: ReminderChoice | undefined): void {
  const ringing = usePhoneReminders()
  const mine = (circles ?? []).flatMap(({ id, kind, mine, startsAt }) =>
    kind === 'evening' && mine === 'going' && startsAt !== null ? [{ id, startsAt }] : [],
  )
  const minutes = [...(choice?.hour ? [60] : []), ...(choice?.soon ? [5] : [])]
  const plan = circles && choice ? JSON.stringify(ringing ? { mine, minutes } : { mine: [], minutes }) : null
  useEffect(() => {
    if (plan === null) return
    const { mine, minutes } = JSON.parse(plan) as { mine: { id: string; startsAt: number }[]; minutes: number[] }
    void planReminders(mine, minutes)
  }, [plan])
}
