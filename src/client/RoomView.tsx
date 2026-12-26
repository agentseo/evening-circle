import { type FormEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { breathAt } from '../shared/breath.ts'
import { type Phase, boundaries, phaseAt, planFarewell } from '../shared/phase.ts'
import { type ClientMessage, LIMITS, type Moment, type Person, type SharedMarks } from '../shared/protocol.ts'
import { askForMotion, isTouch, newId, ring, unlockSound, useFaceDown, useSoundOn, useVisibleArea, useWakeLock } from './device.ts'
import { type Entry, entryId, keepCircle, updateEntry, useDiary } from './diary.ts'
import { Invite } from './Circles.tsx'
import { Field } from './Field.tsx'
import { HoldToLight } from './HoldToLight.tsx'
import { Marks } from './Marks.tsx'
import { Night } from './Night.tsx'
import { isApp, keepAwake, remindBefore } from './native.ts'
import { dayOf } from './time.ts'
import type { Session } from './storage.ts'
import type { useRoom } from './useRoom.ts'
import { useVoice } from './useVoice.ts'
import { Wave } from './Wave.tsx'
import { words } from './words.ts'

const WRAP_UP_MS = 15 * 60_000
const NOTICE_MS = 4_000
const CLOSING_MS = 2 * 60_000

type Props = ReturnType<typeof useRoom> & {
  session: Session
  onCancel: () => void
  /** To the other circles. My place here stays. */
  onAll: () => void
  /** After good night: to this evening's page, or to the first screen. */
  onDiary: (entryId: string) => void
  onDone: () => void
  /** The next evening, on the night screen. */
  next: ReactNode
  /** Shown until my lamp is lit, and again after good night. */
  tabs: ReactNode
  /** Absent for everyone but the owner. */
  onOwner?: () => void
}

export function RoomView({ room, online, notice, send, now, session, onCancel, onAll, onDiary, onDone, next, tabs, onOwner }: Props) {
  const time = useClock(now)
  const phase = room ? phaseAt(room.circle, time) : null
  const me = room?.people.find((p) => p.id === room.me.id)
  const lit = me?.lit ?? false
  const out = me?.out ?? false

  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set())
  const [opened, setOpened] = useState<string | null>(null)
  const soundOn = useSoundOn()
  const mic = room?.mic ?? null
  const talking = mic?.status === 'held'
  const { moment, answered, answer } = useSpokenMoment(room?.moments ?? null, hidden, now, talking)
  const [leaving, setLeaving] = useState(false)
  /** Going to bed before the others: the same farewell, only sooner. */
  const [finishing, setFinishing] = useState(false)
  const voice = useVoice({
    session,
    online,
    active: mic !== null && lit && !out && !leaving && (phase === 'silence' || phase === 'circle'),
    mic,
    meId: room?.me.id ?? null,
    people: room?.people ?? [],
    hidden,
    send,
  })

  useVisibleArea()
  const staying = lit && !out && !leaving && phase !== 'closed'
  useWakeLock(staying)
  useEffect(() => {
    if (!staying) return
    void keepAwake(true)
    return () => void keepAwake(false)
  }, [staying])
  useBells(phase, lit && !out && !leaving)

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
  const myEntry = room && entryId(room.circle.id, room.me.id)
  const diary = useDiary()
  const entry = diary.entries.find((e) => e.id === myEntry)
  useEffect(() => {
    if (room && lit) keepCircle(room.circle, room.me.id, room.moments)
  }, [room, lit])
  const ended = entry?.endedAt ?? null
  const agreed = useSharedMarks(entry)
  const goodNight = useCallback(() => {
    if (myEntry && ended === null) updateEntry(myEntry, { endedAt: now() })
    setLeaving(true)
    ring(130, 0.16)
    navigator.vibrate?.(60)
  }, [now, myEntry, ended])
  // Leaving is instant here. The others learn about it as soon as there is a connection.
  useEffect(() => {
    if (leaving && online && lit && !out) send({ type: 'goodnight', marks: agreed })
  }, [leaving, online, lit, out, agreed, send])
  useEffect(() => {
    if (online && phase === 'farewell' && lit && !out && !leaving && agreed !== undefined)
      send({ type: 'marks', marks: agreed })
  }, [online, phase, lit, out, leaving, agreed, send])
  const parting = staying && (phase === 'farewell' || finishing)
  useFaceDown(parting, goodNight)

  const heardAt = notice?.kind === 'heard' ? notice.at : 0
  const freshNotice = notice && Date.now() - notice.at < NOTICE_MS ? notice : null

  if (!room || !phase || !me) {
    return (
      <main className="screen">
        {!online && <Reconnecting />}
        <div className="field" />
        {tabs}
      </main>
    )
  }
  if (out || leaving || phase === 'closed') {
    const gone = out || phase === 'closed'
    return <Night practice={room.circle.kind === 'practice'} entry={entry} exits={gone ? { onDiary, onHome: onDone, next, tabs } : undefined} />
  }

  const marks = boundaries(room.circle)
  const untilStart = marks ? marks.silenceAt - time : null
  const breathingFrom = lit && (phase === 'gather' || phase === 'silence') ? room.circle.startsAt : null
  const speaking = lit && phase === 'circle' && !talking ? moment : null
  const holder = phase === 'circle' && talking ? room.people.find((p) => p.id === mic.holderId) : undefined
  const { startsAt, farewellAt, kind } = room.circle
  const lastCall = startsAt !== null && time >= planFarewell(kind, startsAt)
  const untilFarewell = farewellAt === null ? null : farewellAt - time
  const person = room.people.find((p) => p.id === opened)
  const solo = room.circle.solo
  const hosting = lit && room.me.role !== 'member'
  const company = room.people.filter((p) => p.lit && !p.out).length
  const early = (
    <button type="button" className="quiet" onClick={() => {
      // Also when it is only being asked for: nobody is heard from the farewell.
      if (mic) voice.putDown()
      setFinishing(true)
    }}>
      {words.circle.leave}
    </button>
  )

  return (
    <main className="screen" data-phase={parting ? 'farewell' : phase}>
      <Field
        people={room.people}
        meId={me.id}
        breathingFrom={breathingFrom}
        now={now}
        speakerId={holder?.id ?? speaking?.personId ?? null}
        hidden={hidden}
        flare={heardAt}
        onPerson={setOpened}
      />
      {!online && <Reconnecting />}
      {online && lit && (!soundOn || voice.blocked) && !parting && (
        <button
          type="button"
          className="quiet sound"
          onClick={() => {
            unlockSound()
            voice.unblock()
          }}
        >
          {words.sound}
        </button>
      )}

      <section className="panel" aria-live="polite">
        {phase === 'booking' && untilStart !== null && (
          <>
            <h1>{words.booked.title(dayOf(startsAt ?? time, time), me.name)}</h1>
            <p>
              {untilStart < WRAP_UP_MS
                ? words.booked.wrapUp(duration(untilStart))
                : words.booked.startsIn(duration(untilStart))}
            </p>
            {isApp() && startsAt !== null ? (
              <Reminder circleId={room.circle.id} startsAt={startsAt} />
            ) : (
              <>
                <a className="button" href={`/api/circles/${room.circle.id}/calendar.ics`}>
                  {words.booked.calendar}
                </a>
                <p className="aside">{words.booked.calendarHint}</p>
              </>
            )}
            <Invite circleId={room.circle.id} />
            <div className="two">
              <button type="button" className="quiet" onClick={onAll}>
                {words.circles.all}
              </button>
              <button type="button" className="quiet" onClick={onCancel}>
                {words.booked.cancel}
              </button>
            </div>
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
            {!solo && <p className="aside">{words.gather.noRush}</p>}
            {kind === 'evening' && phase === 'gather' && <Invite circleId={room.circle.id} />}
            <div className="two">
              {!solo && (
                <button type="button" className="quiet" onClick={onAll}>
                  {words.circles.all}
                </button>
              )}
              <button type="button" className="quiet" onClick={onCancel}>
                {kind === 'evening' ? words.gather.notTonight : words.gather.notNow}
              </button>
            </div>
          </>
        )}

        {phase === 'gather' && lit && !parting && untilStart !== null && (
          <>
            <h1>{words.gather.lit}</h1>
            <p>{words.gather.waiting(duration(untilStart))}</p>
            {entry && (
              <Marks
                label={words.marks.before}
                value={entry.before}
                onChange={(before) => updateEntry(entry.id, { before })}
              />
            )}
            {!diary.kept && <p className="aside">{words.diary.notKept}</p>}
            {early}
          </>
        )}

        {phase === 'silence' && lit && !parting && (
          <>
            {/* A screen reader would announce every breath into the silence. */}
            <h1 aria-hidden="true">
              {breathingFrom !== null && breathAt(breathingFrom, time).rising ? words.silence.in : words.silence.out}
            </h1>
            <p>{words.silence.hint}</p>
            {early}
          </>
        )}

        {phase === 'circle' && lit && !parting && (
          <>
            {holder ? (
              <div className="spoken">
                <h1>{voice.mine ? words.mic.mine : hidden.has(holder.id) ? words.mic.someone : words.mic.speaking(holder.name)}</h1>
                {!voice.mine && holder.host && !hidden.has(holder.id) && <span className="badge">{words.person.host}</span>}
                <p>{!voice.mine ? words.circle.meanwhile : voice.open ? (company === 1 ? words.mic.alone : words.mic.open) : words.mic.opening}</p>
                {voice.mine && voice.level && <Wave level={voice.level} />}
                {voice.mine && voice.turnsOffIn !== null ? (
                  <>
                    <p className="still-there">{words.mic.stillThere(duration(voice.turnsOffIn))}</p>
                    <button type="button" className="button" onClick={voice.stay}>
                      {words.mic.stay}
                    </button>
                  </>
                ) : (
                  voice.mine &&
                  untilFarewell !== null &&
                  untilFarewell < CLOSING_MS && <p className="aside">{words.mic.closing(duration(untilFarewell))}</p>
                )}
              </div>
            ) : speaking ? (
              <Spoken
                key={speaking.id}
                moment={speaking}
                name={speaking.personId === me.id ? words.person.you : nameOf(room.people, speaking.personId)}
                mine={speaking.personId === me.id}
                host={room.people.some((p) => p.id === speaking.personId && p.host)}
                answered={answered}
                onHear={() => {
                  if (send({ type: 'heard', momentId: speaking.id })) answer()
                }}
              />
            ) : (
              <div className="spoken">
                <h1>{words.circle.title}</h1>
                <p>{company === 1 ? words.circle.alone : company === 2 ? words.circle.two : words.circle.quiet}</p>
              </div>
            )}
            {mic && !solo && (
              <div className="mic">
                {voice.mine ? (
                  <button type="button" className="primary" onClick={voice.putDown}>
                    {words.mic.putDown}
                  </button>
                ) : talking ? null : lastCall ? (
                  <p className="aside">{words.mic.lastCall}</p>
                ) : mic.status === 'off' ? (
                  <p className="aside">{words.mic.off}</p>
                ) : (
                  <button
                    type="button"
                    className="primary"
                    disabled={!online || !voice.connected || voice.asking || mic.status !== 'free'}
                    onClick={voice.take}
                  >
                    {voice.asking
                      ? words.mic.asking
                      : !voice.connected
                        ? words.mic.connecting
                        : mic.status === 'free'
                          ? words.mic.take
                          : words.mic.settling}
                  </button>
                )}
                {voice.problem && !talking && <p className="aside">{words.mic[voice.problem]}</p>}
              </div>
            )}
            {/* Whoever speaks doesn't write, but their unfinished words are kept. */}
            <div className="writing" hidden={voice.mine}>
              <Composer
                left={room.me.momentsLeft}
                online={online}
                arrived={(id) => room.moments.some((m) => m.id === `${me.id}.${id}`)}
                refusedAt={notice?.kind === 'error' ? notice.at : 0}
                onShare={(id, text) => send({ type: 'moment', id, text })}
              />
            </div>
            {early}
          </>
        )}

        {parting && (
          <>
            <h1>{words.farewell.title}</h1>
            {entry && (
              <>
                <Marks
                  label={words.marks.after}
                  value={entry.after}
                  onChange={(after) => updateEntry(entry.id, { after })}
                />
                <label className="text-field">
                  {words.diary.takingQuestion}
                  <input
                    value={entry.taking}
                    maxLength={LIMITS.taking}
                    onChange={(event) => updateEntry(entry.id, { taking: event.target.value })}
                  />
                </label>
              </>
            )}
            <p>{isTouch() ? words.farewell.text : words.farewell.textDesktop}</p>
            <button type="button" className="primary" onClick={goodNight}>
              {words.farewell.button}
            </button>
            {phase !== 'farewell' && (
              <button type="button" className="quiet" onClick={() => setFinishing(false)}>
                {words.farewell.stay}
              </button>
            )}
            {/* Before the circle there is no total to count them in. */}
            {(phase === 'circle' || phase === 'farewell') && entry && entry.before !== null && entry.after !== null && (
              <label className="check aside">
                <input
                  type="checkbox"
                  checked={entry.counted === true}
                  onChange={(event) => updateEntry(entry.id, { counted: event.target.checked })}
                />
                {words.marks.count}
              </label>
            )}
            {!diary.kept && <p className="aside">{words.diary.notKept}</p>}
          </>
        )}

        {freshNotice && (
          <p className="notice" role="status" data-kind={freshNotice.kind}>
            {freshNotice.code
              ? words.errors[freshNotice.code]
              : freshNotice.kind === 'reported'
                ? words.person.reported
                : words.circle.heardMine}
          </p>
        )}
      </section>
      {!lit && tabs}

      {person && (
        <PersonSheet
          key={person.id}
          person={person}
          mine={person.id === me.id}
          moments={room.moments.filter((m) => m.personId === person.id)}
          online={online}
          canReport={!solo && lit && person.lit}
          onOwner={onOwner}
          // The owner may act on anyone; a host, only on those who don't host.
          canRemove={hosting && (room.me.role === 'owner' || !person.host)}
          speaking={mic?.status === 'held' && mic.holderId === person.id}
          send={send}
          onHide={() => {
            setHidden(new Set([...hidden, person.id]))
            setOpened(null)
          }}
          onClose={() => setOpened(null)}
        />
      )}
    </main>
  )
}

interface SheetProps {
  person: Person
  mine: boolean
  moments: Moment[]
  online: boolean
  canReport: boolean
  onOwner?: () => void
  canRemove: boolean
  speaking: boolean
  send: (message: ClientMessage) => boolean
  onHide: () => void
  onClose: () => void
}

function PersonSheet(props: SheetProps) {
  const { person, mine, moments, online, canReport, onOwner, canRemove, speaking, send, onHide, onClose } = props
  const [step, setStep] = useState<'look' | 'report' | 'remove'>('look')
  const [note, setNote] = useState('')
  const name = mine ? words.person.you : person.name

  const report = (event: FormEvent) => {
    event.preventDefault()
    if (!send({ type: 'report', personId: person.id, note: note.trim() })) return
    // Whoever can still act must not lose sight of the person.
    if (canRemove) setStep('look')
    else onHide()
  }

  return (
    <div className="sheet" role="dialog" aria-label={person.name}>
      <h2>
        {name}
        {person.host && <span className="badge">{words.person.host}</span>}
      </h2>
      {step === 'look' && (
        <>
          <PersonMoments moments={moments} />
          {canRemove && !mine && speaking && (
            <button
              type="button"
              className="button"
              disabled={!online}
              onClick={() => {
                if (send({ type: 'quiet', personId: person.id })) onClose()
              }}
            >
              {words.person.mute}
            </button>
          )}
          {canRemove && !mine && (
            <button type="button" className="button danger" onClick={() => setStep('remove')}>
              {words.person.remove}
            </button>
          )}
          {!mine && (
            <button type="button" className="quiet" onClick={onHide}>
              {words.person.hide}
            </button>
          )}
          {canReport && !mine && !person.owner && (
            <button type="button" className="quiet" onClick={() => setStep('report')}>
              {words.person.report}
            </button>
          )}
          {canReport && !mine && person.owner && <p className="aside">{words.person.ownerNote}</p>}
          {onOwner && (
            <button
              type="button"
              className="quiet"
              onClick={() => {
                onClose()
                onOwner()
              }}
            >
              {words.person.ownerPage}
            </button>
          )}
          <button type="button" className="button" onClick={onClose}>
            {words.person.close}
          </button>
        </>
      )}
      {step === 'report' && (
        <form className="composer" onSubmit={report}>
          <p>{canRemove ? words.person.reportHintHost : words.person.reportHint}</p>
          <label className="text-field">
            {words.person.reportNote}
            <textarea value={note} rows={3} maxLength={LIMITS.report} onChange={(event) => setNote(event.target.value)} />
          </label>
          <div>
            <button type="button" className="quiet" onClick={() => setStep('look')}>
              {words.person.back}
            </button>
            <button type="submit" className="button" disabled={!online}>
              {words.person.reportSend}
            </button>
          </div>
        </form>
      )}
      {step === 'remove' && (
        <>
          <p>{words.person.removeSure(person.name)}</p>
          <button
            type="button"
            className="button danger"
            disabled={!online}
            onClick={() => {
              if (send({ type: 'remove', personId: person.id })) onClose()
            }}
          >
            {words.person.removeYes}
          </button>
          <button type="button" className="button" onClick={() => setStep('look')}>
            {words.person.back}
          </button>
        </>
      )}
    </div>
  )
}

/** In the app the phone itself reminds, without being asked to. */
function Reminder({ circleId, startsAt }: { circleId: string; startsAt: number }) {
  const [set, setSet] = useState<boolean | null>(null)
  const ask = useCallback(() => void remindBefore(circleId, startsAt).then(setSet), [circleId, startsAt])
  useEffect(ask, [ask])
  return (
    <>
      {set === false && (
        <button type="button" className="button" onClick={ask}>
          {words.booked.remind}
        </button>
      )}
      {set !== null && (
        <p className="aside" role="status">
          {set ? words.booked.reminderSet : words.booked.reminderRefused}
        </p>
      )}
    </>
  )
}

interface SpokenProps {
  moment: Moment
  name: string
  mine: boolean
  host: boolean
  answered: boolean
  onHear: () => void
}

function Spoken({ moment, name, mine, host, answered, onHear }: SpokenProps) {
  return (
    <figure className="spoken">
      <blockquote data-long={moment.text.length > 90}>{moment.text}</blockquote>
      <figcaption>
        <span>
          {name}
          {host && <span className="badge">{words.person.host}</span>}
        </span>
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
        <button type="submit" className="button" disabled={!text.trim() || sending !== null}>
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

function Reconnecting() {
  return (
    <p className="reconnecting" role="status">
      {words.reconnecting}
    </p>
  )
}

export function Removed({ onBack }: { onBack: () => void }) {
  return (
    <main className="screen">
      <section className="panel">
        <h1>{words.removed}</h1>
        <button type="button" className="button" onClick={onBack}>
          {words.removedBack}
        </button>
      </section>
    </main>
  )
}

export function Replaced({ onContinue, tabs }: { onContinue: () => void; tabs: ReactNode }) {
  return (
    <main className="screen">
      <div className="field" />
      <section className="panel">
        <h1>{words.replaced.title}</h1>
        <button type="button" className="primary" onClick={onContinue}>
          {words.replaced.button}
        </button>
      </section>
      {tabs}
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

/** What the server may know: nothing was ever agreed (undefined), consent was taken back (null), or the two marks. */
function useSharedMarks(entry: Entry | undefined): SharedMarks | undefined {
  const { before = null, after = null, counted = null } = entry ?? {}
  return useMemo(() => {
    if (counted === null) return undefined
    return counted && before !== null && after !== null ? { before, after } : null
  }, [before, after, counted])
}

const RECENT_MS = 20_000

/** Shows moments one at a time, so that everyone gets the room to be read. */
function useSpokenMoment(
  moments: Moment[] | null,
  hidden: ReadonlySet<string>,
  now: () => number,
  paused: boolean,
) {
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
    if (!paused && !current && waiting.some((m) => !seen.current.has(m.id))) advance()
  }, [paused, current, waiting, advance])
  useEffect(() => {
    if (paused || !current) return
    const behind = queue.current.filter((m) => !seen.current.has(m.id)).length
    const comfortable = Math.min(5_000 + current.text.length * 55, 16_000)
    const timer = setTimeout(advance, behind > 3 ? Math.max(comfortable / 2, 3_000) : comfortable)
    return () => clearTimeout(timer)
  }, [paused, current, advance])

  // What has been taken out of the circle leaves the screen at once, not when its turn ends.
  const withdrawn = current !== null && !(moments ?? []).some((m) => m.id === current.id)
  useEffect(() => {
    if (withdrawn) setCurrent(null)
  }, [withdrawn])

  const visible = current && !withdrawn && !hidden.has(current.personId) ? current : null
  return { moment: visible, answered, answer: () => setAnswered(true) }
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
