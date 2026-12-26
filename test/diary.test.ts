import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import type { CircleInfo, Moment } from '../src/shared/protocol.ts'

/** A browser's storage, which can also refuse to work. */
const disk = new Map<string, string>()
let full = false
Object.defineProperty(globalThis, 'localStorage', {
  value: {
    getItem: (key: string) => disk.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (full) throw new Error('QuotaExceededError')
      disk.set(key, value)
    },
    removeItem: (key: string) => void disk.delete(key),
  },
})
const { clearDiary, keepCircle, lastNight, removeEntry, toMarkdown, updateEntry } = await import('../src/client/diary.ts')

const HOUR = 60 * 60_000
const startsAt = Date.UTC(2026, 11, 26, 16, 0)
const circle = (id: string, at = startsAt): CircleInfo => ({
  id,
  kind: 'evening',
  startsAt: at,
  farewellAt: at + 17 * 60_000,
  booked: 2,
})
const moment = (id: string, personId: string, text: string): Moment => ({ id, personId, text, at: startsAt })
const onDisk = () => JSON.parse(disk.get('circle.diary') ?? '[]')

beforeEach(() => {
  full = false
  clearDiary()
})

test('an entry keeps my words and nobody else’s', () => {
  keepCircle(circle('a'), 'me', [moment('1', 'me', 'Rain'), moment('2', 'bo', 'A secret of Bo')])
  keepCircle(circle('a'), 'me', [moment('1', 'me', 'Rain'), moment('3', 'me', 'Tea')])
  assert.deepEqual(onDisk()[0].shared.map((s: { text: string }) => s.text), ['Rain', 'Tea'])
  assert.ok(!disk.get('circle.diary')?.includes('Bo'))
})

test('answers survive a reload that brings back an empty circle', () => {
  keepCircle(circle('a'), 'me', [moment('1', 'me', 'Rain')])
  updateEntry('a', { before: 2, taking: 'Half a thou' })
  keepCircle(circle('a'), 'me', [])
  assert.deepEqual([onDisk().length, onDisk()[0].taking, onDisk()[0].before], [1, 'Half a thou', 2])
  assert.equal(onDisk()[0].shared.length, 1)
})

test('when the browser refuses to save, the page keeps going', () => {
  full = true
  keepCircle(circle('a'), 'me', [])
  updateEntry('a', { after: 5 })
  updateEntry('a', { taking: 'Still here' })
  assert.deepEqual(onDisk(), [])
  full = false
  updateEntry('a', { endedAt: startsAt })
  assert.deepEqual([onDisk()[0].after, onDisk()[0].taking], [5, 'Still here'])
})

test('one entry or the whole diary can be deleted', () => {
  keepCircle(circle('a'), 'me', [])
  keepCircle(circle('b', startsAt + 24 * HOUR), 'me', [])
  removeEntry('a')
  assert.deepEqual(onDisk().map((e: { circleId: string }) => e.circleId), ['b'])
  clearDiary()
  assert.deepEqual(onDisk(), [])
})

test('last night’s entry waits for the morning, and is gone from the first screen a day later', () => {
  keepCircle(circle('a'), 'me', [])
  updateEntry('a', { endedAt: startsAt + 20 * 60_000 })
  const at = (hours: number) => lastNight(onDisk(), startsAt + hours * HOUR)
  assert.equal(at(1), null)
  assert.equal(at(9)?.circleId, 'a')
  assert.equal(at(40), null)
})

test('the file has every answer, and nothing about the skipped ones', () => {
  keepCircle(circle('a'), 'me', [moment('1', 'me', 'Rain\nand tea')])
  updateEntry('a', { before: 1, after: 5, taking: 'Call for no reason', morning: 'Quiet' })
  const full = toMarkdown(onDisk())
  for (const part of ['Tense → Calm', '> Rain\n> and tea', '> Call for no reason', '> Quiet']) assert.ok(full.includes(part))
  clearDiary()
  keepCircle(circle('b'), 'me', [])
  assert.match(toMarkdown(onDisk()), /^# Your diary\n\n## [^\n]+\n$/)
})
