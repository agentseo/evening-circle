import { createHash, randomBytes } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { type CircleKind, type Timing, planFarewell } from '../shared/phase.ts'

export interface CircleRow extends Timing {
  id: string
}

export interface BookingRow {
  personId: string
  voiceId: string
  circleId: string
  name: string
  lit: boolean
  onTime: boolean
  out: boolean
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
  }

  createCircle(kind: CircleKind, startsAt: number | null, now: number): CircleRow {
    const id = randomId(6)
    const farewellAt = startsAt === null ? null : planFarewell(kind, startsAt)
    this.#db
      .prepare('INSERT INTO circles (id, kind, starts_at, farewell_at, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, kind, startsAt, farewellAt, now)
    return { id, kind, startsAt, farewellAt }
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

  eveningAt(startsAt: number): CircleRow | null {
    const row = this.#db.prepare("SELECT * FROM circles WHERE kind = 'evening' AND starts_at = ?").get(startsAt)
    return row ? toCircle(row) : null
  }

  setTiming(id: string, startsAt: number, farewellAt: number): void {
    this.#db.prepare('UPDATE circles SET starts_at = ?, farewell_at = ? WHERE id = ?').run(startsAt, farewellAt, id)
  }

  /** Returns the secret key. Only its hash is stored. */
  book(circleId: string, name: string, now: number): { key: string; personId: string } {
    const key = randomId(24)
    const personId = randomId(6)
    this.#db
      .prepare('INSERT INTO bookings (key_hash, person_id, voice_id, circle_id, name, booked_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(hash(key), personId, randomId(9), circleId, name, now)
    return { key, personId }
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

  forget(circleId: string): void {
    this.#db.prepare('DELETE FROM bookings WHERE circle_id = ?').run(circleId)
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
      .prepare('SELECT * FROM circles WHERE closed = 1 AND id IN (SELECT DISTINCT circle_id FROM bookings)')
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
  }
}

function toBooking(row: Row): BookingRow {
  return {
    personId: String(row.person_id),
    voiceId: String(row.voice_id),
    circleId: String(row.circle_id),
    name: String(row.name),
    lit: row.lit === 1,
    onTime: row.on_time === 1,
    out: row.out === 1,
  }
}
