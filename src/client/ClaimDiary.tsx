import { useState } from 'react'
import { claimGuest, dropGuest, useDiaryOwner, useGuestCount } from './diary.ts'
import { Remove } from './DiaryPage.tsx'
import { diaryWords } from './diary-words.ts'
import './diary.css'

/** Who has already said to leave them, until the page is reloaded. */
const left = new Set<string>()

/** Offers to move a guest's entries into the account. Shows nothing when there are none. */
export function ClaimDiary({ accountId }: { accountId: string }) {
  // Two people may have used this device, so nothing moves by itself.
  const owner = useDiaryOwner()
  const count = useGuestCount()
  const [, setLeft] = useState(false)
  if (owner !== accountId || count === 0 || left.has(accountId)) return null
  return (
    <aside className="claim sure" aria-label={diaryWords.claim(count)}>
      <p>{diaryWords.claim(count)}</p>
      <button type="button" className="button" onClick={claimGuest}>
        {diaryWords.move}
      </button>
      <button
        type="button"
        className="button"
        onClick={() => {
          left.add(accountId)
          setLeft(true)
        }}
      >
        {diaryWords.leave}
      </button>
      <Remove label={diaryWords.drop} question={diaryWords.dropSure} onRemove={dropGuest} />
    </aside>
  )
}
