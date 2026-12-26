import { AsyncLocalStorage } from 'node:async_hooks'
import { createHmac, randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { betterAuth } from 'better-auth'
import { getMigrations } from 'better-auth/db/migration'
import { emailOTP } from 'better-auth/plugins'
import type { AccountEvent, MyAccount, OwnerAccount, OwnerView, ReminderChoice, Role, Tally } from '../shared/account.ts'
import { type Level, levelOf } from '../shared/growth.ts'
import { type Mail, reasonOf } from './mail.ts'
import type { People } from './room.ts'

export type { Letter, Mail } from './mail.ts'

export interface Account {
  id: string
  /** Null when the account was deleted and only what happened remains. */
  email: string | null
  /** Names their diary. Null together with the address. */
  diary: string | null
  role: Role
  blocked: boolean
}

export interface AccountsOptions {
  /** A file, or ':memory:'. */
  path: string
  secret: string
  /** Without it nobody can sign in. */
  mail: Mail | null
  /** This person hosts, reads reports and blocks. Known by a confirmed address, so it can't be claimed. */
  ownerEmail: string | null
  /** The keys of our app at Google, if there are any. */
  google?: { clientId: string; clientSecret: string } | null
  /** The address people open. Without it the address of each request is used. */
  publicUrl?: string | null
  now?: () => number
}

const DAY_S = 24 * 60 * 60
const CODE_MINUTES = 10
/** More circles than this, and nothing upheld against them: the owner may ask them to host. */
const CIRCLES_BEFORE_HOSTING = 10

export const cleanEmail = (raw: string) => raw.trim().toLowerCase()

/**
 * Who people are between circles. Signing in is the work of Better Auth. Everything of ours hangs on a
 * fingerprint of the address, not on the library's user id, so deleting an account and signing up again
 * with the same address brings back the same person: a block or a removal can't be shaken off.
 */
export class Accounts implements People {
  #db: DatabaseSync
  #o: AccountsOptions
  #now: () => number
  #auth: ReturnType<typeof createAuth>
  #ownerId: string | null

  private constructor(options: AccountsOptions) {
    this.#o = options
    this.#now = options.now ?? Date.now
    this.#ownerId = options.ownerEmail ? this.#fingerprint(options.ownerEmail) : null
    this.#db = new DatabaseSync(options.path)
    this.#db.exec(`
      PRAGMA journal_mode = DELETE;
      PRAGMA secure_delete = ON;
      CREATE TABLE IF NOT EXISTS people (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL UNIQUE
      );
      CREATE TABLE IF NOT EXISTS standing (
        account_id TEXT PRIMARY KEY,
        host INTEGER NOT NULL DEFAULT 0,
        blocked INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS tallies (
        account_id TEXT PRIMARY KEY,
        circles INTEGER NOT NULL DEFAULT 0,
        spoke INTEGER NOT NULL DEFAULT 0,
        hears INTEGER NOT NULL DEFAULT 0,
        heard INTEGER NOT NULL DEFAULT 0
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
      CREATE INDEX IF NOT EXISTS events_of ON events (account_id, at);
      CREATE UNIQUE INDEX IF NOT EXISTS each_circle_once ON events (account_id, circle_id) WHERE kind = 'circle';
    `)
    const columns = this.#db.prepare('PRAGMA table_info(people)').all().map((c) => c.name)
    const added = {
      name: 'TEXT',
      // Nobody is written to before they ask for it.
      remind_email: 'INTEGER NOT NULL DEFAULT 0',
      remind_hour: 'INTEGER NOT NULL DEFAULT 1',
      remind_soon: 'INTEGER NOT NULL DEFAULT 1',
    }
    for (const [name, type] of Object.entries(added)) {
      if (!columns.includes(name)) this.#db.exec(`ALTER TABLE people ADD COLUMN ${name} ${type}`)
    }
    this.#auth = createAuth(this.#db, options)
  }

  static async open(options: AccountsOptions): Promise<Accounts> {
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

  /** Null when the letter with the code could not be sent. */
  async sendCode(email: string, origin: string): Promise<Response | null> {
    // The library swallows a failed letter and answers that all is well.
    const letter = { failed: false }
    const response = await sending.run(letter, () =>
      this.#ask('email-otp/send-verification-otp', origin, { email: cleanEmail(email), type: 'sign-in' }),
    )
    return letter.failed ? null : response
  }

  signIn(email: string, code: string, origin: string): Promise<Response> {
    return this.#ask('sign-in/email-otp', origin, { email: cleanEmail(email), otp: code.trim() })
  }

  get google(): boolean {
    return !!this.#o.google
  }

  /** Where to send the person, and the cookie that will know them when they come back. */
  goToGoogle(origin: string): Promise<Response> {
    return this.#ask('sign-in/social', origin, { provider: 'google', callbackURL: '/', errorCallbackURL: '/' })
  }

  /** Google has sent the person back to us. */
  fromGoogle(query: string, cookie: string, origin: string): Promise<Response> {
    const base = this.#base(origin)
    return this.#auth.handler(new Request(`${base}/api/auth/callback/google${query}`, { headers: { cookie } }))
  }

  signOut(cookie: string, origin: string): Promise<Response> {
    return this.#ask('sign-out', origin, {}, cookie)
  }

  async who(cookie: string | undefined): Promise<Account | null> {
    if (!cookie) return null
    const session = await this.#auth.api.getSession({ headers: new Headers({ cookie }) })
    if (!session?.user.emailVerified) return null
    const id = this.#fingerprint(session.user.email)
    const known = this.#db.prepare('SELECT 1 FROM people WHERE id = ? AND user_id = ?').get(id, session.user.id)
    if (!known) this.#db.prepare('INSERT OR REPLACE INTO people (id, user_id) VALUES (?, ?)').run(id, session.user.id)
    return this.#account(id)
  }

  /** The name they came in with, for the next time. */
  called(id: string, name: string): void {
    this.#db.prepare('UPDATE people SET name = ? WHERE id = ?').run(name, id)
  }

  reminders(id: string): ReminderChoice {
    const row = this.#db.prepare('SELECT remind_email, remind_hour, remind_soon FROM people WHERE id = ?').get(id)
    return { email: row?.remind_email === 1, hour: row?.remind_hour === 1, soon: row?.remind_soon === 1 }
  }

  chooseReminders(id: string, change: Partial<ReminderChoice>): ReminderChoice {
    const { email, hour, soon } = { ...this.reminders(id), ...change }
    this.#db
      .prepare('UPDATE people SET remind_email = ?, remind_hour = ?, remind_soon = ? WHERE id = ?')
      .run(Number(email), Number(hour), Number(soon), id)
    return this.reminders(id)
  }

  role(id: string): Role {
    return this.#account(id).role
  }

  isBlocked(id: string): boolean {
    return this.#account(id).blocked
  }

  level(id: string): Level {
    return levelOf(this.#tally(id).circles)
  }

  finished(circleId: string, people: { accountId: string; spoke: boolean; hears: number; heard: number }[]): void {
    this.#together(() => {
      for (const { accountId, spoke, hears, heard } of people) {
        const counted = this.#db
          .prepare("INSERT OR IGNORE INTO events (id, account_id, kind, at, circle_id) VALUES (?, ?, 'circle', ?, ?)")
          .run(randomUUID(), accountId, this.#now(), circleId)
        if (Number(counted.changes) === 0) continue
        this.#db
          .prepare(`
            INSERT INTO tallies (account_id, circles, spoke, hears, heard) VALUES (?, 1, ?, ?, ?)
            ON CONFLICT (account_id) DO UPDATE SET circles = circles + 1,
              spoke = spoke + excluded.spoke, hears = hears + excluded.hears, heard = heard + excluded.heard`)
          .run(accountId, spoke ? 1 : 0, hears, heard)
      }
    })
  }

  removed(accountId: string, about: { circleId: string; by: string; name: string }): void {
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
      `${about.name} (${this.#account(accountId).email}) was reported by ${this.#account(about.by).email}.`,
      `Circle: ${about.circleId}`,
      about.note ? `What happened: ${about.note}` : 'They wrote nothing more.',
      'You can decide about it on the Owner page of the app.',
    ].join('\n\n')
    // The report is already kept, so a lost letter loses nothing.
    mail({ to: ownerEmail, subject: 'Evening Circle: a report', text }).catch((error) =>
      console.error('A report could not be mailed:', reasonOf(error)),
    )
  }

  remind(accountIds: string[], { circleId, minutes, others }: { circleId: string; minutes: number; others: number }): void {
    const { mail, publicUrl } = this.#o
    if (!mail) return
    const soon = minutes === 60 ? 'in an hour' : `in ${minutes} minutes`
    const text = [
      `Your circle starts ${soon}.`,
      others > 0 && (others === 1 ? 'One more person has a place beside you.' : `${others} more people have a place beside you.`),
      publicUrl && `Come in: ${new URL(publicUrl).origin}/#c=${circleId}`,
      minutes > 15 ? 'If you can’t come, open the circle and press “I can’t come”.' : 'Write down where you stopped, and come as you are.',
      'You asked for this reminder. To turn it off, open “You” in the app.',
    ]
    const letters = accountIds.flatMap((id) => {
      const wants = this.reminders(id)
      if (!wants.email || !(minutes === 60 ? wants.hour : wants.soon)) return []
      const to = this.#account(id).email
      return to ? [{ to, subject: `Your circle starts ${soon}`, text: text.filter(Boolean).join('\n\n') }] : []
    })
    // One after another: a mail service may take a crowd at once for spam.
    void (async () => {
      for (const letter of letters) {
        await mail(letter).catch((error) => console.error('A reminder could not be mailed:', reasonOf(error)))
      }
    })()
  }

  /** Works for a deleted account too. False for the owner and for people we know nothing of. */
  setBlocked(id: string, blocked: boolean, by: string): boolean {
    if (id === this.#ownerId || !this.#isKnown(id)) return false
    if (this.isBlocked(id) === blocked) return true
    this.#together(() => {
      this.#stand(id, 'blocked', blocked)
      if (blocked) this.#stand(id, 'host', false)
      this.#record(id, blocked ? 'blocked' : 'unblocked', { by })
    })
    return true
  }

  setHost(id: string, host: boolean): boolean {
    const account = this.#account(id)
    if (account.email === null || account.role === 'owner' || (host && account.blocked)) return false
    this.#stand(id, 'host', host)
    return true
  }

  judge(eventId: string, verdict: 'upheld' | 'dismissed'): boolean {
    const done = this.#db
      .prepare("UPDATE events SET verdict = ? WHERE id = ? AND kind IN ('reported', 'removed')")
      .run(verdict, eventId)
    return Number(done.changes) > 0
  }

  /** What people see about themselves. Nobody is told of a report: they might guess who wrote it. */
  mine(id: string): MyAccount | null {
    const { email, diary, role, blocked } = this.#account(id)
    if (email === null || diary === null) return null
    const history = this.#events(id)
      .filter((e) => e.verdict !== 'dismissed')
      .flatMap(({ kind, at }) => (kind === 'reported' || kind === 'circle' ? [] : [{ kind, at }]))
    const name = this.#db.prepare('SELECT name FROM people WHERE id = ?').get(id)?.name
    return { id, diary, email, name: name ? String(name) : null, role, blocked, tally: this.#tally(id), reminders: this.reminders(id), history }
  }

  overview(): OwnerView {
    const ids = this.#db
      .prepare(`
        SELECT id FROM people
        UNION SELECT account_id FROM events WHERE kind != 'circle'
        UNION SELECT account_id FROM standing WHERE blocked = 1`)
      .all()
    const accounts = ids.map(({ id }): OwnerAccount => {
      const { diary: _, ...account } = this.#account(String(id))
      const events = this.#events(account.id).filter((e) => e.kind !== 'circle')
      const { circles } = this.#tally(account.id)
      const clean = !events.some((e) => e.kind === 'blocked' || e.verdict === 'upheld')
      const readyToHost =
        account.email !== null && account.role === 'member' && !account.blocked && clean && circles > CIRCLES_BEFORE_HOSTING
      return { ...account, circles, readyToHost, events }
    })
    const latest = (a: OwnerAccount) => a.events[0]?.at ?? 0
    return { accounts: accounts.sort((a, b) => latest(b) - latest(a) || b.circles - a.circles) }
  }

  /** Forgets the person, but not a block, nor what is upheld or still undecided. */
  delete(id: string): void {
    const user = this.#db.prepare('SELECT user_id FROM people WHERE id = ?').get(id)
    const { email } = this.#account(id)
    if (!user || email === null) return
    this.#together(() => {
      const run = (sql: string, ...values: string[]) => void this.#db.prepare(sql).run(...values)
      run('DELETE FROM verification WHERE identifier = ?', `sign-in-otp-${email}`)
      run('DELETE FROM session WHERE userId = ?', String(user.user_id))
      run('DELETE FROM account WHERE userId = ?', String(user.user_id))
      run('DELETE FROM user WHERE id = ?', String(user.user_id))
      run('DELETE FROM people WHERE id = ?', id)
      run('UPDATE standing SET host = 0 WHERE account_id = ?', id)
      run('DELETE FROM standing WHERE account_id = ? AND blocked = 0', id)
      run('DELETE FROM tallies WHERE account_id = ?', id)
      run("DELETE FROM events WHERE account_id = ? AND (kind = 'circle' OR verdict = 'dismissed')", id)
    })
  }

  dispose(): void {
    this.#db.close()
  }

  #fingerprint(email: string): string {
    return createHmac('sha256', this.#o.secret).update(`person:${cleanEmail(email)}`).digest('base64url').slice(0, 22)
  }

  #account(id: string): Account {
    const user = this.#db.prepare('SELECT u.id, u.email FROM people p JOIN user u ON u.id = p.user_id WHERE p.id = ?').get(id)
    const standing = this.#db.prepare('SELECT host, blocked FROM standing WHERE account_id = ?').get(id)
    const owner = id === this.#ownerId
    return {
      id,
      email: user ? String(user.email) : null,
      diary: user ? String(user.id) : null,
      role: owner ? 'owner' : standing?.host === 1 ? 'host' : 'member',
      blocked: !owner && standing?.blocked === 1,
    }
  }

  #isKnown(id: string): boolean {
    const known = this.#db
      .prepare('SELECT 1 FROM people WHERE id = ? UNION SELECT 1 FROM standing WHERE account_id = ? UNION SELECT 1 FROM events WHERE account_id = ?')
      .get(id, id, id)
    return known !== undefined
  }

  #tally(id: string): Tally {
    const row = this.#db.prepare('SELECT * FROM tallies WHERE account_id = ?').get(id)
    const count = (name: keyof Tally) => Number(row?.[name] ?? 0)
    return { circles: count('circles'), spoke: count('spoke'), hears: count('hears'), heard: count('heard') }
  }

  #stand(id: string, what: 'host' | 'blocked', value: boolean): void {
    this.#db.prepare('INSERT OR IGNORE INTO standing (account_id) VALUES (?)').run(id)
    this.#db.prepare(`UPDATE standing SET ${what} = ? WHERE account_id = ?`).run(value ? 1 : 0, id)
  }

  #record(
    accountId: string,
    kind: AccountEvent['kind'],
    { circleId = null, by, name = null, note = null }: { circleId?: string | null; by: string; name?: string | null; note?: string | null },
  ): void {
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
        by: row.by_account === null ? null : this.#account(String(row.by_account)).email,
        verdict: row.verdict as AccountEvent['verdict'],
      }))
  }

  #together(work: () => void): void {
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      work()
      this.#db.exec('COMMIT')
    } catch (error) {
      this.#db.exec('ROLLBACK')
      throw error
    }
  }

  #base(origin: string): string {
    return this.#o.publicUrl ? new URL(this.#o.publicUrl).origin : origin
  }

  #ask(route: string, origin: string, body: object, cookie?: string): Promise<Response> {
    const base = this.#base(origin)
    const headers = new Headers({ 'content-type': 'application/json', origin: base })
    if (cookie) headers.set('cookie', cookie)
    return this.#auth.handler(new Request(`${base}/api/auth/${route}`, { method: 'POST', headers, body: JSON.stringify(body) }))
  }
}

/** Whether the letter of the request being answered right now has failed. */
const sending = new AsyncLocalStorage<{ failed: boolean }>()

/** We never act at Google on anybody's behalf. */
const NO_TOKENS = { accessToken: null, refreshToken: null, idToken: null }

function createAuth(db: DatabaseSync, { secret, mail, publicUrl, google }: AccountsOptions) {
  return betterAuth({
    database: db,
    secret,
    baseURL: publicUrl ?? undefined,
    basePath: '/api/auth',
    session: { expiresIn: 90 * DAY_S, updateAge: DAY_S },
    // The app counts requests itself: everyone at the venue shares one address.
    rateLimit: { enabled: false },
    telemetry: { enabled: false },
    // Google tells us only the address. Everything else it would say is neither asked for nor kept.
    ...(google && {
      socialProviders: {
        google: {
          ...google,
          disableDefaultScope: true,
          scope: ['openid', 'email'],
          includeGrantedScopes: false,
          prompt: 'select_account' as const,
          // An address Google has not confirmed is no address: anybody could have written it there.
          mapProfileToUser: (profile: { email_verified?: boolean }) => (profile.email_verified === true ? {} : { email: '' }),
        },
      },
    }),
    databaseHooks: {
      user: { create: { before: async (user) => (user.emailVerified ? { data: { ...user, name: '', image: null } } : false) } },
      account: {
        create: { before: async (account) => ({ data: { ...account, ...NO_TOKENS } }) },
        update: { before: async (account) => ({ data: { ...account, ...NO_TOKENS } }) },
      },
    },
    // Its messages can carry addresses and codes.
    logger: { disabled: true },
    advanced: { useSecureCookies: process.env.NODE_ENV === 'production' || publicUrl?.startsWith('https:') },
    plugins: [
      emailOTP({
        expiresIn: CODE_MINUTES * 60,
        storeOTP: 'hashed',
        async sendVerificationOTP({ email, otp }) {
          const letter = sending.getStore()
          try {
            if (!mail) throw new Error('No mail service')
            await mail({
              to: email,
              subject: `${otp} is your Evening Circle code`,
              text: `Your code: ${otp}\n\nIt works for ${CODE_MINUTES} minutes. If you didn’t ask for it, do nothing: nobody can come in without it.`,
            })
          } catch (error) {
            console.error('A code could not be mailed:', reasonOf(error))
            if (letter) letter.failed = true
          }
        },
      }),
    ],
  })
}
