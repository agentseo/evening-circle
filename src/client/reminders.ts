import { useEffect, useSyncExternalStore } from 'react'
import type { MyAccount } from '../shared/account.ts'
import type { Listed } from '../shared/protocol.ts'
import { planReminders } from './native.ts'
import { slot } from './storage.ts'

/** Whose circles this very phone rings for. Whoever signs in here next is asked anew. */
const kept = slot<string>('circle.phoneReminders')
let ringsFor = kept.read()
const listeners = new Set<() => void>()

export function setPhoneReminders(accountId: string | null): void {
  if (accountId === ringsFor) return
  ringsFor = accountId
  kept.write(accountId)
  for (const listener of listeners) listener()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}
export const usePhoneReminders = (accountId: string | undefined) =>
  useSyncExternalStore(subscribe, () => accountId !== undefined && ringsFor === accountId)

/** Keeps what the phone will ring for in step with my places and my choices. */
export function usePlannedReminders(circles: Listed[] | null, account: MyAccount | null | undefined): void {
  const ringing = usePhoneReminders(account?.id)
  const mine = (circles ?? []).flatMap(({ id, kind, mine, startsAt }) =>
    kind === 'evening' && mine === 'going' && startsAt !== null ? [{ id, startsAt }] : [],
  )
  const minutes = [...(account?.reminders.hour ? [60] : []), ...(account?.reminders.soon ? [5] : [])]
  // Not known yet, who this is or where they are going: what has been planned stays.
  const unknown = account === undefined || (ringing && circles === null)
  const plan = unknown ? null : JSON.stringify(ringing ? { mine, minutes } : { mine: [], minutes: [] })
  useEffect(() => {
    if (plan === null) return
    const { mine, minutes } = JSON.parse(plan) as { mine: { id: string; startsAt: number }[]; minutes: number[] }
    void planReminders(mine, minutes)
  }, [plan])
  useEffect(() => {
    if (account === null) setPhoneReminders(null)
  }, [account])
}
