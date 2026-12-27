import { useCallback, useEffect, useState } from 'react'
import { type SignInError, backFromGoogle, deleteAccount, loadAccount, signOut, useAccount } from './account.ts'
import { AccountPage } from './AccountPage.tsx'
import { Agreement } from './Agreement.tsx'
import { type Refusal, book, cancelBooking, enterAgain, makeCircle, practice } from './api.ts'
import { CircleList, CirclePage, MakeCircle } from './Circles.tsx'
import { boundaries, phaseAt } from '../shared/phase.ts'
import { morningAfter, nightOf, pageOf, useDiary } from './diary.ts'
import { dropDiary, leaveDiary, useDiaryAccount } from './diary-sync.ts'
import { DiaryPage, EntryPage } from './DiaryPage.tsx'
import { Film } from './Film.tsx'
import { Home } from './Home.tsx'
import { OwnerPage } from './OwnerPage.tsx'
import { NextEvening, Night } from './Night.tsx'
import { Removed, Replaced, RoomView } from './RoomView.tsx'
import { Tabs } from './Screens.tsx'
import { SignIn } from './SignIn.tsx'
import { type Session, sessionSlot } from './storage.ts'
import { forgetAllReminders, forgetReminders, onLinkBack } from './native.ts'
import { forgetCircle, rememberCircle, useNav } from './nav.ts'
import { setPhoneReminders, usePlannedReminders } from './reminders.ts'
import { useCircles } from './useCircles.ts'
import { useRoom } from './useRoom.ts'
import { words } from './words.ts'

/** How long the offer of another evening stays on the screen. */
const SKIPPED_MS = 10 * 60_000

export function App() {
  const { account, failed, film } = useAccount()
  const { entries } = useDiary()
  useDiaryAccount(account === undefined ? undefined : (account?.diary ?? null))
  const [saved, setSaved] = useState<Session | null>(() => sessionSlot.read())
  // Somebody else's place is never used, not even before it is thrown away.
  // A guest keeps only a practice for one. A session saved before there were accounts is dropped too.
  const theirs = saved !== null && saved.accountId !== null && !(account && saved.accountId === account.id)
  const session = account === undefined || theirs ? null : saved
  /** The night after a circle, or after a place given up, until its morning comes, and whose night it is. */
  const [lastNight, setNight] = useState<{ until: number; practice: boolean; skipped?: boolean; circleId: string; startsAt: number | null; of: string | null } | null>(null)
  const me = account?.id ?? null
  const night = lastNight?.of === me ? lastNight : null
  const { place, open, swap, toTab, home, back, hold } = useNav()
  /** Asks about the circle on the screen anew. */
  const [tries, setTries] = useState(0)
  const [removed, setRemoved] = useState(false)
  const room = useRoom(session)
  /** Google has sent the person back without letting them in: the sign-in screen says so. */
  const [refused, setRefused] = useState<{ error: SignInError } | null>(() => {
    const error = new URLSearchParams(location.search).get('error')
    return error === null ? null : { error: error === 'slow-down' ? error : 'google' }
  })
  useEffect(() => {
    // In the app the person may still be on their way into a circle, with the sign-in screen open there.
    if (refused && !place.agree) toTab('you')
  }, [refused, toTab])
  const said = useCallback(() => setRefused(null), [])
  useEffect(() => {
    onLinkBack(async (link) => {
      const error = await backFromGoogle(link)
      if (error) setRefused({ error })
    })
  }, [])
  // What one person was doing here is nothing to the next.
  useEffect(() => {
    if (account === undefined) return
    forgetCircle()
    if (account) setRefused(null)
  }, [account?.id, account === undefined])

  const enter = useCallback((next: Session | null) => {
    sessionSlot.write(next)
    setSaved(next)
  }, [])
  useEffect(() => {
    if (account !== undefined && theirs) enter(null)
  }, [account, theirs, enter])

  useEffect(() => {
    if (room.end !== 'removed') return
    setRemoved(true)
    home()
    if (session) void forgetReminders(session.circleId)
    enter(null)
  }, [room.end, session, enter, home])

  // Deleted on another device while it was open here: its step of the history goes too.
  const gone = account !== undefined && place.entry !== undefined && !entries.some((e) => e.id === place.entry)
  useEffect(() => {
    if (gone) back()
  }, [gone, back])

  const circle = room.room?.circle
  const left = room.room?.people.find((p) => p.id === room.room?.me.id)?.out ?? false
  const wasThere = room.room?.people.find((p) => p.id === room.room?.me.id)?.lit ?? false
  useEffect(() => {
    if (room.end !== 'unknown' && room.end !== 'over') return
    // Whoever was in the circle goes to sleep. Whoever missed it is shown the next one.
    const closedAt = circle && boundaries(circle)?.closedAt
    // The phone may have slept through the end. Then the morning is already here.
    // Or it dropped the page, and only the diary remembers the evening.
    // A circle that has ended says 'over'. An unknown key means signed out or moved to another device: no night yet.
    const page = session ? pageOf(session.circleId) : undefined
    const practice = circle ? circle.kind === 'practice' : (page?.practice ?? false)
    const until = wasThere && closedAt ? closedAt + nightOf(practice) : page && morningAfter(page)
    if (room.end === 'over' && session && until && Date.now() < until) setNight({ until, practice, circleId: session.circleId, startsAt: circle?.startsAt ?? null, of: me })
    enter(null)
    // The circle may have been counted.
    void loadAccount()
  }, [room.end, wasThere, circle, session, enter, me])

  useEffect(() => {
    if (night === null) return
    // A phone asleep on the table runs no timers: look at the clock again when it is picked up.
    const look = () => Date.now() >= night.until && setNight(null)
    const timer = setInterval(look, 1_000)
    document.addEventListener('visibilitychange', look)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', look)
    }
  }, [night])

  const leave = useCallback(
    async (force: boolean) => {
      const result = await leaveDiary(signOut, force)
      if (result !== 'done') return result
      setPhoneReminders(null)
      void forgetAllReminders()
      enter(null)
      home()
      return result
    },
    [enter, home],
  )
  const forget = useCallback(
    () =>
      deleteAccount(() => {
        dropDiary()
        setPhoneReminders(null)
        void forgetAllReminders()
        enter(null)
        home()
      }),
    [enter, home],
  )
  const over = circle ? phaseAt(circle, room.now()) === 'closed' : false
  const inside = session !== null && wasThere && !left && !over && room.end === null
  useEffect(() => hold(inside), [hold, inside])
  const seen = useCircles(account === undefined ? undefined : (account?.id ?? null), inside)
  const { circles, reload } = seen
  usePlannedReminders(circles, account)
  // A place taken or given up changes the list at once.
  useEffect(() => void reload(), [session, reload])

  if (removed || room.end === 'removed') return <Removed onBack={() => setRemoved(false)} />
  // While my lamp is lit, neither the menu nor the phone's "back" leads out of the room.
  const tab = inside ? 'circle' : place.tab
  const owning = place.owner && account?.role === 'owner' && <OwnerPage onBack={back} />
  // The owner may still be reading a report when the circle closes.
  if (owning && !(session && tab === 'circle')) return owning
  if (account === undefined) return failed ? <Unreachable /> : <main className="screen" />

  const settle = (next: Session) => {
    setNight(null)
    enter(next)
    home()
  }
  /** Into a place this person already has. */
  const comeIn = async (id: string) => {
    if (session?.circleId === id) return home()
    const result = await enterAgain(id)
    if ('key' in result) return settle({ circleId: id, key: result.key, accountId: account?.id ?? null })
    if (result.error === 'sign-in') return void loadAccount()
    // The circle's own page tells what has become of it.
    if (place.circle === id) setTries((n) => n + 1)
    else open({ tab: 'circle', circle: id })
  }
  const front = tab === 'circle' && Object.keys(place).length === 1
  const mine = (circles ?? []).filter((c) => c.mine === 'going' && c.kind === 'evening' && c.id !== session?.circleId)
  const tabs = (
    <Tabs
      current={tab}
      onOpen={toTab}
      waiting={front ? (session || night ? mine : []) : session && circle && !left ? [circle, ...mine] : mine}
      now={session ? room.now : seen.now}
      onEnter={comeIn}
    />
  )
  if (tab === 'diary') {
    const entry = entries.find((e) => e.id === place.entry)
    if (entry) return <EntryPage key={entry.id} entry={entry} onSwap={(id) => swap({ tab, entry: id })} onBack={back} tabs={tabs} />
    return <DiaryPage claim={account?.diary ?? null} onOpen={(id) => open({ tab, entry: id })} tabs={tabs} />
  }
  if (tab === 'you') {
    if (!account) return <SignIn failed={refused} onSaid={said} tabs={tabs} />
    return (
      <AccountPage
        key={account.id}
        account={account}
        onOwner={account.role === 'owner' ? () => open({ tab, owner: true }) : undefined}
        onSignOut={leave}
        onDelete={forget}
        tabs={tabs}
      />
    )
  }
  const onDiary = (id: string) => open({ tab: 'diary', entry: id })
  if (!inside && !front) {
    const { agree } = place
    if (agree) {
      if (!account && agree.to !== 'alone') return <SignIn failed={refused} onSaid={said} onLeave={() => agree.to === 'join' && rememberCircle(agree.circle)} onBack={back} />
      const claim = async (name: string) => {
        const result: { circleId?: string; key: string } | Refusal =
          agree.to === 'alone'
            ? await practice(name)
            : agree.to === 'make'
              ? await makeCircle(agree.startsAt, agree.open, name)
              : await book(agree.circle, name)
        if ('error' in result) {
          // The session ran out: asking again who this is brings the sign-in screen back.
          if (result.error === 'sign-in') await loadAccount()
          if (result.error === 'taken') await reload()
          return result
        }
        // The name is remembered for the next time.
        if (account && account.name !== name) void loadAccount()
        const circleId = agree.to === 'join' ? agree.circle : (result.circleId ?? '')
        settle({ circleId, key: result.key, accountId: agree.to === 'alone' ? null : (account?.id ?? null) })
        return null
      }
      return <Agreement key={`${me} ${account?.name}`} solo={agree.to === 'alone'} signedIn={!!account} known={account?.name ?? null} claim={claim} onCircle={(id) => open({ tab, circle: id })} onBack={back} />
    }
    if (place.make) {
      return (
        <MakeCircle
          circles={circles ?? []}
          now={seen.now}
          onNext={(startsAt, isOpen) => open({ tab, agree: { to: 'make', startsAt, open: isOpen } })}
          onCircle={(id) => open({ tab, circle: id })}
          onBack={back}
          tabs={tabs}
        />
      )
    }
    if (place.circle) {
      const id = place.circle
      return (
        <CirclePage
          key={`${id} ${me} ${tries}`}
          id={id}
          onJoin={() => open({ tab, agree: { to: 'join', circle: id } })}
          onEnter={() => comeIn(id)}
          onBack={back}
          tabs={tabs}
        />
      )
    }
    if (place.film && film) return <Film src={film} onBack={back} tabs={tabs} />
    if (place.list) {
      return (
        <CircleList
          circles={circles}
          now={seen.now}
          onCircle={(id) => open({ tab, circle: id })}
          onMake={() => open({ tab, make: true })}
          onBack={back}
          tabs={tabs}
        />
      )
    }
  }
  const last = circle && session ? { practice: circle.kind === 'practice', circleId: circle.id, startsAt: circle.startsAt } : night
  const next = last && account?.name && !account.blocked ? (
    <NextEvening circles={circles} after={last} now={seen.now()} name={account.name} reload={reload} />
  ) : null
  if (night && !session) {
    const { practice, skipped, circleId } = night
    return <Night practice={practice} skipped={skipped} entry={pageOf(circleId)} exits={{ onDiary, onHome: () => setNight(null), next, tabs }} />
  }
  if (!session) {
    return (
      <Home
        {...seen}
        onJoin={(id) => open({ tab, agree: { to: 'join', circle: id } })}
        onEnter={comeIn}
        onAlone={() => open({ tab, agree: { to: 'alone' } })}
        onAll={() => open({ tab, list: true })}
        onMake={() => open({ tab, make: true })}
        onMorning={onDiary}
        onFilm={() => open({ tab, film: true })}
        onSignIn={() => toTab('you')}
        tabs={tabs}
      />
    )
  }
  if (room.end === 'replaced') return <Replaced onContinue={room.reconnect} tabs={tabs} />
  return (
    <>
      {/* The voices go on while the owner looks at a report. */}
      <div style={{ display: owning ? 'none' : 'contents' }}>
        <RoomView
          key={session.circleId}
          {...room}
          session={session}
          tabs={tabs}
          onOwner={account?.role === 'owner' ? () => open({ tab: 'circle', owner: true }) : undefined}
          onDiary={onDiary}
          onDone={() => {
            enter(null)
            home()
          }}
          next={next}
          onAll={() => open({ tab, list: true })}
          onCancel={async () => {
            const result = await cancelBooking(session.key)
            if (result === 'failed') return
            void forgetReminders(session.circleId)
            if (result === 'cancelled' && circle?.kind === 'evening') {
              const { id, startsAt } = circle
              setNight({ until: Date.now() + SKIPPED_MS, practice: false, skipped: true, circleId: id, startsAt, of: me })
            }
            enter(null)
          }}
        />
      </div>
      {owning}
    </>
  )
}

function Unreachable() {
  return (
    <main className="screen">
      <section className="panel">
        <h1>{words.home.offline}</h1>
        <button type="button" className="primary" onClick={() => void loadAccount()}>
          {words.home.retry}
        </button>
      </section>
    </main>
  )
}
