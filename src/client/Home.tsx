import { type FormEvent, type ReactNode, useCallback, useEffect, useState } from 'react'
import { phaseAt } from '../shared/phase.ts'
import { type CircleInfo, LIMITS } from '../shared/protocol.ts'
import { loadAccount, useAccount } from './account.ts'
import { type BookingError, book, nextCircle, practice as practiceAlone } from './api.ts'
import { lastNight, useDiary } from './diary.ts'
import { Field } from './Field.tsx'
import { Top } from './Screens.tsx'
import { SignIn } from './SignIn.tsx'
import type { Session } from './storage.ts'
import { words } from './words.ts'

const NOBODY = new Set<string>()
/** One lamp is always lit here: the light left on for whoever comes. */
const WELCOME = { id: 'welcome', name: '', lit: true, out: false, online: true, host: false, owner: false, level: 0 } as const

interface HomeProps {
  onBooked: (session: Session) => void
  /** Opens last night's page of the diary. */
  onMorning: (entryId: string) => void
  /** The circle this person has already said good night to. */
  done: string | null
  tabs: ReactNode
}

export function Home({ onBooked, onMorning, done, tabs }: HomeProps) {
  const { account, canSignIn } = useAccount()
  const { entries } = useDiary()
  const last = lastNight(entries, Date.now())
  const morning = last && !last.morning.trim() && (
    <button type="button" className="button" onClick={() => onMorning(last.id)}>
      {words.home.morning}
    </button>
  )
  const [circle, setCircle] = useState<CircleInfo | null | 'loading' | 'offline'>('loading')
  const [skew, setSkew] = useState(0)
  /** Where the person is heading: the shared circle or a practice for one. */
  const [heading, setHeading] = useState<'circle' | 'solo' | null>(null)
  const back = () => setHeading(null)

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

  if (!account && heading === 'circle') {
    return <SignIn canSignIn={canSignIn} onBack={back} />
  }
  if (heading === 'solo') {
    return (
      <Agreement
        solo
        signedIn={!!account}
        claim={async (name) => {
          const result = await practiceAlone(name)
          if ('error' in result) return result.error
          onBooked({ ...result, accountId: null })
          return null
        }}
        onBack={back}
      />
    )
  }

  if (circle === 'loading') {
    return (
      <main className="screen">
        <div className="field" />
        {tabs}
      </main>
    )
  }

  const alone = (className: string) => (
    <button type="button" className={className} onClick={() => setHeading('solo')}>
      {words.home.alone}
    </button>
  )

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
            <>
              <p>{words.home.noneHint}</p>
              {alone('primary')}
            </>
          )}
          {morning}
        </section>
        {tabs}
      </main>
    )
  }

  if (heading === 'circle' && account) {
    return (
      <Agreement
        signedIn
        claim={async (name) => {
          const result = await book(circle.id, name)
          if ('key' in result) onBooked({ circleId: circle.id, key: result.key, accountId: account.id })
          // The session ran out: asking again who this is brings the sign-in screen back.
          else if (result.error === 'sign-in') await loadAccount()
          return 'error' in result ? result.error : null
        }}
        onBack={back}
      />
    )
  }

  const phase = phaseAt(circle, Date.now() + skew)
  const begun = phase === 'silence' || phase === 'circle'
  const over = circle.id === done
  const practice = circle.kind === 'practice'
  // The people already coming are shown as unlit lamps, without names.
  const coming = Array.from({ length: circle.booked }, (_, i) => ({
    id: `coming-${i}`,
    name: '',
    lit: false,
    out: false,
    online: true,
    host: false,
    owner: false,
    level: 0 as const,
  }))
  // With no evening planned, a guest has only the practice for one to go straight into.
  const aloneFirst = practice && !account
  const join = (
    <button type="button" className={aloneFirst ? 'button' : 'primary'} onClick={() => setHeading('circle')}>
      {words.home.join}
    </button>
  )

  return (
    <main className="screen">
      <Field people={[WELCOME, ...coming]} meId={WELCOME.id} breathingFrom={null} now={Date.now} speakerId={null} hidden={NOBODY} flare={0} />
      <section className="panel">
        <h1>{practice || circle.startsAt === null ? words.home.practice : when(circle.startsAt)}</h1>
        <p>{practice ? words.home.practiceInvitation : words.home.invitation}</p>
        <p className="aside">{over ? words.home.done : begun ? words.home.begun : words.home.coming(circle.booked)}</p>
        {over ? (
          alone('button')
        ) : aloneFirst ? (
          <>
            {alone('primary')}
            {join}
          </>
        ) : (
          <>
            {join}
            {alone('quiet')}
          </>
        )}
        {morning}
      </section>
      {tabs}
    </main>
  )
}

interface AgreementProps {
  solo?: boolean
  signedIn: boolean
  /** Takes a place. Null when it worked. */
  claim: (name: string) => Promise<BookingError | null>
  onBack: () => void
}

function Agreement({ solo = false, signedIn, claim, onBack }: AgreementProps) {
  const [name, setName] = useState('')
  const [adult, setAdult] = useState(false)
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

function when(at: number): string {
  const date = new Date(at)
  const time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' }).format(date)
  const today = new Date()
  if (date.toDateString() === today.toDateString()) return `Tonight at ${time}`
  const day = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }).format(date)
  return `${day}, ${time}`
}
