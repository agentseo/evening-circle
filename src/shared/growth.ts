import type { Tally } from './account.ts'

/** 0 nothing yet, 1 spark, 2 candle, 3 lantern, 4 keeper, 5 lighthouse. */
export type Level = 0 | 1 | 2 | 3 | 4 | 5

/** Whole circles needed for each level, starting with the first. */
export const LEVEL_CIRCLES = [1, 3, 7, 11, 30] as const

export function levelOf(circles: number): Level {
  return LEVEL_CIRCLES.filter((needed) => circles >= needed).length as Level
}

export type AchievementId = 'first-circle' | 'first-voice' | 'first-hear' | 'hour-of-silence' | 'seven-mornings'

export function achievements(done: Tally & { mornings: number }): { id: AchievementId; done: boolean }[] {
  return [
    { id: 'first-circle', done: done.circles >= 1 },
    { id: 'first-voice', done: done.spoke >= 1 },
    { id: 'first-hear', done: done.hears >= 1 },
    // Two minutes of silence in every circle.
    { id: 'hour-of-silence', done: done.circles >= 30 },
    { id: 'seven-mornings', done: done.mornings >= 7 },
  ]
}
