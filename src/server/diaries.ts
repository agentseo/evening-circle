import type { DatabaseSync } from 'node:sqlite'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { Row } from '../shared/diary.ts'

export class Diaries {
  constructor(_db: DatabaseSync, _now: () => number = Date.now) {}

  /** Merges the rows of one device and returns the whole diary. */
  sync(_accountId: string, _rows: Row[]): Row[] {
    throw new Error('Stream D')
  }

  forget(_accountId: string): void {}
}

/** Adds POST /api/diary/sync. */
export function diaryRoutes(
  _app: FastifyInstance,
  _diaries: Diaries,
  _who: (request: FastifyRequest) => Promise<{ id: string } | null>,
): void {}
