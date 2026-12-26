import { useState } from 'react'
import { words } from './words.ts'

/** Asks once more before anything is deleted. */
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
