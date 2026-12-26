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

/** Counted over whole evening circles only. Practice doesn't count. */
export interface Tally {
  circles: number
  /** In how many circles they spoke aloud. */
  spoke: number
  /** How many times they answered "I hear you", and how many times they were answered. */
  hears: number
  heard: number
}

/** What people see about themselves. Nobody is told that they were reported. */
export interface MyAccount {
  id: string
  email: string
  role: Role
  blocked: boolean
  tally: Tally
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
  /** Everything except whole circles, newest first. */
  events: AccountEvent[]
}

export interface OwnerView {
  accounts: OwnerAccount[]
}

export interface MeResponse {
  account: MyAccount | null
  /** False when the server has no mail service, so no code can be sent. */
  canSignIn: boolean
}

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
