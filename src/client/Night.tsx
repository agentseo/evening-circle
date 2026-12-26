import type { ReactNode } from 'react'
import type { Entry } from './diary.ts'
import { words } from './words.ts'

interface NightProps {
  practice: boolean
  /** This evening's page of the diary. */
  entry: Entry | undefined
  /** Absent until the circle knows that I have left. */
  exits?: { onDiary: (entryId: string) => void; onHome: () => void; tabs: ReactNode }
}

/** The end of the evening: dark, and it says what has been kept and what comes next. */
export function Night({ practice, entry, exits }: NightProps) {
  return (
    <main className="screen night">
      <section>
        <h1>{words.night.title}</h1>
        <p>{practice ? words.night.practice : words.night.over}</p>
        {entry && <p>{practice ? words.night.kept : words.night.morning}</p>}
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
