import type { DatabaseSync } from 'node:sqlite'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { type Entry, MAX_ROWS, type Row, type SyncRequest } from '../shared/diary.ts'
import { LIMITS, MARKS, type Mark } from '../shared/protocol.ts'

/** Room for a thousand ordinary evenings. Nothing else in the app needs more than a few kilobytes. */
const BODY_LIMIT = 1024 * 1024
const MAX_ID = 64
/** A restarted server lets a person write their moments anew, and the diary has kept the earlier ones. */
const MAX_SHARED = LIMITS.momentsPerPerson * 4

/** The diaries of those who have an account. Only their owners ever get them back. */
export class Diaries {
  readonly now: () => number
  #db: DatabaseSync

  constructor(db: DatabaseSync, now: () => number = Date.now) {
    this.#db = db
    this.now = now
    db.exec(`
      CREATE TABLE IF NOT EXISTS diary (
        account_id TEXT NOT NULL,
        id TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        entry TEXT,
        PRIMARY KEY (account_id, id)
      )`)
  }

  /** Merges the rows of one device and returns the whole diary. */
  sync(accountId: string, rows: Row[]): Row[] {
    const now = this.now()
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      const known = new Map(
        this.#db
          .prepare('SELECT id, updated_at FROM diary WHERE account_id = ?')
          .all(accountId)
          .map((row) => [String(row.id), Number(row.updated_at)]),
      )
      const put = this.#db.prepare(`
        INSERT INTO diary (account_id, id, updated_at, entry) VALUES (?, ?, ?, ?)
        ON CONFLICT (account_id, id) DO UPDATE SET updated_at = excluded.updated_at, entry = excluded.entry`)
      for (const value of rows) {
        const row = rowOf(value)
        if (!row) continue
        const updatedAt = Math.min(row.updatedAt, now)
        const before = known.get(row.id)
        if (before === undefined ? known.size >= MAX_ROWS : updatedAt <= before) continue
        put.run(accountId, row.id, updatedAt, row.entry && JSON.stringify(row.entry))
        known.set(row.id, updatedAt)
      }
      const all = this.#db
        .prepare('SELECT id, updated_at, entry FROM diary WHERE account_id = ? ORDER BY rowid')
        .all(accountId)
        .map((row) => ({
          id: String(row.id),
          updatedAt: Number(row.updated_at),
          entry: row.entry === null ? null : (JSON.parse(String(row.entry)) as Entry),
        }))
      this.#db.exec('COMMIT')
      return all
    } catch (error) {
      this.#db.exec('ROLLBACK')
      throw error
    }
  }

  forget(accountId: string): void {
    this.#db.prepare('DELETE FROM diary WHERE account_id = ?').run(accountId)
  }
}

/** Adds POST /api/diary/sync. */
export function diaryRoutes(
  app: FastifyInstance,
  diaries: Diaries,
  who: (request: FastifyRequest) => Promise<{ id: string } | null>,
): void {
  app.post('/api/diary/sync', { bodyLimit: BODY_LIMIT }, async (request, reply) => {
    const account = await who(request)
    if (!account) return reply.code(401).send({ error: 'sign-in' })
    const rows = (request.body as Partial<SyncRequest> | null)?.rows
    if (!Array.isArray(rows)) return reply.code(400).send({ error: 'rows' })
    // Read before merging: a row clipped to the server's time is never older than this.
    const now = diaries.now()
    return { now, rows: diaries.sync(account.id, rows) }
  })
}

type Fields = Record<string, unknown>

const isObject = (value: unknown): value is Fields => typeof value === 'object' && value !== null
const isText = (value: unknown, max: number): value is string => typeof value === 'string' && value.length <= max
const isId = (value: unknown): value is string => isText(value, MAX_ID) && value.length > 0
const isTime = (value: unknown): value is number => Number.isFinite(value) && (value as number) >= 0
const isMark = (value: unknown): value is Mark | null => value === null || MARKS.includes(value as Mark)

/** Null for a row that is not what the app writes. */
function rowOf(value: unknown): Row | null {
  if (!isObject(value) || !isId(value.id) || !isTime(value.updatedAt)) return null
  const { id, updatedAt } = value
  if (value.entry === null) return { id, updatedAt, entry: null }
  const entry = entryOf(value.entry)
  return entry?.id === id ? { id, updatedAt, entry } : null
}

/** A copy with only the known fields, or null if any of them is wrong. */
function entryOf(value: unknown): Entry | null {
  if (!isObject(value)) return null
  const { id, practice, startedAt, before, after, counted, shared, taking, endedAt, morning } = value
  if (!isId(id) || typeof practice !== 'boolean' || !isTime(startedAt)) return null
  if (!isMark(before) || !isMark(after) || (counted !== null && typeof counted !== 'boolean')) return null
  if (!isText(taking, LIMITS.taking) || !isText(morning, LIMITS.note) || (endedAt !== null && !isTime(endedAt))) return null
  if (!Array.isArray(shared) || shared.length > MAX_SHARED) return null
  const moments: Entry['shared'] = []
  for (const moment of shared as unknown[]) {
    if (!isObject(moment) || !isId(moment.id) || !isText(moment.text, LIMITS.moment)) return null
    moments.push({ id: moment.id, text: moment.text })
  }
  return { id, practice, startedAt, before, after, counted, shared: moments, taking, endedAt, morning }
}
