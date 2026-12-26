import { useState } from 'react'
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
import { diaryWords } from './diary-words.ts'
import { isApp, shareText } from './native.ts'
import { words } from './words.ts'

const FILE = 'evening-circle-diary.md'

export function DiaryPage({ onBack }: { onBack: () => void }) {
  const { entries, kept } = useDiary()
  const inAccount = typeof useDiaryOwner() === 'string'
  const [notShared, setNotShared] = useState(false)
  return (
    <main className="page">
      <h1>{words.diary.title}</h1>
      {entries.length === 0 && <p className="aside">{words.diary.empty}</p>}
      {(inAccount || entries.length > 0) && <p className="aside">{inAccount ? diaryWords.inAccount : words.diary.note}</p>}
      {!kept && <p className="error">{inAccount ? diaryWords.notKeptHere : words.diary.notKept}</p>}
      {entries
        .toSorted((a, b) => b.startedAt - a.startedAt)
        .map((entry) => (
          <article key={entry.id} className="entry">
            <h2>{titleOf(entry)}</h2>
            <Told entry={entry} />
            <Morning entry={entry} />
            <Remove
              label={words.diary.remove}
              question={words.diary.removeSure}
              onRemove={() => removeEntry(entry.id)}
            />
          </article>
        ))}
      {entries.length > 0 && (
        <>
          <button
            type="button"
            className="primary"
            onClick={async () => setNotShared(!(await download(entries)))}
          >
            {words.diary.download}
          </button>
          {notShared && <p className="error">{diaryWords.notShared}</p>}
          <Remove label={words.diary.clear} question={words.diary.clearSure} onRemove={clearDiary} />
        </>
      )}
      <button type="button" className="button" onClick={onBack}>
        {words.diary.back}
      </button>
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

export function Morning({ entry }: { entry: Entry }) {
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

export function Remove({ label, question, onRemove }: { label: string; question: string; onRemove: () => void }) {
  const [asked, setAsked] = useState(false)
  if (!asked) {
    return (
      <button type="button" className="quiet" onClick={() => setAsked(true)}>
        {label}
      </button>
    )
  }
  return (
    <div className="sure" role="alertdialog" aria-label={question}>
      <p>{question}</p>
      <button type="button" className="button" onClick={() => setAsked(false)}>
        {words.diary.keep}
      </button>
      <button type="button" className="button danger" onClick={onRemove}>
        {words.diary.delete}
      </button>
    </div>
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
