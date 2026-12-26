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
/** How much wider the halo grows with each level. */
const HALO = [1, 1.04, 1.08, 1.12, 1.18, 1.25]
/** A tower at full size would crowd its neighbours when it swells with the breath. */
const TOWER = 0.88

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
        const light = before + (target - before) * ease
        glow.set(person.id, light)

        const y = restY + (still ? 0 : Math.sin(time / 1900 + phase) * 2.2 * scale)
        // After the good night a faint trace stays: the person can still be reported.
        if (!person.lit || person.out) ember(pen, x, y, scale, person.out ? 0.16 : person.online ? 0.42 : 0.2)
        if (light < 0.01) continue
        const flicker = still ? 1 : 1 + 0.05 * Math.sin(time / 130 + phase) + 0.04 * Math.sin(time / 71 + phase * 3)
        const sinceFlare = time - flaredAt.current
        const warmth = person.id === meId && sinceFlare < 2600 ? 0.9 * Math.sin((sinceFlare / 2600) * Math.PI) : 0
        // My own flame leads: it is the one I watch. For reduced motion only the brightness changes.
        const fullest = person.id === meId ? 2.6 : 1.5
        const swell = still ? 1 : 1 + calm * (0.8 + (fullest - 0.8) * fullness - 1)
        const grown = scale * swell * (1 + warmth * 0.35)
        lamp(pen, x, y, grown, light * breath * flicker * (1 + warmth), flame, person.level, time, phase, still, size.width, size.height + SPILL)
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

/** My lamp on its own, as it floats in the room, for the page about its growth. */
export function Portrait({ rank }: { rank: number }) {
  const canvas = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const element = canvas.current
    const pen = element?.getContext('2d')
    if (!element || !pen) return
    const ratio = Math.min(devicePixelRatio, 2)
    element.width = PORTRAIT.width * ratio
    element.height = PORTRAIT.height * ratio
    pen.scale(ratio, ratio)
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches
    let frame = 0
    let last = 0
    const draw = (time: number) => {
      frame = requestAnimationFrame(draw)
      if (time - last < 32) return
      last = time
      pen.clearRect(0, 0, PORTRAIT.width, PORTRAIT.height)
      pen.globalCompositeOperation = 'lighter'
      const flicker = still ? 1 : 1 + 0.05 * Math.sin(time / 130) + 0.04 * Math.sin(time / 71)
      const y = PORTRAIT.y + (still ? 0 : Math.sin(time / 1900) * 3)
      lamp(pen, PORTRAIT.width / 2, y, 2, flicker, FLAMES[0]!, rank, time, 0, still, PORTRAIT.width, PORTRAIT.height)
    }
    frame = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(frame)
  }, [rank])

  return <canvas ref={canvas} aria-hidden="true" style={PORTRAIT_STYLE} />
}

const PORTRAIT = { width: 300, height: 280, y: 156 }
const PORTRAIT_STYLE = { width: PORTRAIT.width, height: PORTRAIT.height }

function lamp(
  pen: CanvasRenderingContext2D,
  x: number,
  y: number,
  scale: number,
  level: number,
  flame: string,
  rank: number,
  time: number,
  phase: number,
  still: boolean,
  /** The canvas in CSS pixels. */
  width: number,
  height: number,
) {
  const haloY = y - (rank === 5 ? 14 : 6) * scale
  // A wider halo never reaches further than the canvas can show.
  const plain = 62 * scale
  const room = Math.min(width / 2, haloY, height - haloY)
  const reach = Math.min(plain * (HALO[rank] ?? 1), Math.max(plain, room))
  const halo = pen.createRadialGradient(x, haloY, 0, x, haloY, reach)
  halo.addColorStop(0, `rgba(${flame}, ${0.5 * level})`)
  halo.addColorStop(0.3, `rgba(${flame}, ${(0.16 + 0.012 * rank) * level})`)
  halo.addColorStop(1, `rgba(${flame}, 0)`)
  pen.fillStyle = halo
  pen.fillRect(x - reach, haloY - reach, reach * 2, reach * 2)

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

  const bright = Math.min(level, 1)
  // In the lighthouse the flame is smaller and burns high up, in the lamp room.
  if (rank === 5) fire(pen, x, y - 15.5 * scale * TOWER, scale * 0.6, level, flame)
  else fire(pen, x, y, scale, level, flame)

  pen.lineCap = 'round'
  pen.lineJoin = 'round'
  pen.strokeStyle = `rgba(${flame}, ${0.58 * bright})`
  pen.fillStyle = `rgba(${flame}, ${0.12 * bright})`
  // Lines thicken more slowly than the lamp grows, or a swollen frame would glare.
  pen.lineWidth = 1.2 * Math.sqrt(scale)
  if (rank === 1) sparks(pen, x, y, scale, bright, time, phase, still)
  else if (rank === 2) holder(pen, x, y, scale)
  else if (rank === 3) lantern(pen, x, y, scale)
  else if (rank === 4) keeper(pen, x, y, scale, flame, bright)
  else if (rank === 5) lighthouse(pen, x, y, scale * TOWER, width, bright, time, phase, still)
  pen.lineCap = 'butt'
  pen.lineJoin = 'miter'
}

function fire(pen: CanvasRenderingContext2D, x: number, y: number, scale: number, level: number, flame: string) {
  const height = 15 * scale * (0.85 + 0.15 * level)
  const width = 4.6 * scale
  const bright = Math.min(0.95 * level, 1)
  const gradient = pen.createLinearGradient(x, y - height, x, y + 2 * scale)
  gradient.addColorStop(0, `rgba(${flame}, ${0.7 * bright})`)
  gradient.addColorStop(0.55, `rgba(255, 226, 176, ${bright})`)
  gradient.addColorStop(1, `rgba(${flame}, ${bright})`)
  pen.fillStyle = gradient
  pen.beginPath()
  pen.moveTo(x, y - height)
  pen.bezierCurveTo(x + width * 1.1, y - height * 0.45, x + width, y + 1, x, y + 2 * scale)
  pen.bezierCurveTo(x - width, y + 1, x - width * 1.1, y - height * 0.45, x, y - height)
  pen.fill()
}

/** Level 1: a few sparks drift up from the flame. */
function sparks(
  pen: CanvasRenderingContext2D,
  x: number,
  y: number,
  scale: number,
  bright: number,
  time: number,
  phase: number,
  still: boolean,
) {
  for (let i = 0; i < 3; i++) {
    const way = still ? 0.25 + i * 0.25 : (time / 4200 + phase + i / 3) % 1
    const side = (i - 1) * 5 + Math.sin(way * 5 + i * 2) * 3
    pen.fillStyle = `rgba(255, 226, 176, ${bright * Math.sin(way * Math.PI)})`
    pen.beginPath()
    pen.arc(x + side * scale, y - (13 + way * 22) * scale, Math.max(1.3 * scale, 1), 0, Math.PI * 2)
    pen.fill()
  }
}

/** Level 2: the flame floats in a small boat of its own. */
function holder(pen: CanvasRenderingContext2D, x: number, y: number, scale: number) {
  pen.beginPath()
  pen.moveTo(x - 13 * scale, y - scale)
  pen.quadraticCurveTo(x, y + 15 * scale, x + 13 * scale, y - scale)
  pen.quadraticCurveTo(x, y + 6 * scale, x - 13 * scale, y - scale)
  pen.fill()
  pen.fill()
  pen.stroke()
}

/** Level 3: a paper lantern around the flame. */
function lantern(pen: CanvasRenderingContext2D, x: number, y: number, scale: number) {
  const top = y - 21 * scale
  const bottom = y + 5 * scale
  pen.beginPath()
  pen.moveTo(x - 7 * scale, bottom)
  pen.bezierCurveTo(x - 13 * scale, y - 2 * scale, x - 12 * scale, y - 16 * scale, x - 6 * scale, top)
  pen.lineTo(x + 6 * scale, top)
  pen.bezierCurveTo(x + 12 * scale, y - 16 * scale, x + 13 * scale, y - 2 * scale, x + 7 * scale, bottom)
  pen.closePath()
  pen.fill()
  pen.stroke()
  pen.beginPath()
  pen.moveTo(x - 7 * scale, top - 2 * scale)
  pen.lineTo(x + 7 * scale, top - 2 * scale)
  pen.moveTo(x - 9 * scale, bottom + 2 * scale)
  pen.lineTo(x + 9 * scale, bottom + 2 * scale)
  pen.stroke()
}

/** Level 4: the lantern gets a handle, and a ring of light lies on the water around it. */
function keeper(pen: CanvasRenderingContext2D, x: number, y: number, scale: number, flame: string, bright: number) {
  lantern(pen, x, y, scale)
  pen.beginPath()
  pen.arc(x, y - 23 * scale, 6 * scale, Math.PI, Math.PI * 2)
  pen.stroke()
  pen.strokeStyle = `rgba(${flame}, ${0.55 * bright})`
  pen.beginPath()
  pen.ellipse(x, y + 5 * scale, 22 * scale, 7 * scale, 0, 0, Math.PI * 2)
  pen.stroke()
}

/** Level 5: a little lighthouse whose thin beam goes slowly round. */
function lighthouse(
  pen: CanvasRenderingContext2D,
  x: number,
  y: number,
  scale: number,
  width: number,
  bright: number,
  time: number,
  phase: number,
  still: boolean,
) {
  pen.beginPath()
  pen.moveTo(x - 9 * scale, y + 6 * scale)
  pen.lineTo(x - 5.5 * scale, y - 12 * scale)
  pen.lineTo(x + 5.5 * scale, y - 12 * scale)
  pen.lineTo(x + 9 * scale, y + 6 * scale)
  pen.closePath()
  pen.fill()
  pen.stroke()
  pen.beginPath()
  pen.moveTo(x - 13 * scale, y + 6 * scale)
  pen.lineTo(x + 13 * scale, y + 6 * scale)
  pen.moveTo(x - 7 * scale, y - 3 * scale)
  pen.lineTo(x + 7 * scale, y - 3 * scale)
  pen.moveTo(x - 8 * scale, y - 12 * scale)
  pen.lineTo(x + 8 * scale, y - 12 * scale)
  pen.moveTo(x - 5 * scale, y - 12 * scale)
  pen.lineTo(x - 5 * scale, y - 25 * scale)
  pen.moveTo(x + 5 * scale, y - 12 * scale)
  pen.lineTo(x + 5 * scale, y - 25 * scale)
  pen.moveTo(x - 7 * scale, y - 25 * scale)
  pen.lineTo(x, y - 32 * scale)
  pen.lineTo(x + 7 * scale, y - 25 * scale)
  pen.closePath()
  pen.stroke()

  // Turning, the beam shortens and dims towards us and grows out on the other side: nothing ever flashes.
  const turn = still ? 0.8 : Math.cos(time / 2600 + phase)
  const side = Math.sign(turn) || 1
  const length = Math.min(84 * scale * Math.abs(turn), (side > 0 ? width - x : x) - 4)
  if (length <= 0) return
  pen.save()
  pen.translate(x, y - 18 * scale)
  pen.scale(side, 1)
  pen.globalAlpha = 0.6 * bright * Math.abs(turn)
  pen.drawImage(beam(), 0, -7 * scale, length, 14 * scale)
  pen.restore()
}

let drawnBeam: HTMLCanvasElement | null = null

/** Drawn once and then only stretched, so thirty lighthouses cost no gradients of their own. */
function beam(): HTMLCanvasElement {
  if (drawnBeam) return drawnBeam
  drawnBeam = document.createElement('canvas')
  drawnBeam.width = 256
  drawnBeam.height = 48
  const pen = drawnBeam.getContext('2d')!
  const fade = pen.createLinearGradient(0, 0, 256, 0)
  fade.addColorStop(0, 'rgba(255, 226, 176, 1)')
  fade.addColorStop(1, 'rgba(255, 226, 176, 0)')
  pen.fillStyle = fade
  // Three wedges on top of each other give the beam a soft edge.
  pen.globalAlpha = 0.4
  for (const spread of [24, 15, 7]) {
    pen.beginPath()
    pen.moveTo(0, 22)
    pen.lineTo(256, 24 - spread)
    pen.lineTo(256, 24 + spread)
    pen.lineTo(0, 26)
    pen.fill()
  }
  return drawnBeam
}
