import type { Mark } from './protocol.ts'

/** One circle, in this person's own words. */
export interface Entry {
  id: string
  practice: boolean
  startedAt: number
  before: Mark | null
  after: Mark | null
  /** Agreed to add the two marks to the common count, or took it back. Null: never touched. */
  counted: boolean | null
  shared: { id: string; text: string }[]
  taking: string
  /** What has changed in me by the end of the evening. Absent in entries older than the question. */
  noticed?: string
  /** When they put out their lamp. The end of the day, not the beginning of sleep. */
  endedAt: number | null
  morning: string
}

/** An entry as it travels between devices. A null entry is the trace of a deleted one. */
export interface Row {
  id: string
  updatedAt: number
  entry: Entry | null
}

/** Rows kept for one account, deleted ones included. */
export const MAX_ROWS = 1_000

export interface SyncRequest {
  /** Whose rows these are. The cookie may already belong to someone else. */
  diary: string
  rows: Row[]
}
export interface SyncResponse {
  now: number
  rows: Row[]
}
