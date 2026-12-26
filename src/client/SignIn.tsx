import { type FormEvent, type ReactNode, useEffect, useState } from 'react'
import { type SignInError, sendCode, signIn } from './account.ts'
import { Top } from './Screens.tsx'
import { words } from './words.ts'

const RESEND_S = 30

/** An address, then the code sent to it. Success is heard through the account itself. */
export function SignIn({ canSignIn, onBack, tabs }: { canSignIn: boolean; onBack?: () => void; tabs?: ReactNode }) {
  const [email, setEmail] = useState('')
  /** The address a code went to, or null while none has. */
  const [sentTo, setSentTo] = useState<string | null>(null)
  const [code, setCode] = useState('')
  const [wait, setWait] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<SignInError | null>(null)

  useEffect(() => {
    if (wait <= 0) return
    const timer = setTimeout(() => setWait(wait - 1), 1_000)
    return () => clearTimeout(timer)
  }, [wait])

  const send = async (to: string) => {
    setBusy(true)
    const failed = await sendCode(to)
    setBusy(false)
    setError(failed)
    if (failed) return
    setSentTo(to)
    setCode('')
    setWait(RESEND_S)
  }
  const ask = (event: FormEvent) => {
    event.preventDefault()
    void send(email.trim())
  }
  const enter = async (event: FormEvent) => {
    event.preventDefault()
    if (!sentTo) return
    setBusy(true)
    setError(await signIn(sentTo, code.trim()))
    setBusy(false)
  }
  const failure = error && (
    <p className="error" role="alert">
      {words.signIn.errors[error]}
    </p>
  )

  return (
    <main className="page">
      {onBack ? <Top title={words.signIn.title} onBack={onBack} /> : <h1>{words.signIn.title}</h1>}
      {!canSignIn ? (
        <p>{words.signIn.unavailable}</p>
      ) : sentTo === null ? (
        <>
          <p>{words.signIn.why}</p>
          <p className="aside">{words.signIn.keep}</p>
          <form onSubmit={ask}>
            <label className="text-field">
              {words.signIn.email}
              <input
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                autoComplete="email"
                required
              />
            </label>
            {failure}
            <button type="submit" className="primary" disabled={busy || !email.trim()}>
              {words.signIn.send}
            </button>
          </form>
        </>
      ) : (
        <>
          <p className="breakable">{words.signIn.sent(sentTo)}</p>
          <form onSubmit={enter}>
            <label className="text-field">
              {words.signIn.code}
              <input
                value={code}
                onChange={(event) => setCode(event.target.value.replace(/\D/g, ''))}
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                required
                autoFocus
              />
            </label>
            {failure}
            <button type="submit" className="primary" disabled={busy || code.length < 6}>
              {words.signIn.enter}
            </button>
          </form>
          <button type="button" className="button" disabled={busy || wait > 0} onClick={() => void send(sentTo)}>
            {wait > 0 ? words.signIn.againIn(wait) : words.signIn.again}
          </button>
          <button
            type="button"
            className="quiet"
            onClick={() => {
              setSentTo(null)
              setError(null)
            }}
          >
            {words.signIn.other}
          </button>
        </>
      )}
      {tabs}
    </main>
  )
}
