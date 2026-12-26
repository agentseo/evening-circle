import { type FormEvent, useState } from 'react'
import { LIMITS } from '../shared/protocol.ts'
import type { BookingError } from './api.ts'
import { Top } from './Screens.tsx'
import { words } from './words.ts'

interface AgreementProps {
  solo?: boolean
  signedIn: boolean
  /** What this person was called last time. They have also said then that they are an adult. */
  known: string | null
  /** Takes a place. Null when it worked. */
  claim: (name: string) => Promise<BookingError | null>
  onBack: () => void
}

/** The rules, a name, and a word that they are kept. Without it nobody comes in. */
export function Agreement({ solo = false, signedIn, known, claim, onBack }: AgreementProps) {
  const [name, setName] = useState(known ?? '')
  const [asking, setAsking] = useState(known === null)
  const [adult, setAdult] = useState(known !== null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<BookingError | null>(null)

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setError(await claim(name.trim()))
    setBusy(false)
  }

  return (
    <main className="page">
      <Top title={words.agreement.title} onBack={onBack} />
      <ul className="rules">
        {words.agreement.rules.map((rule) => (
          <li key={rule}>{rule}</li>
        ))}
      </ul>
      <form onSubmit={submit}>
        {!asking && (
          <p>
            {words.agreement.known(name)}{' '}
            <button type="button" className="quiet" onClick={() => setAsking(true)}>
              {words.agreement.change}
            </button>
          </p>
        )}
        <label className="text-field" hidden={!asking}>
          {words.agreement.name}
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={LIMITS.name}
            autoComplete="given-name"
            required
          />
        </label>
        <label className="check" hidden={known !== null}>
          <input type="checkbox" checked={adult} onChange={(event) => setAdult(event.target.checked)} required />
          {words.agreement.adult}
        </label>
        <p className="aside">
          {solo ? words.agreement.soloNote : words.agreement.note}{' '}
          {signedIn ? words.agreement.diaryAccount : words.agreement.diaryGuest}
        </p>
        {error && (
          <p className="error" role="alert">
            {words.agreement.errors[error]}
          </p>
        )}
        <button type="submit" className="primary" disabled={busy || !name.trim() || !adult}>
          {words.agreement.agree}
        </button>
      </form>
    </main>
  )
}
