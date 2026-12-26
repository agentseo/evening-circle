export type Role = 'member' | 'host' | 'owner'

export interface AccountEvent {
  id: string
  kind: 'circle' | 'removed' | 'reported' | 'blocked' | 'unblocked'
  at: number
  /** The name they used that evening. */
  name: string | null
  note: string | null
  /** The address of whoever removed, reported or blocked them. Only the owner sees it. */
  by: string | null
  verdict: 'upheld' | 'dismissed' | null
}

/** Counted over evening circles only, from the silence to one's own good night. Practice doesn't count. */
export interface Tally {
  circles: number
  /** In how many circles they spoke aloud. */
  spoke: number
  /** How many times they answered "I hear you", and how many times they were answered. */
  hears: number
  heard: number
}

/** Letters come only to those who asked for them. The times are for letters and for the phone alike. */
export interface ReminderChoice {
  email: boolean
  /** An hour before. */
  hour: boolean
  /** Five minutes before. */
  soon: boolean
}

/** What people see about themselves. Nobody is told that they were reported. */
export interface MyAccount {
  id: string
  /** Names their diary. A new one after an account is deleted, so an old device can't bring its entries back. */
  diary: string
  email: string
  /** What they were called last time, so that nobody has to write it again. */
  name: string | null
  role: Role
  blocked: boolean
  tally: Tally
  reminders: ReminderChoice
  history: { kind: 'removed' | 'blocked' | 'unblocked'; at: number }[]
}

export interface OwnerAccount {
  id: string
  /** Null: the account was deleted, and only what is unresolved or upheld remains. */
  email: string | null
  role: Role
  blocked: boolean
  circles: number
  readyToHost: boolean
  /** Everything except the circles they came to, newest first. */
  events: AccountEvent[]
}

export interface OwnerView {
  accounts: OwnerAccount[]
}

export interface MeResponse {
  account: MyAccount | null
  /** False when the server has no mail service, so no code can be sent. */
  canSignIn: boolean
  /** People may come in with their Google account. */
  google: boolean
  /** Where the film about the circle is, if this server has one. */
  film: string | null
}

/** Whom the page believes to be signed in. Another tab may have changed the cookie since. */
export const ACCOUNT_HEADER = 'x-circle-account'

/** Reason codes in `{ error }` of the HTTP answers. */
export type ApiError =
  | 'sign-in'
  | 'blocked'
  | 'removed'
  | 'name'
  | 'full'
  | 'over'
  | 'slow-down'
  | 'mail'
  | 'unknown'
  | 'not-now'
  | 'time'
  | 'taken'
  | 'enough'
