import type { Entry } from '../shared/diary.ts'
import type { AchievementId, Level } from '../shared/growth.ts'

/** What the lamp page counts from my own diary. It lives here so that it can be tested without React. */
export function countDiary(entries: readonly Entry[]): { mornings: number; calmer: number } {
  const evenings = entries.filter((e) => !e.practice)
  return {
    mornings: evenings.filter((e) => e.morning.trim()).length,
    calmer: evenings.filter((e) => e.before !== null && e.after !== null && e.after > e.before).length,
  }
}

const LAMPS: Record<Level, string> = {
  0: 'A small lamp',
  1: 'A spark',
  2: 'A candle',
  3: 'A lantern',
  4: 'A keeper’s lantern',
  5: 'A lighthouse',
}

const many = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`

export const growthWords = {
  lamp: (level: Level) => LAMPS[level],
  /** How far the next shape is. The lamp has no deadline and never goes back. */
  next: (circles: number, level: Level) =>
    `${many(circles, 'more whole circle')} and it becomes ${LAMPS[level].replace(/^A/, 'a')}. It will wait for you.`,
  last: 'Your lamp has grown all the way. Its light is there for whoever comes.',
  numbers: 'So far',
  evenings: (count: number) => (count === 1 ? 'evening in the circle' : 'evenings in the circle'),
  minutes: 'minutes of shared silence',
  calmer: (count: number) => (count === 1 ? 'evening you left calmer' : 'evenings you left calmer'),
  heard: (count: number) => (count === 1 ? 'time someone heard you' : 'times someone heard you'),
  along: 'Along the way',
  reached: 'Reached',
  notYet: 'Not yet',
  achievements: {
    'first-circle': { title: 'First light', need: 'Stay through one whole circle.' },
    'first-voice': { title: 'Your voice', need: 'Say something aloud in a circle.' },
    'first-hear': { title: 'A good listener', need: 'Tell someone “I hear you”.' },
    'hour-of-silence': { title: 'An hour of silence', need: 'Thirty circles, two quiet minutes each.' },
    'seven-mornings': { title: 'Seven mornings', need: 'Write about the morning after, seven times.' },
  } satisfies Record<AchievementId, { title: string; need: string }>,
}
