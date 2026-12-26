import { type ReactNode, useState } from 'react'
import type { Listed } from '../shared/protocol.ts'
import { type BookingError, book } from './api.ts'
import type { Entry } from './diary.ts'
import { remindBefore } from './native.ts'
import { dayOf, timeOf } from './time.ts'
import { words } from './words.ts'

interface NightProps {
  practice: boolean
  /** They gave up their place, so there was no evening. */
  skipped?: boolean
  /** This evening's page of the diary. */
  entry: Entry | undefined
  /** Absent until the circle knows that I have left. */
  exits?: { onDiary: (entryId: string) => void; onHome: () => void; next: ReactNode; tabs: ReactNode }
}

/** The end of the evening: dark, and it says what has been kept and what comes next. */
export function Night({ practice, skipped = false, entry, exits }: NightProps) {
  return (
    <main className="screen night">
      <section>
        <h1>{skipped ? words.night.skipped : words.night.title}</h1>
        <p>{skipped ? words.night.skippedHint : practice ? words.night.practice : words.night.over}</p>
        {entry && <p>{practice ? words.night.inDiary : words.night.morning}</p>}
        {exits?.next}
        {exits && entry && (
          <button type="button" className="button" onClick={() => exits.onDiary(entry.id)}>
            {words.night.diary}
          </button>
        )}
        {exits && (
          <button type="button" className="quiet" onClick={exits.onHome}>
            {words.night.home}
          </button>
        )}
      </section>
      {exits?.tabs}
    </main>
  )
}

/** Tonight is over, so the next evening begins after a night's sleep. */
const REST_MS = 8 * 60 * 60_000

interface NextProps {
  circles: Listed[] | null
  /** The evening that has just ended, or was given up. */
  after: string | null
  now: number
  /** They have agreed to the rules under this name. */
  name: string
  reload: () => Promise<void>
}

/** One tap for a place in the next open evening: nobody has to remember it tomorrow. */
export function NextEvening({ circles, after, now, name, reload }: NextProps) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<BookingError | null>(null)
  const next = circles?.find((c) => c.open && c.kind === 'evening' && c.id !== after && c.mine !== 'left' && (c.startsAt ?? 0) > now + REST_MS)
  if (!next || next.startsAt === null) return null
  const { id, startsAt } = next
  const time = words.time.at(dayOf(startsAt, now), timeOf(startsAt))
  if (next.mine === 'going') return <p role="status">{words.night.kept(time)}</p>
  const keep = async () => {
    setBusy(true)
    const result = await book(id, name)
    if ('error' in result) setError(result.error)
    else {
      setError(null)
      void remindBefore(id, startsAt)
      await reload()
    }
    setBusy(false)
  }
  return (
    <>
      <button type="button" className="button" disabled={busy} onClick={keep}>
        {words.night.keep(time)}
      </button>
      {error && (
        <p className="error" role="alert">
          {words.agreement.errors[error]}
        </p>
      )}
    </>
  )
}
