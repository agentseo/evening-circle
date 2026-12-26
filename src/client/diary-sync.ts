import { useLayoutEffect } from 'react'
import type { Row, SyncRequest, SyncResponse } from '../shared/diary.ts'
import { diaryRows, eraseDiary, onEdit, openDiary, setSkew, takeAnswer } from './diary.ts'
import { slot } from './storage.ts'

/** A moment of quiet after an edit, so that typing is not sent letter by letter. */
const AFTER_EDIT_MS = 2_000
const RETRY_MS = 5_000
const LONGEST_RETRY_MS = 5 * 60_000
const GIVE_UP_MS = 20_000

/** 'failed' is worth trying again by itself, 'refused' is not. */
type Outcome = 'done' | 'failed' | 'refused'

/** Whose diary was opened last in this browser, in any tab. */
const signedIn = slot<string>('circle.diaryOf')

let chosen: string | null | undefined = null
/** The account that is open and may be synced. */
let account: string | null = null
let lastAccount: string | null = null
/** Grows whenever answers on their way stop being wanted. */
let generation = 0
/** The open diary has been taken off this device, so it must not be fetched back. */
let left = false
let running: Promise<Outcome> | null = null
let request: AbortController | null = null
let again = false
let failures = 0
let timer: ReturnType<typeof setTimeout> | undefined
/** What the server held for each row at its last answer. */
let held = new Map<string, string>()

/** Forgets everything on its way. */
function halt(): void {
  generation++
  request?.abort()
  clearTimeout(timer)
  timer = undefined
  running = null
  again = false
  failures = 0
}

export function openAccount(accountId: string | null | undefined): void {
  // Another tab may have noted something older over this.
  if (accountId && signedIn.read() !== accountId) signedIn.write(accountId)
  if (accountId === chosen) return
  const before = chosen
  chosen = accountId
  halt()
  left = false
  held = new Map()
  setSkew(0)
  account = accountId ?? null
  if (account) lastAccount = account
  // Someone else may have signed in elsewhere already, and that note is not ours to erase.
  if (accountId === null && before && signedIn.read() === before) signedIn.write('')
  openDiary(accountId)
  void syncDiary()
}

/** Chooses whose diary is open. Undefined: not known yet, so nothing is read or written. Null: a guest. */
export function useDiaryAccount(accountId: string | null | undefined): void {
  // Before the effects of the screens below, which may already write.
  useLayoutEffect(() => openAccount(accountId), [accountId])
}

/** Another tab may have signed in as someone else, and the cookie goes with that. */
const ours = (id: string) => (signedIn.read() ?? id) === id

async function exchange(id: string, mine: number, controller: AbortController): Promise<Outcome> {
  const giveUp = setTimeout(() => controller.abort(), GIVE_UP_MS)
  try {
    const sent = diaryRows(id)
    const response = await fetch('/api/diary/sync', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ diary: id, rows: sent } satisfies SyncRequest),
      signal: controller.signal,
    })
    if (!response.ok) return response.status >= 500 || response.status === 429 ? 'failed' : 'refused'
    const answer = (await response.json()) as SyncResponse
    if (mine !== generation || !ours(id)) return 'refused'
    setSkew(answer.now - Date.now())
    held = new Map(answer.rows.map((row: Row) => [row.id, JSON.stringify(row)]))
    takeAnswer(id, sent, answer)
    return 'done'
  } catch {
    return 'failed'
  } finally {
    clearTimeout(giveUp)
  }
}

function later(ms: number): void {
  if (timer !== undefined) return
  timer = setTimeout(() => {
    timer = undefined
    void syncDiary()
  }, ms)
  // Under Node, in the tests, a waiting retry must not keep the process alive.
  ;(timer as { unref?: () => void }).unref?.()
}

/** One request at a time. Nothing is lost when it fails: the entries are already on the device. */
export function syncDiary(): Promise<Outcome> {
  if (running) {
    again = true
    return running
  }
  const id = account
  if (!id || left || !ours(id)) return Promise.resolve('refused')
  clearTimeout(timer)
  timer = undefined
  const mine = generation
  request = new AbortController()
  running = exchange(id, mine, request).then((outcome) => {
    if (mine !== generation) return outcome
    running = null
    if (outcome === 'failed') later(Math.min(RETRY_MS * 2 ** failures++, LONGEST_RETRY_MS))
    else failures = 0
    if (outcome === 'done' && again) later(AFTER_EDIT_MS)
    again = false
    return outcome
  })
  return running
}

/** Whether erasing the diary here would lose nothing. */
const allHeld = (id: string) => diaryRows(id).every((row) => held.get(row.id) === JSON.stringify(row))

function takeAway(id: string): void {
  if (account === id) {
    halt()
    left = true
  }
  eraseDiary(id)
}

/**
 * Sends the diary, signs out, and only then takes the diary off this device: if signing out fails, everything stays.
 * 'unsent' does neither; force goes on anyway.
 */
export async function leaveDiary(signOut: () => Promise<boolean>, force = false): Promise<'done' | 'unsent' | 'failed'> {
  const id = account
  if (!id) return (await signOut()) ? 'done' : 'failed'
  // A request already on its way may carry less than is written now, so there is one more try.
  if (running) await running
  for (let tries = 0; tries < 3 && account === id; tries++) {
    const outcome = await syncDiary()
    if (outcome !== 'done' || allHeld(id)) break
  }
  if (account !== id || (!force && !allHeld(id))) return 'unsent'
  if (!(await signOut())) return 'failed'
  takeAway(id)
  return 'done'
}

/** After the account is deleted: erases its diary here without sending anything. */
export function dropDiary(): void {
  const id = account ?? lastAccount
  if (id) takeAway(id)
}

onEdit(() => {
  if (!account || left) return
  if (running) again = true
  else later(AFTER_EDIT_MS)
})

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => void syncDiary())
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void syncDiary()
  })
  // Signing out in another tab takes the diary off the device. This tab must not put it back.
  window.addEventListener('storage', (event) => {
    if (account && event.key === `circle.diary.${account}` && event.newValue === null) takeAway(account)
  })
}
