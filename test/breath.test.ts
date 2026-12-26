import assert from 'node:assert/strict'
import { test } from 'node:test'
import { breathAt } from '../src/shared/breath.ts'

const START = 1_000_000

test('a breath is four seconds in and six seconds out', () => {
  assert.deepEqual(breathAt(START, START), { rising: true, fullness: 0 })
  assert.equal(breathAt(START, START + 3_999).rising, true)
  assert.equal(breathAt(START, START + 4_000).rising, false)
  assert.ok(breathAt(START, START + 4_000).fullness > 0.999)
  assert.ok(breathAt(START, START + 9_999).fullness < 0.001)
  assert.deepEqual(breathAt(START, START + 10_000), { rising: true, fullness: 0 })
})

test('the light grows all the way in and fades all the way out', () => {
  for (let t = 100; t < 10_000; t += 100) {
    const change = breathAt(START, START + t).fullness - breathAt(START, START + t - 100).fullness
    assert.ok(t <= 4_000 ? change > 0 : change < 0, `at ${t} ms`)
  }
})

test('people who are still gathering already breathe towards the start', () => {
  assert.deepEqual(breathAt(START, START - 20_000), { rising: true, fullness: 0 })
  assert.equal(breathAt(START, START - 1).rising, false)
})
