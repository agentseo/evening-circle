import { useEffect, useMemo, useRef, useState } from 'react'
import { breathAt } from '../shared/breath.ts'
import type { Person } from '../shared/protocol.ts'
import { words } from './words.ts'

type Lamp = Omit<Person, 'voiceId'>

interface Props {
  people: Lamp[]
  meId: string | null
  /** The start of the silence while the lamps lead the breath, otherwise null. */
  breathingFrom: number | null
  /** The server's clock, the same for everyone. */
  now: () => number
  /** Whose words are on the screen now. Their lamp brightens, the others step back. */
  speakerId: string | null
  hidden: ReadonlySet<string>
  /** Changes each time someone hears me: my lamp flares. */
  flare: number
  onPerson?: (id: string) => void
}

interface Spot {
  x: number
  y: number
  scale: number
}

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5))
const NAMES_FIT = 12
/** The glow and the reflections run on under the words below, so the water has no visible edge. */
const SPILL = 130
const FLAMES = ['255, 184, 108', '255, 163, 92', '255, 205, 140', '248, 150, 112']

/** Lamps float on dark water. Mine is nearest, the others drift away towards the far shore. */
function place(index: number, count: number, width: number, height: number): Spot {
  if (index === 0) return { x: width / 2, y: height - 68, scale: 1.25 }
  const spread = Math.sqrt((index - 0.4) / Math.max(count - 1, 7))
  const angle = index * GOLDEN_ANGLE
  const reach = Math.min(width * 0.42, 440)
  const y = height * (0.36 + 0.25 * spread * Math.sin(angle))
  return { x: width / 2 + reach * spread * Math.cos(angle), y, scale: 0.55 + 0.6 * (y / height) }
}

function flameOf(id: string): string {
  let sum = 0
  for (const char of id) sum = (sum * 31 + char.charCodeAt(0)) >>> 0
  return FLAMES[sum % FLAMES.length] ?? '255, 184, 108'
}

export function Field({ people, meId, breathingFrom, now, speakerId, hidden, flare, onPerson }: Props) {
  const box = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })

  useEffect(() => {
    const element = box.current
    if (!element) return
    const observer = new ResizeObserver(() => setSize({ width: element.clientWidth, height: element.clientHeight }))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const lamps = useMemo(() => {
    const visible = people.filter((p) => !hidden.has(p.id))
    const ordered = meId ? visible.toSorted((a, b) => Number(b.id === meId) - Number(a.id === meId)) : visible
    const first = meId ? 0 : 1
    return ordered.map((person, i) => ({
      person,
      flame: flameOf(person.id),
      ...place(i + first, ordered.length + first, size.width, size.height),
    }))
  }, [people, hidden, meId, size])

  // The drawing loop reads the latest values from here instead of restarting on every change.
  const scene = useRef({ lamps, breathingFrom, now, speakerId, meId })
  scene.current = { lamps, breathingFrom, now, speakerId, meId }
  const flaredAt = useRef(Number.NEGATIVE_INFINITY)
  useEffect(() => {
    if (flare > 0) flaredAt.current = performance.now()
  }, [flare])

  useEffect(() => {
    const element = canvas.current
    const pen = element?.getContext('2d')
    if (!element || !pen || !size.width) return
    const ratio = Math.min(devicePixelRatio, 2)
    element.width = size.width * ratio
    element.height = (size.height + SPILL) * ratio
    pen.scale(ratio, ratio)
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches
    const glow = new Map<string, number>()
    let frame = 0
    let last = 0
    let calm = 0
    let fullness = 0

    const draw = (time: number) => {
      frame = requestAnimationFrame(draw)
      // Thirty frames are plenty for candlelight and kinder to a phone battery at night.
      if (time - last < 32) return
      const ease = Math.min((time - last) / 700, 1)
      last = time
      const { lamps, breathingFrom, now, speakerId, meId } = scene.current
      pen.clearRect(0, 0, size.width, size.height + SPILL)
      pen.globalCompositeOperation = 'lighter'
      // Eases in and out, so the lamps never jump when the breathing starts or ends.
      calm += ((breathingFrom === null ? 0 : 1) - calm) * ease
      if (breathingFrom !== null) fullness = breathAt(breathingFrom, now()).fullness
      const breath = 1 + calm * (0.5 + 0.6 * fullness - 1)

      for (const { person, x, y: restY, scale, flame } of lamps) {
        const phase = person.id.charCodeAt(0) + person.id.charCodeAt(1) * 1.7
        const steppedBack = speakerId !== null && speakerId !== person.id
        const target = person.out || !person.lit ? 0 : steppedBack ? 0.45 : speakerId === person.id ? 1.35 : 1
        const before = glow.get(person.id) ?? 0
        const level = before + (target - before) * ease
        glow.set(person.id, level)

        const y = restY + (still ? 0 : Math.sin(time / 1900 + phase) * 2.2 * scale)
        if (!person.lit) ember(pen, x, y, scale, person.online ? 0.42 : 0.2)
        if (level < 0.01) continue
        const flicker = still ? 1 : 1 + 0.05 * Math.sin(time / 130 + phase) + 0.04 * Math.sin(time / 71 + phase * 3)
        const sinceFlare = time - flaredAt.current
        const warmth = person.id === meId && sinceFlare < 2600 ? 0.9 * Math.sin((sinceFlare / 2600) * Math.PI) : 0
        // My own flame leads: it is the one I watch. For reduced motion only the brightness changes.
        const fullest = person.id === meId ? 2.6 : 1.5
        const swell = still ? 1 : 1 + calm * (0.8 + (fullest - 0.8) * fullness - 1)
        lamp(pen, x, y, scale * swell * (1 + warmth * 0.35), level * breath * flicker * (1 + warmth), flame, time, phase, still)
      }
      pen.globalCompositeOperation = 'source-over'
    }
    frame = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(frame)
  }, [size])

  return (
    <div className="field" ref={box}>
      <canvas ref={canvas} aria-hidden="true" style={{ height: size.height + SPILL }} />
      {onPerson &&
        lamps.map(({ person, x, y, scale }) => {
          const mine = person.id === meId
          const name = mine ? words.person.you : person.name
          return (
            <button
              key={person.id}
              type="button"
              className="lamp"
              style={{ left: x, top: y }}
              data-lit={person.lit && !person.out}
              aria-label={name}
              onClick={() => onPerson(person.id)}
            >
              {(lamps.length <= NAMES_FIT || mine) && !person.out && (
                <span style={{ top: 22 + (person.lit ? 31 : 12) * scale }}>{name}</span>
              )}
            </button>
          )
        })}
    </div>
  )
}

function ember(pen: CanvasRenderingContext2D, x: number, y: number, scale: number, strength: number) {
  pen.strokeStyle = `rgba(178, 196, 190, ${strength})`
  pen.lineWidth = 1.2
  pen.beginPath()
  pen.ellipse(x, y, 7 * scale, 3.2 * scale, 0, 0, Math.PI * 2)
  pen.stroke()
}

function lamp(
  pen: CanvasRenderingContext2D,
  x: number,
  y: number,
  scale: number,
  level: number,
  flame: string,
  time: number,
  phase: number,
  still: boolean,
) {
  const reach = 62 * scale
  const halo = pen.createRadialGradient(x, y - 6 * scale, 0, x, y - 6 * scale, reach)
  halo.addColorStop(0, `rgba(${flame}, ${0.5 * level})`)
  halo.addColorStop(0.3, `rgba(${flame}, ${0.16 * level})`)
  halo.addColorStop(1, `rgba(${flame}, 0)`)
  pen.fillStyle = halo
  pen.fillRect(x - reach, y - reach - 6 * scale, reach * 2, reach * 2)

  // The reflection: short strokes on the water that widen, fade and never sit still.
  for (let i = 0; i < 4; i++) {
    const drift = still ? 0 : Math.sin(time / 800 + phase + i * 1.3)
    const half = (3 + i * 1.5 + drift * 1.6) * scale
    pen.strokeStyle = `rgba(${flame}, ${(0.42 - i * 0.09) * level})`
    pen.lineWidth = 1.5 * scale
    pen.beginPath()
    pen.moveTo(x - half + drift * 2, y + (9 + i * 6) * scale)
    pen.lineTo(x + half + drift * 2, y + (9 + i * 6) * scale)
    pen.stroke()
  }

  const height = 15 * scale * (0.85 + 0.15 * level)
  const width = 4.6 * scale
  const bright = Math.min(0.95 * level, 1)
  const fire = pen.createLinearGradient(x, y - height, x, y + 2 * scale)
  fire.addColorStop(0, `rgba(${flame}, ${0.7 * bright})`)
  fire.addColorStop(0.55, `rgba(255, 226, 176, ${bright})`)
  fire.addColorStop(1, `rgba(${flame}, ${bright})`)
  pen.fillStyle = fire
  pen.beginPath()
  pen.moveTo(x, y - height)
  pen.bezierCurveTo(x + width * 1.1, y - height * 0.45, x + width, y + 1, x, y + 2 * scale)
  pen.bezierCurveTo(x - width, y + 1, x - width * 1.1, y - height * 0.45, x, y - height)
  pen.fill()
}
