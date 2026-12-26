import { useState } from 'react'
import type { MyAccount, ReminderChoice } from '../shared/account.ts'
import { setReminders } from './account.ts'
import { allowReminders, isApp } from './native.ts'
import { setPhoneReminders, usePhoneReminders } from './reminders.ts'
import { words } from './words.ts'

/** Nobody is written to, and nothing rings, until it is turned on here. */
export function Reminders({ account, settings = false }: { account: MyAccount; settings?: boolean }) {
  const phone = usePhoneReminders(account.id)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const { email, hour, soon } = account.reminders
  const text = words.reminders

  const act = async (work: () => Promise<string | null>) => {
    setBusy(true)
    setProblem(await work())
    setBusy(false)
  }
  const choose = (change: Partial<ReminderChoice>) => act(async () => ((await setReminders(change)) ? null : words.you.failed))
  const ring = (on: boolean) =>
    act(async () => {
      if (on && !(await allowReminders())) return text.refused
      setPhoneReminders(on ? account.id : null)
      return null
    })
  const toggle = (label: string, on: boolean, change: (on: boolean) => void) => (
    <label className="check">
      <input type="checkbox" checked={on} disabled={busy} onChange={(event) => change(event.target.checked)} />
      <span className="breakable">{label}</span>
    </label>
  )
  const when = hour && soon ? text.both : hour ? text.hour : soon ? text.soon : text.never
  return (
    <fieldset className="reminders">
      <legend>{settings ? text.title : text.ask}</legend>
      {isApp() && toggle(text.phone, phone, ring)}
      {toggle(text.email(account.email), email, (on) => void choose({ email: on }))}
      {settings ? (
        <>
          <p className="aside">{text.when}</p>
          {toggle(text.hour, hour, (on) => void choose({ hour: on }))}
          {toggle(text.soon, soon, (on) => void choose({ soon: on }))}
        </>
      ) : (
        <p className="aside">{`${when}. ${text.change}`}</p>
      )}
      {problem && (
        <p className="error" role="alert">
          {problem}
        </p>
      )}
    </fieldset>
  )
}
