import { type ReactNode, useEffect, useState } from 'react'
import type { MyAccount } from '../shared/account.ts'
import { loadAccount } from './account.ts'
import { ClaimDiary } from './ClaimDiary.tsx'
import { Growth } from './Growth.tsx'
import { words } from './words.ts'

interface Props {
  account: MyAccount
  onRead: () => void
  onBack: () => void
  /** 'unsent' erases nothing; force signs out anyway. */
  onSignOut: (force: boolean) => Promise<'done' | 'unsent' | 'failed'>
  onDelete: () => Promise<boolean>
}

export function AccountPage({ account, onRead, onBack, onSignOut, onDelete }: Props) {
  const [unsent, setUnsent] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  // A circle may have been counted since the page was opened.
  useEffect(() => void loadAccount(), [])

  const leave = async (force: boolean) => {
    setBusy(true)
    setFailed(false)
    const result = await onSignOut(force)
    setBusy(false)
    setUnsent(result === 'unsent')
    setFailed(result === 'failed')
  }

  return (
    <main className="page">
      <h1>{words.you.title}</h1>
      <p className="aside breakable">{account.email}</p>
      {words.you.role[account.role] && <p>{words.you.role[account.role]}</p>}
      {account.blocked && <p className="error">{words.you.blocked}</p>}
      <Growth tally={account.tally} />
      <ClaimDiary accountId={account.id} />
      <button type="button" className="button" onClick={onRead}>
        {words.diary.open}
      </button>

      <section>
        <h2>{words.you.history}</h2>
        {account.history.length === 0 ? (
          <p className="aside">{words.you.noHistory}</p>
        ) : (
          <ul className="history">
            {account.history.map(({ kind, at }) => (
              <li key={`${kind}-${at}`}>
                {words.you.events[kind]} <small>{day(at)}</small>
              </li>
            ))}
          </ul>
        )}
      </section>

      {failed && (
        <p className="error" role="alert">
          {words.you.failed}
        </p>
      )}
      {unsent ? (
        <div className="sure" role="alertdialog" aria-label={words.you.unsent}>
          <p>{words.you.unsent}</p>
          <button type="button" className="button" onClick={() => setUnsent(false)}>
            {words.you.stay}
          </button>
          <button type="button" className="button danger" disabled={busy} onClick={() => void leave(true)}>
            {words.you.signOutAnyway}
          </button>
        </div>
      ) : (
        <button type="button" className="button" disabled={busy} onClick={() => void leave(false)}>
          {words.you.signOut}
        </button>
      )}
      <Sure
        label={words.you.remove}
        className="quiet"
        question={words.you.removeSure}
        keep={words.you.keep}
        confirm={words.you.removeYes}
        onConfirm={async () => setFailed(!(await onDelete()))}
      />
      <button type="button" className="quiet" onClick={onBack}>
        {words.you.back}
      </button>
    </main>
  )
}

interface SureProps {
  label: string
  className: string
  question: string
  keep: string
  confirm: string
  onConfirm: () => Promise<void>
}

/** A button that asks once more before it does anything. */
export function Sure({ label, className, question, keep, confirm, onConfirm }: SureProps): ReactNode {
  const [asked, setAsked] = useState(false)
  const [busy, setBusy] = useState(false)
  if (!asked) {
    return (
      <button type="button" className={className} onClick={() => setAsked(true)}>
        {label}
      </button>
    )
  }
  return (
    <div className="sure" role="alertdialog" aria-label={question}>
      <p>{question}</p>
      <button type="button" className="button" onClick={() => setAsked(false)}>
        {keep}
      </button>
      <button
        type="button"
        className="button danger"
        disabled={busy}
        onClick={async () => {
          setBusy(true)
          await onConfirm()
          setBusy(false)
          setAsked(false)
        }}
      >
        {confirm}
      </button>
    </div>
  )
}

export function day(at: number): string {
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(at)
}
