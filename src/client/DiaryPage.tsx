import { type ReactNode, useState } from 'react'
import { LIMITS } from '../shared/protocol.ts'
import {
  type Entry,
  changeOf,
  clearDiary,
  endOf,
  removeEntry,
  titleOf,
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
import { words } from './words.ts'

const FILE = 'evening-circle-diary.md'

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
  return (
    <main className="page">
      <h1>{words.diary.title}</h1>
      {claim && <ClaimDiary diary={claim} />}
      {!kept && <p className="error">{inAccount ? diaryWords.notKeptHere : words.diary.notKept}</p>}
      {entries.length === 0 ? (
        <p className="aside">{words.diary.empty}</p>
      ) : (
        <ul className="rows">
          {entries
            .toSorted((a, b) => b.startedAt - a.startedAt)
            .map((entry) => (
              <li key={entry.id}>
                <button type="button" onClick={() => onOpen(entry.id)}>
                  <strong>{titleOf(entry)}</strong>
                  <span>{glimpse(entry)}</span>
                </button>
              </li>
            ))}
        </ul>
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

/** The words by which an evening is recognised. */
const glimpse = (entry: Entry) =>
  entry.morning.trim() || entry.taking.trim() || entry.shared[0]?.text || changeOf(entry) || words.diary.quiet

export function EntryPage({ entry, onBack, tabs }: { entry: Entry; onBack: () => void; tabs: ReactNode }) {
  return (
    <main className="page">
      <Top title={titleOf(entry)} onBack={onBack} />
      <article className="entry">
        <Told entry={entry} />
        <Morning entry={entry} />
      </article>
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

function Told({ entry }: { entry: Entry }) {
  return (
    <>
      {changeOf(entry) && <p>{changeOf(entry)}</p>}
      {entry.shared.length > 0 && (
        <div>
          <h3>{words.diary.shared}</h3>
          {entry.shared.map((s) => (
            <p key={s.id}>{s.text}</p>
          ))}
        </div>
      )}
      {entry.taking.trim() && (
        <div>
          <h3>{words.diary.taking}</h3>
          <p>{entry.taking}</p>
        </div>
      )}
      {endOf(entry) && <p className="aside">{endOf(entry)}</p>}
    </>
  )
}

function Morning({ entry }: { entry: Entry }) {
  return (
    <label className="text-field">
      {words.diary.morning}
      <textarea
        value={entry.morning}
        rows={2}
        maxLength={LIMITS.note}
        onChange={(event) => updateEntry(entry.id, { morning: event.target.value })}
      />
    </label>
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
