import { useCallback, useEffect, useState } from 'react'
import { deleteAccount, loadAccount, signOut, useAccount } from './account.ts'
import { AccountPage } from './AccountPage.tsx'
import { cancelBooking } from './api.ts'
import { boundaries } from '../shared/phase.ts'
import { morningAfter, nightOf, pageOf, useDiary } from './diary.ts'
import { dropDiary, leaveDiary, useDiaryAccount } from './diary-sync.ts'
import { DiaryPage, EntryPage } from './DiaryPage.tsx'
import { Home } from './Home.tsx'
import { OwnerPage } from './OwnerPage.tsx'
import { Night } from './Night.tsx'
import { Removed, Replaced, RoomView } from './RoomView.tsx'
import { Tabs } from './Screens.tsx'
import { SignIn } from './SignIn.tsx'
import { type Session, sessionSlot } from './storage.ts'
import { useNav } from './nav.ts'
import { useRoom } from './useRoom.ts'
import { words } from './words.ts'

export function App() {
  const { account, canSignIn, failed } = useAccount()
  const { entries } = useDiary()
  useDiaryAccount(account === undefined ? undefined : (account?.diary ?? null))
  const [saved, setSaved] = useState<Session | null>(() => sessionSlot.read())
  // Somebody else's place is never used, not even before it is thrown away.
  // A guest keeps only a practice for one. A session saved before there were accounts is dropped too.
  const theirs = saved !== null && saved.accountId !== null && !(account && saved.accountId === account.id)
  const session = account === undefined || theirs ? null : saved
  /** The night after a circle, until its morning comes. */
  const [night, setNight] = useState<{ until: number; practice: boolean; circleId: string } | null>(null)
  /** Said good night and went on to the first screen while the others are still sitting. */
  const [done, setDone] = useState<string | null>(null)
  const { place, open, toTab, home, back } = useNav()
  const [removed, setRemoved] = useState(false)
  const room = useRoom(session)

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
    enter(null)
  }, [room.end, enter, home])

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
    if (room.end === 'over' && session && until && Date.now() < until) setNight({ until, practice, circleId: session.circleId })
    enter(null)
    // The circle may have been counted.
    void loadAccount()
  }, [room.end, wasThere, circle, session, enter])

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
        enter(null)
        home()
      }),
    [enter, home],
  )
  if (removed || room.end === 'removed') return <Removed onBack={() => setRemoved(false)} />
  // While my lamp is lit, neither the menu nor the phone's "back" leads out of the room.
  const inside = session !== null && wasThere && !left
  const tab = inside ? 'circle' : place.tab
  const owning = place.owner && account?.role === 'owner' && <OwnerPage onBack={back} />
  // The owner may still be reading a report when the circle closes.
  if (owning && !(session && tab === 'circle')) return owning
  if (account === undefined) return failed ? <Unreachable /> : <main className="screen" />

  const tabs = <Tabs current={tab} onOpen={toTab} waiting={session && circle ? { circle, now: room.now } : null} />
  if (tab === 'diary') {
    const entry = entries.find((e) => e.id === place.entry)
    if (entry) return <EntryPage key={entry.id} entry={entry} onBack={back} tabs={tabs} />
    return <DiaryPage claim={account?.diary ?? null} onOpen={(id) => open({ tab, entry: id })} tabs={tabs} />
  }
  if (tab === 'you') {
    if (!account) return <SignIn canSignIn={canSignIn} tabs={tabs} />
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
  if (night) {
    return <Night practice={night.practice} entry={pageOf(night.circleId)} exits={{ onDiary, onHome: () => setNight(null), tabs }} />
  }
  if (!session) return <Home onBooked={enter} onMorning={onDiary} done={done} tabs={tabs} />
  if (room.end === 'replaced') return <Replaced onContinue={room.reconnect} tabs={tabs} />
  return (
    <>
      {/* The voices go on while the owner looks at a report. */}
      <div style={{ display: owning ? 'none' : 'contents' }}>
        <RoomView
          {...room}
          session={session}
          tabs={tabs}
          onOwner={account?.role === 'owner' ? () => open({ tab: 'circle', owner: true }) : undefined}
          onDiary={onDiary}
          onDone={() => {
            setDone(session.circleId)
            enter(null)
          }}
          onCancel={async () => {
            if (await cancelBooking(session.key)) enter(null)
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
