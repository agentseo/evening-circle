import { createHash, randomBytes } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { type CircleKind, type Timing, planFarewell } from '../shared/phase.ts'

export interface CircleRow extends Timing {
  id: string
  solo: boolean
  /** Private circles are only for those who have the link. */
  open: boolean
  /** Made by somebody here, not the official evening or a practice. */
  made: boolean
  /** Their account, until the names are forgotten. */
  madeBy: string | null
}

export interface BookingRow {
  personId: string
  voiceId: string
  circleId: string
  /** Null in a practice for one, and in bookings made before there were accounts. */
  accountId: string | null
  name: string
  lit: boolean
  onTime: boolean
  out: boolean
  /** A host asked them to leave. The booking stays, so that they can't make another. */
  removed: boolean
}

export interface Totals {
  booked: number
  arrived: number
  onTime: number
  out: number
  /** How many agreed to share how they felt, and how many of those became calmer. */
  answered: number
  calmer: number
}

const randomId = (bytes: number) => randomBytes(bytes).toString('base64url')
const hash = (key: string) => createHash('sha256').update(key).digest('hex')

/** Circles, bookings and anonymous totals. What people say never gets here. */
export class Store {
  #db: DatabaseSync

  constructor(path: string) {
    this.#db = new DatabaseSync(path)
    this.#db.exec(`
      -- Deleted names must really be gone: no write-ahead log to linger in, and freed pages are wiped.
      PRAGMA journal_mode = DELETE;
      PRAGMA secure_delete = ON;
      CREATE TABLE IF NOT EXISTS circles (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        starts_at INTEGER,
        farewell_at INTEGER,
        created_at INTEGER NOT NULL,
        closed INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS bookings (
        key_hash TEXT PRIMARY KEY,
        person_id TEXT NOT NULL UNIQUE,
        voice_id TEXT NOT NULL UNIQUE,
        circle_id TEXT NOT NULL REFERENCES circles(id),
        name TEXT NOT NULL,
        booked_at INTEGER NOT NULL,
        lit INTEGER NOT NULL DEFAULT 0,
        on_time INTEGER NOT NULL DEFAULT 0,
        out INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS totals (
        circle_id TEXT PRIMARY KEY REFERENCES circles(id),
        booked INTEGER NOT NULL,
        arrived INTEGER NOT NULL,
        on_time INTEGER NOT NULL,
        out INTEGER NOT NULL,
        answered INTEGER NOT NULL,
        calmer INTEGER NOT NULL
      );
    `)
    // A database from before there were accounts grows into this one.
    this.#addColumn('circles', 'solo', 'INTEGER NOT NULL DEFAULT 0')
    if (this.#addColumn('bookings', 'account_id', 'TEXT')) {
      // Nobody could remove or report the people behind these, so they have to sign in and book again.
      this.#db.exec('DELETE FROM bookings WHERE circle_id IN (SELECT id FROM circles WHERE closed = 0)')
    }
    if (this.#addColumn('circles', 'open', 'INTEGER NOT NULL DEFAULT 1')) this.#db.exec('UPDATE circles SET open = 0 WHERE solo = 1')
    this.#addColumn('circles', 'made', 'INTEGER NOT NULL DEFAULT 0')
    this.#addColumn('circles', 'made_by', 'TEXT')
    // How many of the reminders have been sent.
    this.#addColumn('circles', 'reminded', 'INTEGER NOT NULL DEFAULT 0')
    this.#addColumn('bookings', 'removed', 'INTEGER NOT NULL DEFAULT 0')
    this.#db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS one_place_each
      ON bookings (circle_id, account_id) WHERE account_id IS NOT NULL`)
  }

  /** True when it was missing. */
  #addColumn(table: string, column: string, type: string): boolean {
    const known = this.#db.prepare(`PRAGMA table_info(${table})`).all()
    if (known.some((c) => c.name === column)) return false
    this.#db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`)
    return true
  }

  createCircle(
    kind: CircleKind,
    startsAt: number | null,
    now: number,
    { solo = false, open = !solo, madeBy = null }: Partial<Pick<CircleRow, 'solo' | 'open' | 'madeBy'>> = {},
  ): CircleRow {
    const id = randomId(6)
    const farewellAt = startsAt === null ? null : planFarewell(kind, startsAt)
    this.#db
      .prepare(`
        INSERT INTO circles (id, kind, starts_at, farewell_at, created_at, solo, open, made, made_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, kind, startsAt, farewellAt, now, solo ? 1 : 0, open ? 1 : 0, madeBy === null ? 0 : 1, madeBy)
    return { id, kind, startsAt, farewellAt, solo, open, made: madeBy !== null, madeBy }
  }

  circle(id: string): CircleRow | null {
    const row = this.#db.prepare('SELECT * FROM circles WHERE id = ?').get(id)
    return row ? toCircle(row) : null
  }

  openCircles(): CircleRow[] {
    return this.#db
      .prepare('SELECT * FROM circles WHERE closed = 0 ORDER BY starts_at IS NULL, starts_at')
      .all()
      .map(toCircle)
  }

  /** An open one. A private circle never stands in for the official evening. */
  eveningAt(startsAt: number): CircleRow | null {
    const row = this.#db.prepare("SELECT * FROM circles WHERE kind = 'evening' AND open = 1 AND starts_at = ?").get(startsAt)
    return row ? toCircle(row) : null
  }

  setTiming(id: string, startsAt: number, farewellAt: number): void {
    this.#db.prepare('UPDATE circles SET starts_at = ?, farewell_at = ? WHERE id = ?').run(startsAt, farewellAt, id)
  }

  /** Returns the secret key. Only its hash is stored. */
  book(circleId: string, name: string, now: number, accountId: string | null = null): { key: string; personId: string } {
    const key = randomId(24)
    const personId = randomId(6)
    this.#db
      .prepare(`
        INSERT INTO bookings (key_hash, person_id, voice_id, circle_id, name, booked_at, account_id)
        VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(hash(key), personId, randomId(9), circleId, name, now, accountId)
    return { key, personId }
  }

  bookingOf(circleId: string, accountId: string): BookingRow | null {
    const row = this.#db.prepare('SELECT * FROM bookings WHERE circle_id = ? AND account_id = ?').get(circleId, accountId)
    return row ? toBooking(row) : null
  }

  /** A new key to the same place. The old one stops working. */
  rekey(personId: string): string {
    const key = randomId(24)
    this.#db.prepare('UPDATE bookings SET key_hash = ? WHERE person_id = ?').run(hash(key), personId)
    return key
  }

  markRemoved(personId: string): void {
    this.#db.prepare('UPDATE bookings SET removed = 1 WHERE person_id = ?').run(personId)
  }

  findBooking(key: string): BookingRow | null {
    const row = this.#db.prepare('SELECT * FROM bookings WHERE key_hash = ?').get(hash(key))
    return row ? toBooking(row) : null
  }

  bookings(circleId: string): BookingRow[] {
    return this.#db
      .prepare('SELECT * FROM bookings WHERE circle_id = ? ORDER BY booked_at, rowid')
      .all(circleId)
      .map(toBooking)
  }

  cancel(personId: string): void {
    this.#db.prepare('DELETE FROM bookings WHERE person_id = ?').run(personId)
  }

  markLit(personId: string, onTime: boolean): void {
    this.#db.prepare('UPDATE bookings SET lit = 1, on_time = ? WHERE person_id = ?').run(onTime ? 1 : 0, personId)
  }

  markOut(personId: string): void {
    this.#db.prepare('UPDATE bookings SET out = 1 WHERE person_id = ?').run(personId)
  }

  close(circleId: string, answered = 0, calmer = 0): void {
    this.#db
      .prepare(`
        INSERT OR IGNORE INTO totals (circle_id, booked, arrived, on_time, out, answered, calmer)
        SELECT ?, COUNT(*), COALESCE(SUM(lit), 0), COALESCE(SUM(on_time), 0), COALESCE(SUM(out), 0), ?, ?
        FROM bookings WHERE circle_id = ?`)
      .run(circleId, answered, calmer, circleId)
    this.#db.prepare('UPDATE circles SET closed = 1 WHERE id = ?').run(circleId)
  }

  totals(circleId: string): Totals | null {
    const row = this.#db.prepare('SELECT * FROM totals WHERE circle_id = ?').get(circleId)
    if (!row) return null
    return {
      booked: Number(row.booked),
      arrived: Number(row.arrived),
      onTime: Number(row.on_time),
      out: Number(row.out),
      answered: Number(row.answered),
      calmer: Number(row.calmer),
    }
  }

  /** False when this reminder, or a later one, has been sent already. */
  markReminded(id: string, count: number): boolean {
    return this.#db.prepare('UPDATE circles SET reminded = ? WHERE id = ? AND reminded < ?').run(count, id, count).changes > 0
  }

  /** The official evening takes over an open circle already made for its time: it is held whoever cancels. */
  makeOfficial(id: string): void {
    this.#db.prepare('UPDATE circles SET made = 0, made_by = NULL WHERE id = ?').run(id)
  }

  /** As if it had never been made, so that its time can be taken again. */
  callOff(circleId: string): void {
    for (const table of ['totals', 'bookings']) this.#db.prepare(`DELETE FROM ${table} WHERE circle_id = ?`).run(circleId)
    this.#db.prepare('DELETE FROM circles WHERE id = ?').run(circleId)
  }

  /** The names of those who came, and of whoever made the circle. */
  forget(circleId: string): void {
    this.#db.prepare('DELETE FROM bookings WHERE circle_id = ?').run(circleId)
    this.#db.prepare('UPDATE circles SET made_by = NULL WHERE id = ?').run(circleId)
  }

  forgetMaker(accountId: string): void {
    this.#db.prepare('UPDATE circles SET made_by = NULL WHERE made_by = ?').run(accountId)
  }

  /** Practice circles that nobody ever started. */
  neverStarted(createdBefore: number): CircleRow[] {
    return this.#db
      .prepare('SELECT * FROM circles WHERE closed = 0 AND starts_at IS NULL AND created_at < ?')
      .all(createdBefore)
      .map(toCircle)
  }

  closedWithNames(): CircleRow[] {
    return this.#db
      .prepare(`
        SELECT * FROM circles
        WHERE closed = 1 AND (made_by IS NOT NULL OR id IN (SELECT DISTINCT circle_id FROM bookings))`)
      .all()
      .map(toCircle)
  }

  dispose(): void {
    this.#db.close()
  }
}

type Row = Record<string, unknown>

function toCircle(row: Row): CircleRow {
  return {
    id: String(row.id),
    kind: row.kind as CircleKind,
    startsAt: row.starts_at === null ? null : Number(row.starts_at),
    farewellAt: row.farewell_at === null ? null : Number(row.farewell_at),
    solo: row.solo === 1,
    open: row.open === 1,
    made: row.made === 1,
    madeBy: row.made_by === null ? null : String(row.made_by),
  }
}

function toBooking(row: Row): BookingRow {
  return {
    personId: String(row.person_id),
    voiceId: String(row.voice_id),
    circleId: String(row.circle_id),
    accountId: row.account_id === null ? null : String(row.account_id),
    name: String(row.name),
    lit: row.lit === 1,
    onTime: row.on_time === 1,
    out: row.out === 1,
    removed: row.removed === 1,
  }
}
