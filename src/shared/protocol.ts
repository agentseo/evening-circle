import type { Timing } from './phase.ts'

export const LIMITS = {
  people: 30,
  name: 24,
  moment: 280,
  momentsPerPerson: 3,
} as const

export interface CircleInfo extends Timing {
  id: string
  /** How many people have booked a place. */
  booked: number
}

export interface Person {
  id: string
  name: string
  lit: boolean
  /** The lamp was put out: this person has said good night. */
  out: boolean
  online: boolean
}

export interface Moment {
  id: string
  personId: string
  text: string
  at: number
}

export interface Me {
  id: string
  /** Lit their lamp before the silence ended. Latecomers listen and write. */
  onTime: boolean
  momentsLeft: number
}

export type ClientMessage =
  | { type: 'join'; key: string }
  | { type: 'light' }
  | { type: 'moment'; text: string }
  | { type: 'heard'; momentId: string }
  | { type: 'goodnight' }
  | { type: 'ping'; t: number }

export type RoomError = 'too-early' | 'too-many-moments' | 'no-links' | 'too-long' | 'not-now' | 'slow-down'

export type ServerMessage =
  | { type: 'state'; now: number; circle: CircleInfo; me: Me; people: Person[]; moments: Moment[] }
  | { type: 'people'; people: Person[] }
  | { type: 'circle'; circle: CircleInfo }
  | { type: 'me'; me: Me }
  | { type: 'moment'; moment: Moment }
  | { type: 'heard' }
  | { type: 'pong'; t: number; now: number }
  | { type: 'error'; code: RoomError }

/** WebSocket close codes the client acts on. Any other code means "reconnect". */
export const CLOSE = { unknownKey: 4001, circleOver: 4002, replaced: 4003 } as const

export function cleanName(raw: string): string {
  return raw.replace(/[\p{C}\s]+/gu, ' ').trim()
}

export function cleanMoment(raw: string): string {
  return raw.replace(/[\p{C}\s]+/gu, ' ').trim()
}

const LINK = /(?:https?:|www\.|\b[a-z0-9-]+\.(?:com|net|org|io|me|co|xyz|app|gg|ly|ru|th|dev|link|info|shop|site|online)\b)/i

export function hasLink(text: string): boolean {
  return LINK.test(text)
}
