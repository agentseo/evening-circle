import type { ReactNode } from 'react'
import { phaseAt } from '../shared/phase.ts'
import type { Listed } from '../shared/protocol.ts'
import { useAccount } from './account.ts'
import { lastNight, useDiary } from './diary.ts'
import { Field } from './Field.tsx'
import { GetApp } from './GetApp.tsx'
import { when } from './time.ts'
import type { Circles } from './useCircles.ts'
import { words } from './words.ts'

const NOBODY = new Set<string>()
/** One lamp is always lit here: the light left on for whoever comes. */
const WELCOME = { id: 'welcome', name: '', lit: true, out: false, online: true, host: false, owner: false, level: 0 } as const

interface HomeProps extends Circles {
  onJoin: (circleId: string) => void
  onEnter: (circleId: string) => void
  onAlone: () => void
  onAll: () => void
  onMake: () => void
  /** Opens last night's page of the diary. */
  onMorning: (entryId: string) => void
  onFilm: () => void
  onSignIn: () => void
  tabs: ReactNode
}

/** Mine first, then the nearest one I could join, then one I have already left. */
const nearest = (circles: Listed[]) =>
  circles.find((c) => c.mine === 'going') ?? circles.find((c) => c.mine === null) ?? circles[0]

export function Home({ circles, offline, now, reload, onJoin, onEnter, onAlone, onAll, onMake, onMorning, onFilm, onSignIn, tabs }: HomeProps) {
  const { account, canSignIn, film } = useAccount()
  const { entries } = useDiary()
  const last = lastNight(entries, Date.now())
  const morning = last && !last.morning.trim() && (
    <button type="button" className="button" onClick={() => onMorning(last.id)}>
      {words.home.morning}
    </button>
  )
  const alone = (className: string) => (
    <button type="button" className={className} onClick={onAlone}>
      {words.home.alone}
    </button>
  )
  // Whoever has an account knows what this is.
  const watch = !account && film && (
    <button type="button" className="quiet" onClick={onFilm}>
      {words.home.film}
    </button>
  )
  const unreachable = offline && !circles
  if (!circles && !unreachable) {
    return (
      <main className="screen">
        <div className="field" />
        {tabs}
      </main>
    )
  }

  const circle = circles && nearest(circles)
  // The people already coming are shown as unlit lamps, without names.
  const coming = Array.from({ length: circle?.booked ?? 0 }, (_, i) => ({
    id: `coming-${i}`,
    name: '',
    lit: false,
    out: false,
    online: true,
    host: false,
    owner: false,
    level: 0 as const,
  }))
  const others = (circles?.length ?? 0) - 1

  return (
    <main className="screen front">
      <Field people={[WELCOME, ...coming]} meId={WELCOME.id} breathingFrom={null} now={Date.now} speakerId={null} hidden={NOBODY} flare={0} />
      {!account && canSignIn && (
        <button type="button" className="button corner" onClick={onSignIn}>
          {words.home.signIn}
        </button>
      )}
      <section className="panel">
        {unreachable ? (
          <>
            <h1>{words.home.offline}</h1>
            <button type="button" className="primary" onClick={reload}>
              {words.home.retry}
            </button>
          </>
        ) : (
          <>
            {circle ? (
              <Nearest circle={circle} now={now()} guest={!account} alone={alone} watch={watch} onJoin={onJoin} onEnter={onEnter} />
            ) : (
              <>
                <h1>{words.home.none}</h1>
                <p>{words.home.noneHint}</p>
                {alone('primary')}
                {watch}
              </>
            )}
            <div className="two">
              {others > 0 && (
                <button type="button" className="button" onClick={onAll}>
                  {words.circles.all}
                </button>
              )}
              <button type="button" className="button" onClick={onMake}>
                {words.circles.make}
              </button>
            </div>
          </>
        )}
        {morning}
        {!unreachable && <GetApp />}
      </section>
      {tabs}
    </main>
  )
}

interface NearestProps {
  circle: Listed
  now: number
  guest: boolean
  alone: (className: string) => ReactNode
  watch: ReactNode
  onJoin: (circleId: string) => void
  onEnter: (circleId: string) => void
}

function Nearest({ circle, now, guest, alone, watch, onJoin, onEnter }: NearestProps) {
  const { id, mine, kind, startsAt, booked } = circle
  const phase = phaseAt(circle, now)
  const begun = phase === 'silence' || phase === 'circle'
  const practice = kind === 'practice'
  // With no evening planned, a guest has only the practice for one to go straight into.
  const aloneFirst = practice && guest
  const going = mine === 'going'
  return (
    <>
      <h1>{practice || startsAt === null ? words.home.practice : when(startsAt, now)}</h1>
      <p>{practice ? words.home.practiceInvitation : words.home.invitation}</p>
      <p className="aside">
        {mine === 'left'
          ? words.home.done
          : begun
            ? words.home.begun
            : going
              ? words.circles.withMe(booked - 1)
              : words.home.coming(booked)}
      </p>
      {mine === null && !practice && <p className="aside">{words.home.free}</p>}
      {aloneFirst && alone('primary')}
      {mine !== 'left' && (
        <button type="button" className={aloneFirst ? 'button' : 'primary'} onClick={() => (going ? onEnter(id) : onJoin(id))}>
          {going ? words.circles.comeIn : words.home.join}
        </button>
      )}
      {guest && (
        <div className="hints">
          {watch}
          {!aloneFirst && alone('quiet')}
        </div>
      )}
    </>
  )
}
