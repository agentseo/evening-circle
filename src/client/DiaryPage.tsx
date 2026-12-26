import { type ReactNode, useState } from 'react'
import { LIMITS, MARKS } from '../shared/protocol.ts'
import {
  type Entry,
  changeOf,
  clearDiary,
  clockOf,
  dayKey,
  endOf,
  removeEntry,
  toMarkdown,
  updateEntry,
  useDiary,
  useDiaryOwner,
} from './diary.ts'
import { ClaimDiary } from './ClaimDiary.tsx'
import { diaryWords } from './diary-words.ts'
import { isApp, shareText } from './native.ts'
import { Remove } from './Remove.tsx'
import { Top } from './Screens.tsx'
import { slot } from './storage.ts'
import { words } from './words.ts'

const FILE = 'evening-circle-diary.md'

type View = 'list' | 'calendar'
const lastView = slot<View>('circle.diaryView')

interface DiaryPageProps {
  /** The account a guest's entries may be moved to. */
  claim: string | null
  onOpen: (entryId: string) => void
  tabs: ReactNode
}

/** Every evening is a line here, and a page of its own. */
export function DiaryPage({ claim, onOpen, tabs }: DiaryPageProps) {
  const { entries, kept } = useDiary()
  const inAccount = typeof useDiaryOwner() === 'string'
  const [notShared, setNotShared] = useState(false)
  const [view, setView] = useState<View>(() => (lastView.read() === 'calendar' ? 'calendar' : 'list'))
  const newest = entries.toSorted((a, b) => b.startedAt - a.startedAt)
  return (
    <main className="page">
      <h1>{words.diary.title}</h1>
      {claim && <ClaimDiary diary={claim} />}
      {!kept && <p className="error">{inAccount ? diaryWords.notKeptHere : words.diary.notKept}</p>}
      {newest.length === 0 ? (
        <p className="aside">{words.diary.empty}</p>
      ) : (
        <>
          <div className="views" role="group" aria-label={words.diary.view}>
            {(['list', 'calendar'] as const).map((name) => (
              <button
                key={name}
                type="button"
                aria-pressed={view === name}
                onClick={() => {
                  setView(name)
                  lastView.write(name)
                }}
              >
                {words.diary[name]}
              </button>
            ))}
          </div>
          {view === 'list' ? <Months entries={newest} onOpen={onOpen} /> : <Calendar entries={newest} onOpen={onOpen} />}
        </>
      )}
      <p className="aside">{inAccount ? diaryWords.inAccount : words.diary.note}</p>
      {entries.length > 0 && (
        <>
          <button type="button" className="button" onClick={async () => setNotShared(!(await download(entries)))}>
            {words.diary.download}
          </button>
          {notShared && <p className="error">{diaryWords.notShared}</p>}
          <Remove label={words.diary.clear} question={words.diary.clearSure} onRemove={clearDiary} />
        </>
      )}
      {tabs}
    </main>
  )
}

function groupBy(entries: Entry[], key: (entry: Entry) => number): Map<number, Entry[]> {
  const groups = new Map<number, Entry[]>()
  for (const entry of entries) groups.set(key(entry), [...(groups.get(key(entry)) ?? []), entry])
  return groups
}

const format = (options: Intl.DateTimeFormatOptions) => {
  const formatter = new Intl.DateTimeFormat('en-GB', options)
  return (at: number) => formatter.format(at)
}
const monthName = format({ month: 'long', year: 'numeric' })
const weekday = format({ weekday: 'short' })
const fullDay = format({ weekday: 'long', day: 'numeric', month: 'long' })
const monthOf = (at: number) => new Date(new Date(at).getFullYear(), new Date(at).getMonth()).getTime()

/** The words by which an evening is recognised. */
const glimpse = (entry: Entry) =>
  entry.morning.trim() || entry.noticed?.trim() || entry.taking.trim() || entry.shared[0]?.text || words.diary.quiet

interface ListProps {
  /** The newest first. */
  entries: Entry[]
  onOpen: (entryId: string) => void
}

function Months({ entries, onOpen }: ListProps) {
  const months = groupBy(entries, (entry) => monthOf(entry.startedAt))
  return [...months].map(([month, evenings]) => (
    <section key={month}>
      <h2>{monthName(month)}</h2>
      <Evenings entries={evenings} onOpen={onOpen} />
    </section>
  ))
}

function Evenings({ entries, onOpen }: ListProps) {
  return (
    <ul className="rows evenings">
      {entries.map((entry) => (
        <li key={entry.id}>
          <button type="button" onClick={() => onOpen(entry.id)}>
            <time dateTime={new Date(entry.startedAt).toISOString()}>
              <b>{new Date(entry.startedAt).getDate()}</b> {weekday(entry.startedAt)}
            </time>
            <strong>{glimpse(entry)}</strong>
            <span>{[clockOf(entry), changeOf(entry)].filter(Boolean).join(' · ')}</span>
          </button>
        </li>
      ))}
    </ul>
  )
}

/** A month at a glance. Days without an evening are only days: nothing is missed here. */
function Calendar({ entries, onOpen }: ListProps) {
  const days = groupBy(entries, (entry) => dayKey(entry.startedAt))
  const [day, setDay] = useState(() => dayKey(entries[0]?.startedAt ?? Date.now()))
  const [chosen, setMonth] = useState(() => monthOf(day))
  const first = monthOf(entries.at(-1)?.startedAt ?? Date.now())
  const last = Math.max(monthOf(Date.now()), monthOf(entries[0]?.startedAt ?? 0))
  // Its evenings may have been deleted on another device.
  const month = Math.min(Math.max(chosen, first), last)
  const today = dayKey(Date.now())
  const start = new Date(month)
  const dates = Array.from({ length: new Date(start.getFullYear(), start.getMonth() + 1, 0).getDate() }, (_, i) =>
    new Date(start.getFullYear(), start.getMonth(), i + 1).getTime(),
  )
  // Weeks begin on Monday.
  const before = (start.getDay() + 6) % 7
  const turn = (by: number) => {
    const next = new Date(start.getFullYear(), start.getMonth() + by).getTime()
    setMonth(next)
    const newest = entries.find((entry) => monthOf(entry.startedAt) === next)
    if (newest) setDay(dayKey(newest.startedAt))
  }
  const evenings = monthOf(day) === month ? days.get(day) : undefined
  return (
    <>
      <section className="calendar">
        <header>
          <button type="button" aria-label={words.diary.earlierMonth} disabled={month <= first} onClick={() => turn(-1)}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M14.5 5 7.5 12l7 7" />
            </svg>
          </button>
          <h2 aria-live="polite">{monthName(month)}</h2>
          <button type="button" aria-label={words.diary.laterMonth} disabled={month >= last} onClick={() => turn(1)}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="m9.5 5 7 7-7 7" />
            </svg>
          </button>
        </header>
        <div className="days">
          {Array.from({ length: 7 }, (_, i) => (
            <small key={i} aria-hidden="true">
              {weekday(new Date(2024, 0, 1 + i).getTime())}
            </small>
          ))}
          {dates.map((date, i) => {
            const place = i === 0 ? { gridColumnStart: before + 1 } : undefined
            const number = i + 1
            const count = days.get(date)?.length
            const now = date === today ? 'date' : undefined
            return count ? (
              <button
                key={date}
                type="button"
                style={place}
                aria-pressed={date === day}
                aria-current={now}
                aria-label={`${fullDay(date)}, ${words.diary.evenings(count)}`}
                onClick={() => setDay(date)}
              >
                {number}
              </button>
            ) : (
              <span key={date} style={place} aria-current={now}>
                {number}
              </span>
            )
          })}
        </div>
      </section>
      {evenings ? <Evenings entries={evenings} onOpen={onOpen} /> : <p className="aside">{words.diary.lights}</p>}
    </>
  )
}

interface EntryPageProps {
  entry: Entry
  /** To the evening before or after this one. */
  onSwap: (entryId: string) => void
  onBack: () => void
  tabs: ReactNode
}

/** One evening, from the first feeling to the morning after. */
export function EntryPage({ entry, onSwap, onBack, tabs }: EntryPageProps) {
  const all = useDiary().entries.toSorted((a, b) => a.startedAt - b.startedAt)
  const at = all.findIndex((e) => e.id === entry.id)
  const [earlier, later] = [all[at - 1], all[at + 1]]
  const write = (key: 'noticed' | 'morning', label: string, hint?: string) => (
    <label className="text-field">
      {label}
      <textarea
        value={entry[key] ?? ''}
        rows={2}
        maxLength={LIMITS.note}
        placeholder={hint}
        onChange={(event) => updateEntry(entry.id, { [key]: event.target.value })}
      />
    </label>
  )
  return (
    <main className="page">
      <Top title={fullDay(entry.startedAt)} onBack={onBack} />
      <article className="entry">
        <p className="aside">{[clockOf(entry), endOf(entry)].filter(Boolean).join('. ')}</p>
        {changeOf(entry) && (
          <div className="felt">
            <h3>{words.diary.felt}</h3>
            <div className="scale" aria-hidden="true">
              {MARKS.map((mark) => (
                <i key={mark} data-before={entry.before === mark || undefined} data-after={entry.after === mark || undefined} />
              ))}
            </div>
            <p>{changeOf(entry)}</p>
          </div>
        )}
        {entry.shared.length > 0 && (
          <div>
            <h3>{words.diary.shared}</h3>
            {entry.shared.map((s) => (
              <p key={s.id} className="own">
                {s.text}
              </p>
            ))}
          </div>
        )}
        {entry.taking.trim() && (
          <div>
            <h3>{words.diary.taking}</h3>
            <p>{entry.taking}</p>
          </div>
        )}
        {write('noticed', words.diary.noticed, words.diary.noticedHint)}
        {write('morning', words.diary.morning, words.diary.morningHint)}
      </article>
      {(earlier || later) && (
        <nav className="pager" aria-label={words.diary.title}>
          <button type="button" className="quiet" disabled={!earlier} onClick={() => earlier && onSwap(earlier.id)}>
            {words.diary.earlier}
          </button>
          <button type="button" className="quiet" disabled={!later} onClick={() => later && onSwap(later.id)}>
            {words.diary.later}
          </button>
        </nav>
      )}
      <Remove
        label={words.diary.remove}
        question={words.diary.removeSure}
        onRemove={() => {
          removeEntry(entry.id)
          onBack()
        }}
      />
      {tabs}
    </main>
  )
}

/** False when the app could not hand the file over. */
async function download(entries: Entry[]): Promise<boolean> {
  // The app's web view can't save a blob: there the file goes to whatever the person picks.
  if (isApp()) return shareText(FILE, toMarkdown(entries))
  const url = URL.createObjectURL(new Blob([toMarkdown(entries)], { type: 'text/markdown;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = FILE
  link.click()
  // Phones may ask where to save first, and need the file until then.
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
  return true
}
