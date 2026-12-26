import assert from 'node:assert/strict'
import { test } from 'node:test'
import { countDiary } from '../src/client/growth-words.ts'
import type { Entry } from '../src/shared/diary.ts'
import { type AchievementId, achievements, levelOf } from '../src/shared/growth.ts'

test('the lamp grows at one, three, seven, eleven and thirty whole circles', () => {
  const circles = [0, 1, 2, 3, 6, 7, 10, 11, 29, 30]
  assert.deepEqual(circles.map(levelOf), [0, 1, 1, 2, 2, 3, 3, 4, 4, 5])
})

test('every achievement is reached exactly at its threshold', () => {
  const nothing = { circles: 0, spoke: 0, hears: 0, heard: 0, mornings: 0 }
  const thresholds: [AchievementId, keyof typeof nothing, number][] = [
    ['first-circle', 'circles', 1],
    ['first-voice', 'spoke', 1],
    ['first-hear', 'hears', 1],
    ['hour-of-silence', 'circles', 30],
    ['seven-mornings', 'mornings', 7],
  ]
  for (const [id, counted, needed] of thresholds) {
    const done = (count: number) => achievements({ ...nothing, [counted]: count }).find((a) => a.id === id)?.done
    assert.equal(done(needed - 1), false, `${id} too early`)
    assert.equal(done(needed), true, `${id} missed`)
  }
})

const evening: Entry = {
  id: 'circle.person',
  practice: false,
  startedAt: 0,
  before: null,
  after: null,
  counted: null,
  shared: [],
  taking: '',
  endedAt: null,
  morning: '',
}

test('mornings are those written about, calmer evenings those that ended calmer', () => {
  const entries: Entry[] = [
    { ...evening, morning: 'Slept well', before: 2, after: 4 },
    { ...evening, morning: ' \n ', before: 3, after: 3 },
    { ...evening, before: 4, after: 2 },
    { ...evening, before: 2 },
    { ...evening, after: 5 },
  ]
  assert.deepEqual(countDiary(entries), { mornings: 1, calmer: 1 })
  assert.deepEqual(countDiary([]), { mornings: 0, calmer: 0 })
})

test('practice counts nowhere', () => {
  assert.deepEqual(countDiary([{ ...evening, practice: true, morning: 'Fine', before: 1, after: 5 }]), {
    mornings: 0,
    calmer: 0,
  })
})
