import { useCallback, useEffect, useState } from 'react'
import { deleteAccount, loadAccount, signOut, useAccount } from './account.ts'
import { AccountPage } from './AccountPage.tsx'
import { cancelBooking } from './api.ts'
import { boundaries } from '../shared/phase.ts'
import { morningAfter, nightOf } from './diary.ts'
import { dropDiary, leaveDiary, useDiaryAccount } from './diary-sync.ts'
import { DiaryPage } from './DiaryPage.tsx'
import { Home } from './Home.tsx'
import { OwnerPage } from './OwnerPage.tsx'
import { Night, Removed, Replaced, RoomView } from './RoomView.tsx'
import { type Session, sessionSlot } from './storage.ts'
import { useRoom } from './useRoom.ts'
import { words } from './words.ts'

export function App() {
  const { account, failed } = useAccount()
  useDiaryAccount(account === undefined ? undefined : (account?.id ?? null))
  const [saved, setSaved] = useState<Session | null>(() => sessionSlot.read())
  // Somebody else's place is never used, not even before it is thrown away.
  // A guest keeps only a practice for one. A session saved before there were accounts is dropped too.
  const theirs = saved !== null && saved.accountId !== null && !(account && saved.accountId === account.id)
  const session = account === undefined || theirs ? null : saved
  /** When the morning comes, or null while it isn't night. */
  const [morningAt, setMorningAt] = useState<number | null>(null)
  const [page, setPage] = useState<'diary' | 'you' | 'owner' | null>(null)
  /** Where "Back" from the diary leads. */
  const [under, setUnder] = useState<'you' | null>(null)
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
    setPage(null)
    enter(null)
  }, [room.end, enter])

  const circle = room.room?.circle
  const wasThere = room.room?.people.find((p) => p.id === room.room?.me.id)?.lit ?? false
  useEffect(() => {
    if (room.end !== 'unknown' && room.end !== 'over') return
    // Whoever was in the circle goes to sleep. Whoever missed it is shown the next one.
    const closedAt = circle && boundaries(circle)?.closedAt
    // The phone may have slept through the end. Then the morning is already here.
    // Or it dropped the page, and only the diary remembers the evening.
    const morning = wasThere && closedAt ? closedAt + nightOf(circle.kind === 'practice') : session && morningAfter(session.circleId)
    if (morning && Date.now() < morning) setMorningAt(morning)
    enter(null)
    // The circle may have been counted.
    void loadAccount()
  }, [room.end, wasThere, circle, session, enter])

  useEffect(() => {
    if (morningAt === null) return
    // A phone asleep on the table runs no timers: look at the clock again when it is picked up.
    const look = () => Date.now() >= morningAt && setMorningAt(null)
    const timer = setInterval(look, 1_000)
    document.addEventListener('visibilitychange', look)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', look)
    }
  }, [morningAt])

  const leave = useCallback(
    async (force: boolean) => {
      // Unsent entries are erased only when the server can also end the session.
      if (force && !(await loadAccount())) return 'failed'
      if ((await leaveDiary(force)) === 'unsent') return 'unsent'
      if (!(await signOut())) return 'failed'
      enter(null)
      setPage(null)
      return 'done'
    },
    [enter],
  )
  const forget = useCallback(
    () =>
      deleteAccount(() => {
        dropDiary()
        enter(null)
        setPage(null)
      }),
    [enter],
  )
  const read = (from: 'you' | null) => {
    setUnder(from)
    setPage('diary')
  }

  if (removed || room.end === 'removed') return <Removed />
  if (morningAt !== null) return <Night />
  if (account === undefined) return failed ? <Unreachable /> : <main className="screen" />
  if (page === 'diary') return <DiaryPage onBack={() => setPage(under)} />
  if (page === 'you' && account) {
    return (
      <AccountPage
        account={account}
        onRead={() => read('you')}
        onBack={() => setPage(null)}
        onSignOut={leave}
        onDelete={forget}
      />
    )
  }
  if (page === 'owner' && account?.role === 'owner') return <OwnerPage onBack={() => setPage(null)} />
  const onYou = () => setPage('you')
  const onOwner = () => setPage('owner')
  if (!session) return <Home onBooked={enter} onRead={() => read(null)} onYou={onYou} onOwner={onOwner} />
  if (room.end === 'replaced') return <Replaced onContinue={room.reconnect} />
  return (
    <RoomView
      {...room}
      session={session}
      onRead={() => read(null)}
      onYou={account ? onYou : undefined}
      onOwner={account?.role === 'owner' ? onOwner : undefined}
      onCancel={async () => {
        if (await cancelBooking(session.key)) enter(null)
      }}
    />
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
