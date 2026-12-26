import { useCallback, useEffect, useState } from 'react'
import { cancelBooking } from './api.ts'
import { Home } from './Home.tsx'
import { Night, Replaced, RoomView } from './RoomView.tsx'
import { type Session, sessionSlot } from './storage.ts'
import { useRoom } from './useRoom.ts'

export function App() {
  const [session, setSession] = useState<Session | null>(() => sessionSlot.read())
  const [night, setNight] = useState(false)
  const room = useRoom(session)

  const enter = useCallback((next: Session | null) => {
    sessionSlot.write(next)
    setSession(next)
  }, [])

  const wasThere = room.room?.people.find((p) => p.id === room.room?.me.id)?.lit ?? false
  useEffect(() => {
    if (room.end !== 'unknown' && room.end !== 'over') return
    // Whoever was in the circle goes to sleep. Whoever missed it is shown the next one.
    if (room.end === 'over' && wasThere) setNight(true)
    enter(null)
  }, [room.end, wasThere, enter])

  if (night) return <Night />
  if (!session) return <Home onBooked={enter} />
  if (room.end === 'replaced') return <Replaced onContinue={room.reconnect} />
  return (
    <RoomView
      {...room}
      session={session}
      onCancel={async () => {
        if (await cancelBooking(session.key)) enter(null)
      }}
    />
  )
}
