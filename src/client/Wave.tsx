import { useEffect, useRef } from 'react'

const BARS = 27
const STEP_MS = 55
/** For those who asked for less movement the line still answers the voice, only calmly. */
const CALM_STEP_MS = 400
/** An ordinary voice measures about 0.1 to 0.4. */
const heightOf = (level: number) => Math.min(1, Math.sqrt(level * 2.2))

/** My own voice as the microphone hears it: it rises in the middle and runs out to the sides. */
export function Wave({ level }: { level: () => number }) {
  const row = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const bars = [...(row.current?.children ?? [])] as HTMLElement[]
    const middle = (BARS - 1) / 2
    const heard: number[] = Array(middle + 1).fill(0)
    const step = matchMedia('(prefers-reduced-motion: reduce)').matches ? CALM_STEP_MS : STEP_MS
    let frame = 0
    let last = 0
    const draw = (at: number) => {
      frame = requestAnimationFrame(draw)
      if (at - last < step) return
      last = at
      heard.pop()
      heard.unshift(heightOf(level()))
      bars.forEach((bar, i) => {
        const away = Math.abs(i - middle)
        bar.style.transform = `scaleY(${Math.max(0.08, (heard[away] ?? 0) * (1 - away / (BARS * 0.8)))})`
      })
    }
    frame = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(frame)
  }, [level])
  return (
    <div className="wave" ref={row} aria-hidden="true">
      {Array.from({ length: BARS }, (_, i) => (
        <i key={i} />
      ))}
    </div>
  )
}
