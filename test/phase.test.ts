import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type Timing, nextBoundary, phaseAt, planFarewell } from '../src/shared/phase.ts'

const MIN = 60_000
const start = Date.UTC(2026, 11, 26, 16, 0)
const evening: Timing = { kind: 'evening', startsAt: start, farewellAt: planFarewell('evening', start) }

test('an evening circle goes through every phase on time', () => {
  const at = (minutes: number) => phaseAt(evening, start + minutes * MIN)
  assert.equal(at(-6), 'booking')
  assert.equal(at(-5), 'gather')
  assert.equal(at(0), 'silence')
  assert.equal(at(2), 'circle')
  assert.equal(at(16.99), 'circle')
  assert.equal(at(17), 'farewell')
  assert.equal(at(20), 'closed')
})

test('a stored farewell time moves the end of the circle', () => {
  const early = { ...evening, farewellAt: start + 8 * MIN }
  assert.equal(phaseAt(early, start + 9 * MIN), 'farewell')
  assert.equal(phaseAt(early, start + 11 * MIN), 'closed')
})

test('a practice circle waits for its first lamp', () => {
  const waiting: Timing = { kind: 'practice', startsAt: null, farewellAt: null }
  assert.equal(phaseAt(waiting, start), 'gather')
  assert.equal(nextBoundary(waiting, start), null)
})

test('the next boundary is always ahead', () => {
  assert.equal(nextBoundary(evening, start - 6 * MIN), start - 5 * MIN)
  assert.equal(nextBoundary(evening, start), start + 2 * MIN)
  assert.equal(nextBoundary(evening, start + 30 * MIN), null)
})
