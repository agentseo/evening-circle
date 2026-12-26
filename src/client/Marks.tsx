import { MARKS, type Mark } from '../shared/protocol.ts'
import { words } from './words.ts'

/** Five steps from tense to calm. A second tap takes the answer back. */
export function Marks(props: { label: string; value: Mark | null; onChange: (value: Mark | null) => void }) {
  const { label, value, onChange } = props
  const [tense, calm] = [words.marks.levels[0], words.marks.levels[4]]
  return (
    <fieldset className="marks">
      <legend>{label}</legend>
      <div>
        {MARKS.map((mark) => (
          <button
            key={mark}
            type="button"
            aria-pressed={value === mark}
            aria-label={words.marks.levels[mark - 1]}
            onClick={() => onChange(value === mark ? null : mark)}
          />
        ))}
      </div>
      <p aria-hidden="true">
        <span>{tense}</span>
        <span>{calm}</span>
      </p>
    </fieldset>
  )
}
