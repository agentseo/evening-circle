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
} from './diary.ts'
import { words } from './words.ts'

export function DiaryPage({ onBack }: { onBack: () => void }) {
  const { entries, kept } = useDiary()
  return (
    <main className="page">
      <h1>{words.diary.title}</h1>
      <p className="aside">{entries.length === 0 ? words.diary.empty : words.diary.note}</p>
      {!kept && <p className="error">{words.diary.notKept}</p>}
      {entries
        .toSorted((a, b) => b.startedAt - a.startedAt)
        .map((entry) => (
          <article key={entry.circleId} className="entry">
            <h2>{titleOf(entry)}</h2>
            <Told entry={entry} />
            <Morning entry={entry} />
            <Remove
              label={words.diary.remove}
              question={words.diary.removeSure}
              onRemove={() => removeEntry(entry.circleId)}
            />
          </article>
        ))}
      {entries.length > 0 && (
        <>
          <button type="button" className="primary" onClick={() => download(entries)}>
            {words.diary.download}
          </button>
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
        onChange={(event) => updateEntry(entry.circleId, { morning: event.target.value })}
      />
    </label>
  )
}

function Remove({ label, question, onRemove }: { label: string; question: string; onRemove: () => void }) {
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

function download(entries: Entry[]): void {
  const url = URL.createObjectURL(new Blob([toMarkdown(entries)], { type: 'text/markdown;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = 'evening-circle-diary.md'
  link.click()
  // Phones may ask where to save first, and need the file until then.
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}
