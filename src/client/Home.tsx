import { type FormEvent, useCallback, useEffect, useState } from 'react'
import { phaseAt } from '../shared/phase.ts'
import { type CircleInfo, LIMITS } from '../shared/protocol.ts'
import { type BookingError, book, nextCircle } from './api.ts'
import { type Entry, lastNight, useDiary } from './diary.ts'
import { Morning } from './DiaryPage.tsx'
import { Field } from './Field.tsx'
import type { Session } from './storage.ts'
import { words } from './words.ts'

const NOBODY = new Set<string>()
/** One lamp is always lit here: the light left on for whoever comes. */
const WELCOME = { id: 'welcome', name: '', lit: true, out: false, online: true, host: false, level: 0 } as const

export function Home({ onBooked, onRead }: { onBooked: (session: Session) => void; onRead: () => void }) {
  const { entries } = useDiary()
  const last = lastNight(entries, Date.now())
  const diary = entries.length > 0 && (
    <button type="button" className="quiet" onClick={onRead}>
      {words.diary.open}
    </button>
  )
  const [circle, setCircle] = useState<CircleInfo | null | 'loading' | 'offline'>('loading')
  const [skew, setSkew] = useState(0)
  const [agreeing, setAgreeing] = useState(false)

  const load = useCallback(async () => {
    try {
      const next = await nextCircle()
      setSkew(next.now - Date.now())
      setCircle(next.circle)
    } catch {
      setCircle((current) => (current === 'loading' || current === null ? 'offline' : current))
    }
  }, [])
  useEffect(() => {
    void load()
    const timer = setInterval(load, 10_000)
    return () => clearInterval(timer)
  }, [load])

  if (circle === 'loading') return <main className="screen" />

  if (circle === 'offline' || circle === null) {
    const offline = circle === 'offline'
    return (
      <main className="screen">
        <Field people={[WELCOME]} meId={WELCOME.id} breathingFrom={null} now={Date.now} speakerId={null} hidden={NOBODY} flare={0} />
        <section className="panel">
          <h1>{offline ? words.home.offline : words.home.none}</h1>
          {offline ? (
            <button type="button" className="primary" onClick={load}>
              {words.home.retry}
            </button>
          ) : (
            <p>{words.home.noneHint}</p>
          )}
          {last && <LastNight entry={last} />}
          {diary}
        </section>
      </main>
    )
  }

  if (agreeing) return <Agreement circleId={circle.id} onBack={() => setAgreeing(false)} onBooked={onBooked} />

  const phase = phaseAt(circle, Date.now() + skew)
  const begun = phase === 'silence' || phase === 'circle'
  const practice = circle.kind === 'practice'
  // The people already coming are shown as unlit lamps, without names.
  const coming = Array.from({ length: circle.booked }, (_, i) => ({
    id: `coming-${i}`,
    name: '',
    lit: false,
    out: false,
    online: true,
    host: false,
    level: 0 as const,
  }))

  return (
    <main className="screen">
      <Field people={[WELCOME, ...coming]} meId={WELCOME.id} breathingFrom={null} now={Date.now} speakerId={null} hidden={NOBODY} flare={0} />
      <section className="panel">
        {last && <LastNight entry={last} />}
        <h1>{practice || circle.startsAt === null ? words.home.practice : when(circle.startsAt)}</h1>
        <p>{practice ? words.home.practiceInvitation : words.home.invitation}</p>
        <p className="aside">{begun ? words.home.begun : words.home.coming(circle.booked)}</p>
        <button type="button" className="primary" onClick={() => setAgreeing(true)}>
          {words.home.join}
        </button>
        {diary}
      </section>
    </main>
  )
}

function LastNight({ entry }: { entry: Entry }) {
  const { kept } = useDiary()
  return (
    <aside className="last-night">
      <h2>{words.diary.lastNight}</h2>
      {entry.taking.trim() && (
        <p>
          {words.diary.taking}: {entry.taking}
        </p>
      )}
      <Morning entry={entry} />
      {!kept && <p className="error">{words.diary.notKept}</p>}
    </aside>
  )
}

interface AgreementProps {
  circleId: string
  onBack: () => void
  onBooked: (session: Session) => void
}

function Agreement({ circleId, onBack, onBooked }: AgreementProps) {
  const [name, setName] = useState('')
  const [adult, setAdult] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<BookingError | null>(null)

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    const result = await book(circleId, name.trim())
    setBusy(false)
    if ('key' in result) onBooked({ circleId, key: result.key })
    else setError(result.error)
  }

  return (
    <main className="page">
      <h1>{words.agreement.title}</h1>
      <ul className="rules">
        {words.agreement.rules.map((rule) => (
          <li key={rule}>{rule}</li>
        ))}
      </ul>
      <form onSubmit={submit}>
        <label className="text-field">
          {words.agreement.name}
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={LIMITS.name}
            autoComplete="given-name"
            required
          />
        </label>
        <label className="check">
          <input type="checkbox" checked={adult} onChange={(event) => setAdult(event.target.checked)} required />
          {words.agreement.adult}
        </label>
        <p className="aside">{words.agreement.note}</p>
        {error && (
          <p className="error" role="alert">
            {words.agreement.errors[error]}
          </p>
        )}
        <button type="submit" className="primary" disabled={busy || !name.trim() || !adult}>
          {words.agreement.agree}
        </button>
        <button type="button" className="quiet" onClick={onBack}>
          {words.agreement.back}
        </button>
      </form>
    </main>
  )
}

function when(at: number): string {
  const date = new Date(at)
  const time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' }).format(date)
  const today = new Date()
  if (date.toDateString() === today.toDateString()) return `Tonight at ${time}`
  const day = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }).format(date)
  return `${day}, ${time}`
}
