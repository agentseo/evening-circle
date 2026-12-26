import { useCallback, useEffect, useState } from 'react'
import { cancelBooking } from './api.ts'
import { boundaries } from '../shared/phase.ts'
import { morningAfter, nightOf } from './diary.ts'
import { DiaryPage } from './DiaryPage.tsx'
import { Home } from './Home.tsx'
import { Night, Replaced, RoomView } from './RoomView.tsx'
import { type Session, sessionSlot } from './storage.ts'
import { useRoom } from './useRoom.ts'

export function App() {
  const [session, setSession] = useState<Session | null>(() => sessionSlot.read())
  /** When the morning comes, or null while it isn't night. */
  const [morningAt, setMorningAt] = useState<number | null>(null)
  const [reading, setReading] = useState(false)
  const room = useRoom(session)

  const enter = useCallback((next: Session | null) => {
    sessionSlot.write(next)
    setSession(next)
  }, [])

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

  if (morningAt !== null) return <Night />
  if (reading) return <DiaryPage onBack={() => setReading(false)} />
  if (!session) return <Home onBooked={enter} onRead={() => setReading(true)} />
  if (room.end === 'replaced') return <Replaced onContinue={room.reconnect} />
  return (
    <RoomView
      {...room}
      session={session}
      onRead={() => setReading(true)}
      onCancel={async () => {
        if (await cancelBooking(session.key)) enter(null)
      }}
    />
  )
}
