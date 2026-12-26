import { type FormEvent, type ReactNode, useCallback, useEffect, useMemo, useState } from 'react'
import { encode } from 'uqr'
import { OWN, phaseAt } from '../shared/phase.ts'
import type { Listed } from '../shared/protocol.ts'
import { lookAt } from './api.ts'
import { shareLink } from './native.ts'
import { linkTo } from './nav.ts'
import { Top } from './Screens.tsx'
import { dayOf, when } from './time.ts'
import { words } from './words.ts'

const titleOf = ({ kind, startsAt }: Listed, now: number) =>
  kind === 'practice' || startsAt === null ? words.home.practice : when(startsAt, now)

/** What there is to know before coming in, in one line. */
function stateOf(circle: Listed, now: number): string {
  if (circle.mine === 'left') return words.home.done
  const phase = phaseAt(circle, now)
  if (phase === 'silence' || phase === 'circle') return words.home.begun
  // My own place is said separately.
  const others = circle.booked - (circle.mine ? 1 : 0)
  return circle.mine ? words.circles.withMe(others) : words.home.coming(others)
}

/** Too late to join, and its time is free again. */
const isLate = (circle: Listed, now: number) => ['farewell', 'closed'].includes(phaseAt(circle, now))

interface ListProps {
  circles: Listed[] | null
  now: () => number
  onCircle: (id: string) => void
  onMake: () => void
  onBack: () => void
  tabs: ReactNode
}

export function CircleList({ circles, now, onCircle, onMake, onBack, tabs }: ListProps) {
  return (
    <main className="page">
      <Top title={words.circles.all} onBack={onBack} />
      {circles?.length === 0 && <p>{words.home.none}</p>}
      {circles && circles.length > 0 && (
        <ul className="rows">
          {circles.map((circle) => (
            <li key={circle.id}>
              <button type="button" onClick={() => onCircle(circle.id)}>
                <strong>
                  {titleOf(circle, now())}
                  {!circle.open && <span className="badge">{words.circles.private}</span>}
                </strong>
                <span>{stateOf(circle, now())}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <button type="button" className="primary" onClick={onMake}>
        {words.circles.make}
      </button>
      {tabs}
    </main>
  )
}

interface PageProps {
  id: string
  onJoin: () => void
  onEnter: () => void
  onBack: () => void
  tabs: ReactNode
}

/** One circle before coming in. An invitation leads here. */
export function CirclePage({ id, onJoin, onEnter, onBack, tabs }: PageProps) {
  const [seen, setSeen] = useState<Awaited<ReturnType<typeof lookAt>> | 'loading' | 'offline'>('loading')
  const load = useCallback(() => lookAt(id).then(setSeen, () => setSeen('offline')), [id])
  useEffect(() => {
    void load()
    const timer = setInterval(load, 10_000)
    return () => clearInterval(timer)
  }, [load])

  if (seen === 'loading') return <main className="page">{tabs}</main>
  if (seen === 'offline' || seen === null) {
    return (
      <main className="page">
        <Top title={seen ? words.home.offline : words.circles.gone} onBack={onBack} />
        {seen ? (
          <button type="button" className="primary" onClick={load}>
            {words.home.retry}
          </button>
        ) : (
          <p>{words.circles.goneHint}</p>
        )}
        {tabs}
      </main>
    )
  }

  const { circle, by, now } = seen
  const late = isLate(circle, now)
  return (
    <main className="page">
      <Top title={titleOf(circle, now)} onBack={onBack} />
      {!circle.open && <p>{by && circle.mine === null ? words.circles.invitedBy(by) : words.circles.privateHint}</p>}
      <p>{circle.kind === 'practice' ? words.home.practiceInvitation : words.home.invitation}</p>
      <p className="aside">{late ? words.circles.ending : stateOf(circle, now)}</p>
      {circle.mine === null && !late && circle.kind === 'evening' && <p className="aside">{words.home.free}</p>}
      {circle.mine === 'going' ? (
        <button type="button" className="primary" onClick={onEnter}>
          {words.circles.comeIn}
        </button>
      ) : (
        circle.mine === null &&
        !late && (
          <button type="button" className="primary" onClick={onJoin}>
            {words.home.join}
          </button>
        )
      )}
      {circle.kind === 'evening' && !late && <Invite circleId={circle.id} />}
      {tabs}
    </main>
  )
}

/** Hands the link over: by the phone's own menu where there is one, otherwise by copying. */
export function Invite({ circleId }: { circleId: string }) {
  const [copied, setCopied] = useState<boolean | null>(null)
  const [code, setCode] = useState(false)
  const url = linkTo(circleId)
  return (
    <>
      <button
        type="button"
        className="button"
        onClick={async () => {
          const done = await shareLink(words.circles.shareText, url)
          if (done !== 'shared') setCopied(done === 'copied')
        }}
      >
        {words.circles.invite}
      </button>
      <button type="button" className="quiet" aria-expanded={code} onClick={() => setCode(!code)}>
        {code ? words.circles.codeHide : words.circles.code}
      </button>
      {code && <Code url={url} alt={words.circles.codeAlt} />}
      {copied !== null && (
        <p className="aside breakable" role="status">
          {copied ? words.circles.copied : words.circles.copyIt} <span className="link">{url}</span>
        </p>
      )}
    </>
  )
}

/** For a phone held next to this one. Drawn here: the link goes nowhere else. */
export function Code({ url, alt }: { url: string; alt: string }) {
  const { path, size } = useMemo(() => {
    const { data, size } = encode(url, { border: 3 })
    return { size, path: data.flatMap((row, y) => row.flatMap((on, x) => (on ? [`M${x} ${y}h1v1h-1z`] : []))).join('') }
  }, [url])
  const show = useCallback((code: SVGSVGElement | null) => code?.scrollIntoView({ block: 'center' }), [])
  return (
    <svg ref={show} className="code" viewBox={`0 0 ${size} ${size}`} role="img" aria-label={alt} shapeRendering="crispEdges">
      <rect width={size} height={size} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  )
}

const twoDigits = (n: number) => String(n).padStart(2, '0')

/** The next round half hour that leaves time to invite somebody. */
function suggestion(now: number): number {
  const date = new Date(now + 15 * 60_000)
  date.setMinutes(date.getMinutes() > 30 ? 60 : 30, 0, 0)
  return date.getTime()
}

interface MakeProps {
  circles: Listed[]
  now: () => number
  onNext: (startsAt: number, open: boolean) => void
  /** To the open circle that already has this time. */
  onCircle: (id: string) => void
  onBack: () => void
  tabs: ReactNode
}

/** Who it is for, and when. */
export function MakeCircle({ circles, now, onNext, onCircle, onBack, tabs }: MakeProps) {
  const [first] = useState(() => suggestion(now()))
  const [open, setOpen] = useState(false)
  const [day, setDay] = useState(() => new Date(first).toDateString())
  const [time, setTime] = useState(() => `${twoDigits(new Date(first).getHours())}:${twoDigits(new Date(first).getMinutes())}`)

  const days = Array.from({ length: 7 }, (_, i) => {
    const date = new Date(now())
    date.setDate(date.getDate() + i)
    return date
  })
  const startsAt = Date.parse(`${day} ${time}`)
  const early = !(startsAt >= now() + OWN.soonest)
  const taken = open
    ? circles.find((c) => c.open && c.kind === 'evening' && c.startsAt !== null && Math.abs(c.startsAt - startsAt) < OWN.apart && !isLate(c, now()))
    : undefined

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!early && !taken) onNext(startsAt, open)
  }
  return (
    <main className="page">
      <Top title={words.circles.make} onBack={onBack} />
      <form onSubmit={submit}>
        <fieldset className="choice">
          <legend>{words.circles.who}</legend>
          {[false, true].map((value) => (
            <label key={String(value)}>
              <input type="radio" name="open" checked={open === value} onChange={() => setOpen(value)} />
              <span>
                <strong>{value ? words.circles.open : words.circles.private}</strong>
                {value ? words.circles.openHint : words.circles.privateMakeHint}
              </span>
            </label>
          ))}
        </fieldset>
        <div className="pair">
          <label className="text-field">
            {words.circles.day}
            <select value={day} onChange={(event) => setDay(event.target.value)}>
              {days.map((date, i) => (
                <option key={date.toDateString()} value={date.toDateString()}>
                  {i === 0 ? words.circles.today : i === 1 ? words.circles.tomorrow : dayOf(date.getTime(), now()).replace(/^on /, '')}
                </option>
              ))}
            </select>
          </label>
          <label className="text-field">
            {words.circles.time}
            <input type="time" step={OWN.step / 1000} value={time} onChange={(event) => setTime(event.target.value)} required />
          </label>
        </div>
        {early && (
          <p className="error" role="alert">
            {words.circles.early}
          </p>
        )}
        {!early && taken && taken.startsAt !== null && (
          <div className="taken" role="alert">
            <p>{words.circles.taken(when(taken.startsAt, now()))}</p>
            <button type="button" className="button" onClick={() => onCircle(taken.id)}>
              {words.circles.see}
            </button>
          </div>
        )}
        <button type="submit" className="primary" disabled={early || !!taken}>
          {words.circles.next}
        </button>
      </form>
      {tabs}
    </main>
  )
}
