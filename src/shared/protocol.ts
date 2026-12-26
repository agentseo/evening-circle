import type { Role } from './account.ts'
import type { Level } from './growth.ts'
import type { Timing } from './phase.ts'

export const LIMITS = {
  /** Lamps burning at once. Booking alone takes no seat, so no-shows can't fill the room. */
  lamps: 30,
  bookings: 200,
  /** Circles one person has made that are still ahead. */
  own: 3,
  name: 24,
  moment: 280,
  momentsPerPerson: 3,
  /** One line for the diary, and the longer note next morning. They stay on the device. */
  taking: 200,
  note: 1_000,
  /** What a report says happened. */
  report: 280,
} as const

/** From tense to calm. */
export const MARKS = [1, 2, 3, 4, 5] as const
export type Mark = (typeof MARKS)[number]
export type SharedMarks = { before: Mark; after: Mark } | null

export interface CircleInfo extends Timing {
  id: string
  /** How many people have booked a place. */
  booked: number
  /** A practice for one, open without an account. */
  solo: boolean
  /** Everyone sees it and can join. Otherwise only those who were given its link. */
  open: boolean
}

/** A circle as one person sees it before coming in. */
export interface Listed extends CircleInfo {
  /** Whether this person has a place there, or has already said good night. */
  mine: 'going' | 'left' | null
}

export interface Person {
  id: string
  /** How the voice service knows this person. Like the name, it is empty for those outside the circle. */
  voiceId: string
  name: string
  lit: boolean
  /** The lamp was put out: this person has said good night. */
  out: boolean
  online: boolean
  /** May turn off a microphone and remove people. The owner is a host too. False for those outside the circle. */
  host: boolean
  /** Reads all the reports, so nobody can report them here. */
  owner: boolean
  /** How their lamp has grown. Zero for those outside the circle. */
  level: Level
}

export interface Moment {
  id: string
  personId: string
  text: string
  at: number
}

export interface MicState {
  /** settling: making sure nobody can speak. off: the voice service does not answer. */
  status: 'free' | 'held' | 'settling' | 'off'
  holderId: string | null
}

export interface Me {
  id: string
  /** Lit their lamp before the silence ended. Latecomers listen and write. */
  onTime: boolean
  momentsLeft: number
  role: Role
}

export type ClientMessage =
  /** The tab says whether it was opened on purpose or is only coming back after a lost connection. */
  | { type: 'join'; key: string; tab: string; returning: boolean }
  | { type: 'light' }
  /** The id is made by the sender, so a moment sent again after a lost connection counts once. */
  | { type: 'moment'; id: string; text: string }
  | { type: 'heard'; momentId: string }
  | { type: 'takeMic' }
  /** My microphone is on and can be heard. */
  | { type: 'micOpen' }
  | { type: 'releaseMic' }
  /** How I felt before and after. Sent only with my consent; null takes them back. */
  | { type: 'marks'; marks: SharedMarks }
  /** Repeats my last decision about the marks, in case the message about it was lost. */
  | { type: 'goodnight'; marks?: SharedMarks }
  /** Hosts only: takes the microphone back, if this very person holds it. */
  | { type: 'quiet'; personId: string }
  /** Hosts only: this person can't come back tonight. */
  | { type: 'remove'; personId: string }
  | { type: 'report'; personId: string; note: string }
  | { type: 'ping'; t: number }

export type RoomError = 'too-early' | 'too-many-moments' | 'no-links' | 'too-long' | 'not-now' | 'slow-down' | 'full' | 'failed'

export type ServerMessage =
  | { type: 'state'; now: number; circle: CircleInfo; me: Me; people: Person[]; moments: Moment[]; mic: MicState | null }
  | { type: 'people'; people: Person[] }
  | { type: 'circle'; circle: CircleInfo }
  | { type: 'me'; me: Me }
  | { type: 'moment'; moment: Moment }
  | { type: 'heard' }
  | { type: 'mic'; mic: MicState }
  /** Someone was removed. Whatever they wrote goes with them. */
  | { type: 'gone'; personId: string }
  /** Your report has been kept. */
  | { type: 'reported' }
  | { type: 'pong'; t: number; now: number }
  | { type: 'error'; code: RoomError }

/** WebSocket close codes the client acts on. Any other code means "reconnect". */
export const CLOSE = { unknownKey: 4001, circleOver: 4002, replaced: 4003, joinTimeout: 4004, removed: 4005 } as const

export function cleanName(raw: string): string {
  return raw.replace(/[\p{C}\s]+/gu, ' ').trim()
}

/** Lines stay lines, empty ones go. */
export const cleanMoment = (raw: string): string => raw.split(/\r\n?|\n/).map(cleanName).filter(Boolean).join('\n')

const LINK = /(?:https?:|www\.|\b[a-z0-9-]+\.(?:com|net|org|io|me|co|xyz|app|gg|ly|ru|th|dev|link|info|shop|site|online)\b)/i

export function hasLink(text: string): boolean {
  return LINK.test(text)
}
