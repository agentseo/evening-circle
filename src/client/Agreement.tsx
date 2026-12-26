import { type FormEvent, useState } from 'react'
import { LIMITS } from '../shared/protocol.ts'
import type { Refusal } from './api.ts'
import { Top } from './Screens.tsx'
import { words } from './words.ts'

interface AgreementProps {
  solo?: boolean
  signedIn: boolean
  /** What this person was called last time. They have also said then that they are an adult. */
  known: string | null
  /** Takes a place. Null when it worked. */
  claim: (name: string) => Promise<Refusal | null>
  /** To the open circle that already has this time. */
  onCircle: (id: string) => void
  onBack: () => void
}

/** The rules, a name, and a word that they are kept. Without it nobody comes in. */
export function Agreement({ solo = false, signedIn, known, claim, onCircle, onBack }: AgreementProps) {
  const [name, setName] = useState(known ?? '')
  const [asking, setAsking] = useState(known === null)
  const [adult, setAdult] = useState(known !== null)
  const [busy, setBusy] = useState(false)
  const [refusal, setRefusal] = useState<Refusal | null>(null)
  const other = refusal?.circleId

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setRefusal(await claim(name.trim()))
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
        {refusal && (
          <p className="error" role="alert">
            {words.agreement.errors[refusal.error]}
          </p>
        )}
        {other && (
          <button type="button" className="button" onClick={() => onCircle(other)}>
            {words.circles.see}
          </button>
        )}
        <button type="submit" className="primary" disabled={busy || !name.trim() || !adult}>
          {words.agreement.agree}
        </button>
      </form>
    </main>
  )
}
