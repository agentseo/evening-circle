import type { Tally } from '../shared/account.ts'
import { achievements, LEVEL_CIRCLES, type Level, levelOf } from '../shared/growth.ts'
import { useDiary } from './diary.ts'
import { Portrait } from './Field.tsx'
import { countDiary, growthWords as words } from './growth-words.ts'
import './growth.css'

/** My lamp, my numbers and achievements. Mornings and calmer evenings are counted from my own diary. */
export function Growth({ tally }: { tally: Tally }) {
  const { entries } = useDiary()
  const { mornings, calmer } = countDiary(entries)
  const level = levelOf(tally.circles)
  const needed: number | undefined = LEVEL_CIRCLES[level as number]
  const numbers = [
    [tally.circles, words.evenings(tally.circles)],
    [tally.circles * 2, words.minutes],
    [calmer, words.calmer(calmer)],
    [tally.heard, words.heard(tally.heard)],
  ] as const

  return (
    <section className="growth">
      <div className="growth-lamp">
        <Portrait rank={level} />
        <h2>{words.lamp(level)}</h2>
        <p>{needed === undefined ? words.last : words.next(needed - tally.circles, (level + 1) as Level)}</p>
      </div>

      <h3>{words.numbers}</h3>
      <ul className="growth-numbers">
        {numbers.map(([count, label]) => (
          <li key={label}>
            <strong>{count}</strong> <span>{label}</span>
          </li>
        ))}
      </ul>

      <h3>{words.along}</h3>
      <ul className="growth-marks">
        {achievements({ ...tally, mornings }).map(({ id, done }) => (
          <li key={id} data-done={done}>
            <strong>{words.achievements[id].title}</strong>
            <span>{done ? words.reached : `${words.notYet}. ${words.achievements[id].need}`}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}
