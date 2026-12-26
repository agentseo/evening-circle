import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { betterAuth } from 'better-auth'
import { getMigrations } from 'better-auth/db/migration'
import { emailOTP } from 'better-auth/plugins'
import type { AccountEvent, MyAccount, OwnerView, Role } from '../shared/account.ts'

export interface Letter {
  to: string
  subject: string
  text: string
}
export type Mail = (letter: Letter) => Promise<void>

export interface Account {
  id: string
  email: string
  role: Role
  blocked: boolean
}

interface Options {
  /** A file, or ':memory:'. */
  path: string
  secret: string
  /** Without it nobody can sign in. */
  mail: Mail | null
  /** This person hosts, reads reports and blocks. Known by a confirmed address, so it can't be claimed. */
  ownerEmail: string | null
  now?: () => number
}

const DAY_S = 24 * 60 * 60
const CODE_MINUTES = 10
/** One more than this many full circles, and nothing upheld against them: ready to be asked to host. */
const CIRCLES_BEFORE_HOSTING = 10
/** All that the app needs. Everything else the library can do stays unreachable. */
const ROUTES = new Set(['email-otp/send-verification-otp', 'sign-in/email-otp', 'sign-out'])

/** Who people are between circles: a confirmed address, a role, and what happened to them here. */
export class Accounts {
  #db: DatabaseSync
  #o: Options
  #now: () => number
  #auth: ReturnType<typeof createAuth>

  private constructor(options: Options) {
    this.#o = { ...options, ownerEmail: options.ownerEmail?.trim().toLowerCase() || null }
    this.#now = options.now ?? Date.now
    this.#db = new DatabaseSync(options.path)
    this.#db.exec(`
      PRAGMA journal_mode = DELETE;
      PRAGMA secure_delete = ON;
      CREATE TABLE IF NOT EXISTS standing (
        account_id TEXT PRIMARY KEY,
        host INTEGER NOT NULL DEFAULT 0,
        blocked INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS events (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        at INTEGER NOT NULL,
        circle_id TEXT,
        by_account TEXT,
        name TEXT,
        note TEXT,
        verdict TEXT
      );
      CREATE INDEX IF NOT EXISTS events_of ON events (account_id, kind);
    `)
    this.#auth = createAuth(this.#db, this.#o)
  }

  static async open(options: Options): Promise<Accounts> {
    const accounts = new Accounts(options)
    const { runMigrations } = await getMigrations(accounts.#auth.options)
    await runMigrations()
    return accounts
  }

  /** The diaries live in the same file. */
  get db(): DatabaseSync {
    return this.#db
  }

  get canSignIn(): boolean {
    return this.#o.mail !== null
  }

  /** Signing in and out is the library's work. Null for anything the app doesn't use. */
  async handle(route: string, request: Request): Promise<Response | null> {
    return ROUTES.has(route) ? this.#auth.handler(request) : null
  }

  async who(headers: Headers): Promise<Account | null> {
    if (!headers.has('cookie')) return null
    const session = await this.#auth.api.getSession({ headers })
    return session ? this.account(session.user.id) : null
  }

  account(id: string): Account | null {
    const row = this.#db
      .prepare(`
        SELECT u.id, u.email, COALESCE(s.host, 0) AS host, COALESCE(s.blocked, 0) AS blocked
        FROM user u LEFT JOIN standing s ON s.account_id = u.id WHERE u.id = ?`)
      .get(id)
    if (!row) return null
    const email = String(row.email)
    const owner = email === this.#o.ownerEmail
    return {
      id,
      email,
      role: owner ? 'owner' : row.host === 1 ? 'host' : 'member',
      blocked: row.blocked === 1 && !owner,
    }
  }

  role(id: string | null): Role {
    return (id && this.account(id)?.role) || 'member'
  }

  /** A whole evening: there before the silence ended and still there at the farewell. Counted once. */
  attended(accountId: string, circleId: string): void {
    const known = this.#db
      .prepare("SELECT 1 FROM events WHERE account_id = ? AND kind = 'circle' AND circle_id = ?")
      .get(accountId, circleId)
    if (!known) this.#record(accountId, 'circle', { circleId })
  }

  removed(accountId: string, about: { circleId: string; by: string | null; name: string }): void {
    this.#record(accountId, 'removed', about)
  }

  /** One report from one person about another in the same circle is enough. */
  reported(accountId: string, about: { circleId: string; by: string; name: string; note: string }): void {
    const known = this.#db
      .prepare("SELECT 1 FROM events WHERE account_id = ? AND kind = 'reported' AND circle_id = ? AND by_account = ?")
      .get(accountId, about.circleId, about.by)
    if (known) return
    this.#record(accountId, 'reported', about)
    const { mail, ownerEmail } = this.#o
    if (!mail || !ownerEmail) return
    const text = [
      `${about.name} (${this.account(accountId)?.email}) was reported by ${this.account(about.by)?.email}.`,
      `Circle: ${about.circleId}`,
      about.note ? `What happened: ${about.note}` : 'They wrote nothing more.',
      'You can decide about it on your page in the app.',
    ].join('\n\n')
    // The report itself is already kept, so a lost letter loses nothing.
    mail({ to: ownerEmail, subject: 'Evening Circle: a report', text }).catch((error) =>
      console.error('A report could not be mailed:', messageOf(error)),
    )
  }

  /** Returns false if there is no such account, or it is the owner's. */
  setBlocked(accountId: string, blocked: boolean, by: string): boolean {
    const account = this.account(accountId)
    if (!account || account.role === 'owner') return false
    if (account.blocked === blocked) return true
    this.#stand(accountId, 'blocked', blocked)
    if (blocked) this.#stand(accountId, 'host', false)
    this.#record(accountId, blocked ? 'blocked' : 'unblocked', { by })
    return true
  }

  setHost(accountId: string, host: boolean): boolean {
    const account = this.account(accountId)
    if (!account || account.blocked) return false
    this.#stand(accountId, 'host', host)
    return true
  }

  judge(eventId: string, verdict: 'upheld' | 'dismissed'): boolean {
    const done = this.#db
      .prepare("UPDATE events SET verdict = ? WHERE id = ? AND kind IN ('reported', 'removed')")
      .run(verdict, eventId)
    return Number(done.changes) > 0
  }

  /** What a person sees about themselves. Reports stay with the owner, so nobody can guess who wrote them. */
  mine({ id, email, role, blocked }: Account): MyAccount {
    const events = this.#events(id).filter((e) => e.kind !== 'reported')
    return {
      id,
      email,
      role,
      blocked,
      tally: { circles: events.filter((e) => e.kind === 'circle').length, spoke: 0, hears: 0, heard: 0 },
      history: events
        .filter((e) => e.verdict !== 'dismissed')
        .flatMap(({ kind, at }) => (kind === 'circle' || kind === 'reported' ? [] : [{ kind, at }])),
    }
  }

  overview(): OwnerView {
    const ids = this.#db.prepare('SELECT id FROM user ORDER BY createdAt DESC LIMIT 500').all()
    return {
      accounts: ids.flatMap(({ id }) => {
        const account = this.account(String(id))
        if (!account) return []
        const events = this.#events(account.id)
        const circles = events.filter((e) => e.kind === 'circle').length
        const clean = !account.blocked && !events.some((e) => e.verdict === 'upheld' || e.kind === 'blocked')
        return [
          {
            ...account,
            circles,
            readyToHost: account.role === 'member' && clean && circles > CIRCLES_BEFORE_HOSTING,
            events: events.filter((e) => e.kind !== 'circle'),
          },
        ]
      }),
    }
  }

  /** Forgets the person. A blocked address is kept, or deleting the account would lift the block. */
  delete(accountId: string): boolean {
    const account = this.account(accountId)
    if (!account || account.blocked) return false
    for (const sql of [
      'DELETE FROM session WHERE userId = ?',
      'DELETE FROM account WHERE userId = ?',
      'DELETE FROM standing WHERE account_id = ?',
      'DELETE FROM events WHERE account_id = ?',
      'UPDATE events SET by_account = NULL WHERE by_account = ?',
      'DELETE FROM user WHERE id = ?',
    ])
      this.#db.prepare(sql).run(accountId)
    return true
  }

  dispose(): void {
    this.#db.close()
  }

  #stand(accountId: string, what: 'host' | 'blocked', value: boolean): void {
    this.#db.prepare('INSERT OR IGNORE INTO standing (account_id) VALUES (?)').run(accountId)
    this.#db.prepare(`UPDATE standing SET ${what} = ? WHERE account_id = ?`).run(value ? 1 : 0, accountId)
  }

  #record(
    accountId: string,
    kind: AccountEvent['kind'],
    about: { circleId?: string; by?: string | null; name?: string; note?: string } = {},
  ): void {
    const { circleId = null, by = null, name = null, note = null } = about
    this.#db
      .prepare('INSERT INTO events (id, account_id, kind, at, circle_id, by_account, name, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(randomUUID(), accountId, kind, this.#now(), circleId, by, name, note)
  }

  #events(accountId: string): AccountEvent[] {
    return this.#db
      .prepare('SELECT * FROM events WHERE account_id = ? ORDER BY at DESC, rowid DESC')
      .all(accountId)
      .map((row) => ({
        id: String(row.id),
        kind: row.kind as AccountEvent['kind'],
        at: Number(row.at),
        name: row.name === null ? null : String(row.name),
        note: row.note === null ? null : String(row.note),
        by: row.by_account === null ? null : (this.account(String(row.by_account))?.email ?? null),
        verdict: row.verdict as AccountEvent['verdict'],
      }))
  }
}

function createAuth(db: DatabaseSync, { secret, mail }: Options) {
  return betterAuth({
    database: db,
    secret,
    basePath: '/api/auth',
    session: { expiresIn: 90 * DAY_S, updateAge: DAY_S },
    // The app counts requests itself: the whole venue shares one address.
    rateLimit: { enabled: false },
    telemetry: { enabled: false },
    plugins: [
      emailOTP({
        expiresIn: CODE_MINUTES * 60,
        storeOTP: 'hashed',
        async sendVerificationOTP({ email, otp }) {
          if (!mail) throw new Error('No mail service is configured')
          await mail({
            to: email,
            subject: `${otp} is your Evening Circle code`,
            text: `Your code: ${otp}\n\nIt works for ${CODE_MINUTES} minutes. If you didn't ask for it, do nothing: nobody can come in without it.`,
          })
        },
      }),
    ],
  })
}

/** Mail errors can quote the whole letter, code and address included. Only the reason is safe to log. */
export function messageOf(error: unknown): string {
  return (error as { code?: string }).code ?? (error instanceof Error ? error.name : 'unknown')
}
