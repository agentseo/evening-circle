import { useCallback, useEffect, useRef, useState } from 'react'
import { words } from './words.ts'

const HOLD_MS = 2_000

/**
 * The lamp is lit when the finger lifts, not when the timer ends: phones allow sound and the
 * motion sensor only in direct answer to a touch, and lifting the finger counts as one.
 */
export function HoldToLight({ onLight }: { onLight: () => void }) {
  const button = useRef<HTMLButtonElement>(null)
  const pressedAt = useRef<number | null>(null)
  const [state, setState] = useState<'idle' | 'holding' | 'ready'>('idle')

  const press = useCallback(() => {
    if (pressedAt.current !== null) return
    pressedAt.current = performance.now()
    setState('holding')
  }, [])
  const release = useCallback(() => {
    const since = pressedAt.current
    pressedAt.current = null
    setState('idle')
    if (since !== null && performance.now() - since >= HOLD_MS) onLight()
  }, [onLight])
  const abandon = useCallback(() => {
    pressedAt.current = null
    setState('idle')
  }, [])

  useEffect(() => {
    if (state !== 'holding') return
    const timer = setTimeout(() => {
      setState('ready')
      navigator.vibrate?.(30)
    }, HOLD_MS)
    return () => clearTimeout(timer)
  }, [state])

  // React listens to touches passively, but a long press must not open the phone's own menu.
  useEffect(() => {
    const element = button.current
    if (!element) return
    const down = (event: TouchEvent) => {
      event.preventDefault()
      press()
    }
    const up = (event: TouchEvent) => {
      event.preventDefault()
      release()
    }
    element.addEventListener('touchstart', down, { passive: false })
    element.addEventListener('touchend', up, { passive: false })
    element.addEventListener('touchcancel', abandon)
    return () => {
      element.removeEventListener('touchstart', down)
      element.removeEventListener('touchend', up)
      element.removeEventListener('touchcancel', abandon)
    }
  }, [press, release, abandon])

  const isKey = (key: string) => key === ' ' || key === 'Enter'
  return (
    <button
      ref={button}
      type="button"
      className="hold"
      data-state={state}
      onMouseDown={press}
      onMouseUp={release}
      onMouseLeave={abandon}
      onBlur={abandon}
      onContextMenu={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if (!isKey(event.key)) return
        event.preventDefault()
        press()
      }}
      onKeyUp={(event) => {
        if (!isKey(event.key)) return
        event.preventDefault()
        release()
      }}
      onClick={(event) => {
        // Screen readers can't hold a button. They send a click with no pointer behind it.
        if (event.detail === 0) onLight()
      }}
    >
      <svg viewBox="0 0 120 120" aria-hidden="true">
        <circle cx="60" cy="60" r="56" />
        <circle cx="60" cy="60" r="56" pathLength="1" className="progress" />
      </svg>
      <span>{state === 'ready' ? words.gather.release : words.gather.hold}</span>
    </button>
  )
}
