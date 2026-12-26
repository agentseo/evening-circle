import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { type Phase, boundaries, phaseAt } from '../shared/phase.ts'
import { LIMITS, type Moment } from '../shared/protocol.ts'
import { askForMotion, isTouch, ring, unlockSound, useFaceDown, useSoundOn, useVisibleArea, useWakeLock } from './device.ts'
import { Field, type Mood } from './Field.tsx'
import { HoldToLight } from './HoldToLight.tsx'
import { firstStepSlot } from './storage.ts'
import type { useRoom } from './useRoom.ts'
import { words } from './words.ts'

const WRAP_UP_MS = 15 * 60_000
const NOTICE_MS = 4_000

type Props = ReturnType<typeof useRoom> & { onCancel: () => void }

export function RoomView({ room, online, notice, send, now, onCancel }: Props) {
  const time = useClock(now)
  const phase = room ? phaseAt(room.circle, time) : null
  const me = room?.people.find((p) => p.id === room.me.id)
  const lit = me?.lit ?? false
  const out = me?.out ?? false

  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set())
  const [opened, setOpened] = useState<string | null>(null)
  const soundOn = useSoundOn()
  const { moment, answered, answer } = useSpokenMoment(room?.moments ?? null, hidden, now)

  useVisibleArea()
  useWakeLock(lit && !out)
  useBells(phase, lit && !out)

  // Asked for once, a lamp is lit as soon as there is a connection to light it over.
  const wantsLight = useRef(false)
  const light = useCallback(() => {
    wantsLight.current = true
    send({ type: 'light' })
    unlockSound()
    askForMotion()
  }, [send])
  useEffect(() => {
    if (online && wantsLight.current && !lit) send({ type: 'light' })
  }, [online, lit, send])
  const goodNight = useCallback(() => {
    ring(130, 0.16)
    navigator.vibrate?.(60)
    send({ type: 'goodnight' })
  }, [send])
  useFaceDown(phase === 'farewell' && lit && !out, goodNight)

  const heardAt = notice?.kind === 'heard' ? notice.at : 0
  const freshNotice = notice && Date.now() - notice.at < NOTICE_MS ? notice : null

  if (!room || !phase || !me) return <main className="screen">{!online && <Reconnecting />}</main>
  if (out || phase === 'closed') return <Night />

  const marks = boundaries(room.circle)
  const untilStart = marks ? marks.silenceAt - time : null
  const mood: Mood = phase === 'silence' ? 'breathing' : phase === 'farewell' ? 'dark' : 'open'
  const speaking = lit && phase === 'circle' ? moment : null
  const person = room.people.find((p) => p.id === opened)

  return (
    <main className="screen" data-phase={phase}>
      <Field
        people={room.people}
        meId={me.id}
        mood={mood}
        speakerId={speaking?.personId ?? null}
        hidden={hidden}
        flare={heardAt}
        onPerson={setOpened}
      />
      {!online && <Reconnecting />}
      {online && lit && !soundOn && phase !== 'farewell' && (
        <button type="button" className="quiet sound" onClick={unlockSound}>
          {words.sound}
        </button>
      )}

      <section className="panel" aria-live="polite">
        {phase === 'booking' && untilStart !== null && (
          <>
            <h1>{words.booked.title(me.name)}</h1>
            <p>
              {untilStart < WRAP_UP_MS
                ? words.booked.wrapUp(duration(untilStart))
                : words.booked.startsIn(duration(untilStart))}
            </p>
            <FirstStep />
            <a className="button" href={`/api/circles/${room.circle.id}/calendar.ics`}>
              {words.booked.calendar}
            </a>
            <p className="aside">{words.booked.calendarHint}</p>
            <button type="button" className="quiet" onClick={onCancel}>
              {words.booked.cancel}
            </button>
          </>
        )}

        {phase !== 'booking' && !lit && (
          <>
            <h1>{words.gather.title}</h1>
            <HoldToLight onLight={light} />
            {phase === 'gather' && (
              <p className="aside">
                {untilStart === null ? words.gather.waitingPractice : words.gather.waiting(duration(untilStart))}
              </p>
            )}
          </>
        )}

        {phase === 'gather' && lit && untilStart !== null && (
          <>
            <h1>{words.gather.lit}</h1>
            <p>{words.gather.waiting(duration(untilStart))}</p>
            <FirstStep />
          </>
        )}

        {phase === 'silence' && lit && (
          <>
            <h1>{words.silence.title}</h1>
            <p>{words.silence.hint}</p>
          </>
        )}

        {phase === 'circle' && lit && (
          <>
            {speaking ? (
              <Spoken
                key={speaking.id}
                moment={speaking}
                name={speaking.personId === me.id ? words.person.you : nameOf(room.people, speaking.personId)}
                mine={speaking.personId === me.id}
                answered={answered}
                onHear={() => {
                  if (send({ type: 'heard', momentId: speaking.id })) answer()
                }}
              />
            ) : (
              <div className="spoken">
                <h1>{words.circle.title}</h1>
                <p>{words.circle.quiet}</p>
              </div>
            )}
            <Composer
              left={room.me.momentsLeft}
              online={online}
              arrived={(id) => room.moments.some((m) => m.id === `${me.id}.${id}`)}
              refusedAt={notice?.kind === 'error' ? notice.at : 0}
              onShare={(id, text) => send({ type: 'moment', id, text })}
            />
            <button type="button" className="quiet" onClick={goodNight}>
              {words.circle.leave}
            </button>
          </>
        )}

        {phase === 'farewell' && lit && (
          <>
            <h1>{words.farewell.title}</h1>
            <p>{isTouch() ? words.farewell.text : words.farewell.textDesktop}</p>
            <button type="button" className="primary" onClick={goodNight}>
              {words.farewell.button}
            </button>
          </>
        )}

        {freshNotice && (
          <p className="notice" role="status" data-kind={freshNotice.kind}>
            {freshNotice.code ? words.errors[freshNotice.code] : words.circle.heardMine}
          </p>
        )}
      </section>

      {person && (
        <div className="sheet" role="dialog" aria-label={person.name}>
          <h2>{person.id === me.id ? words.person.you : person.name}</h2>
          <PersonMoments moments={room.moments.filter((m) => m.personId === person.id)} />
          {person.id !== me.id && (
            <button
              type="button"
              className="quiet"
              onClick={() => {
                setHidden(new Set([...hidden, person.id]))
                setOpened(null)
              }}
            >
              {words.person.hide}
            </button>
          )}
          <button type="button" className="button" onClick={() => setOpened(null)}>
            {words.person.close}
          </button>
        </div>
      )}
    </main>
  )
}

function Spoken(props: { moment: Moment; name: string; mine: boolean; answered: boolean; onHear: () => void }) {
  const { moment, name, mine, answered, onHear } = props
  return (
    <figure className="spoken">
      <blockquote data-long={moment.text.length > 90}>{moment.text}</blockquote>
      <figcaption>
        {name}
        {!mine && (
          <button type="button" className="hear" disabled={answered} onClick={onHear}>
            {answered ? words.circle.heardSent : words.circle.hear}
          </button>
        )}
      </figcaption>
    </figure>
  )
}

interface ComposerProps {
  left: number
  online: boolean
  /** The server has this moment. */
  arrived: (id: string) => boolean
  refusedAt: number
  onShare: (id: string, text: string) => void
}

function Composer({ left, online, arrived, refusedAt, onShare }: ComposerProps) {
  const [text, setText] = useState('')
  const [sending, setSending] = useState<{ id: string; text: string } | null>(null)

  // The words stay in the box until the server has them, and go again after a lost connection.
  const delivered = sending !== null && arrived(sending.id)
  useEffect(() => {
    if (!delivered) return
    setSending(null)
    setText('')
  }, [delivered])
  useEffect(() => {
    if (online && sending) onShare(sending.id, sending.text)
    // Sending again is only for a new connection or a new moment.
    // onShare is a fresh function on every render and must not trigger it.
  }, [online, sending])
  useEffect(() => {
    if (refusedAt) setSending(null)
  }, [refusedAt])

  if (left <= 0 && !sending) return <p className="aside">{words.circle.enough}</p>
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (text.trim() && !sending) setSending({ id: newId(), text })
  }
  return (
    <form className="composer" onSubmit={submit}>
      <textarea
        value={text}
        onChange={(event) => setText(event.target.value)}
        placeholder={words.circle.placeholder}
        aria-label={words.circle.placeholder}
        maxLength={LIMITS.moment}
        rows={2}
        readOnly={sending !== null}
      />
      <div>
        <span className="aside">{words.circle.left(left)}</span>
        <button type="submit" className="primary" disabled={!text.trim() || sending !== null}>
          {words.circle.share}
        </button>
      </div>
    </form>
  )
}

function PersonMoments({ moments }: { moments: Moment[] }) {
  if (moments.length === 0) return <p className="aside">{words.person.quiet}</p>
  return moments.map((moment) => <p key={moment.id}>{moment.text}</p>)
}

function FirstStep() {
  const [text, setText] = useState(() => firstStepSlot.read()?.text ?? '')
  return (
    <label className="text-field">
      {words.firstStep.label}
      <input
        value={text}
        maxLength={140}
        onChange={(event) => {
          setText(event.target.value)
          const step = event.target.value.trim()
          firstStepSlot.write(step ? { text: step, savedAt: Date.now() } : null)
        }}
      />
      <small>{words.firstStep.hint}</small>
    </label>
  )
}

function Reconnecting() {
  return (
    <p className="reconnecting" role="status">
      {words.reconnecting}
    </p>
  )
}

export function Night() {
  return (
    <main className="night">
      <p>{words.night}</p>
    </main>
  )
}

export function Replaced({ onContinue }: { onContinue: () => void }) {
  return (
    <main className="screen">
      <section className="panel">
        <h1>{words.replaced.title}</h1>
        <button type="button" className="primary" onClick={onContinue}>
          {words.replaced.button}
        </button>
      </section>
    </main>
  )
}

function useClock(now: () => number): number {
  const [time, setTime] = useState(now)
  useEffect(() => {
    const timer = setInterval(() => setTime(now()), 250)
    return () => clearInterval(timer)
  }, [now])
  return time
}

/** One bell for each turn of the evening. Arriving in the middle of a phase rings nothing. */
function useBells(phase: Phase | null, active: boolean): void {
  const previous = useRef(phase)
  useEffect(() => {
    const before = previous.current
    previous.current = phase
    if (!active || before === null || before === phase) return
    if (phase === 'silence') ring(196)
    if (phase === 'circle') ring(262)
    if (phase === 'farewell') ring(165)
  }, [phase, active])
}

const RECENT_MS = 20_000

/** Shows moments one at a time, so that everyone gets the room to be read. */
function useSpokenMoment(moments: Moment[] | null, hidden: ReadonlySet<string>, now: () => number) {
  const [current, setCurrent] = useState<Moment | null>(null)
  const [answered, setAnswered] = useState(false)
  const seen = useRef(new Set<string>())

  // Whoever comes in or reloads joins the present: older moments stay with their lamps.
  const entered = useRef(false)
  if (moments && !entered.current) {
    entered.current = true
    for (const m of moments) if (now() - m.at > RECENT_MS) seen.current.add(m.id)
  }

  const waiting = useMemo(() => (moments ?? []).filter((m) => !hidden.has(m.personId)), [moments, hidden])
  const queue = useRef(waiting)
  queue.current = waiting

  const advance = useCallback(() => {
    const next = queue.current.find((m) => !seen.current.has(m.id))
    if (next) seen.current.add(next.id)
    setCurrent(next ?? null)
    setAnswered(false)
  }, [])

  useEffect(() => {
    if (!current && waiting.some((m) => !seen.current.has(m.id))) advance()
  }, [current, waiting, advance])
  useEffect(() => {
    if (!current) return
    const behind = queue.current.filter((m) => !seen.current.has(m.id)).length
    const comfortable = Math.min(5_000 + current.text.length * 55, 16_000)
    const timer = setTimeout(advance, behind > 3 ? Math.max(comfortable / 2, 3_000) : comfortable)
    return () => clearTimeout(timer)
  }, [current, advance])

  const visible = current && !hidden.has(current.personId) ? current : null
  return { moment: visible, answered, answer: () => setAnswered(true) }
}

function newId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function nameOf(people: { id: string; name: string }[], id: string): string {
  return people.find((p) => p.id === id)?.name ?? ''
}

function duration(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000))
  if (seconds < 60) return `${seconds} s`
  const minutes = Math.ceil(seconds / 60)
  if (minutes < 60) return `${minutes} min`
  const rest = minutes % 60
  return rest ? `${Math.floor(minutes / 60)} h ${rest} min` : `${minutes / 60} h`
}
