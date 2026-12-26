import { useEffect, useState } from 'react'

let context: AudioContext | null = null
const listeners = new Set<() => void>()
const announce = () => {
  for (const listener of listeners) listener()
}

/** Must be called directly from a tap: browsers keep sound off until then. */
export function unlockSound(): void {
  try {
    if (!context) {
      context = new AudioContext()
      context.onstatechange = announce
    }
    void context.resume().then(announce, announce)
  } catch {
    // A circle without bells is still a circle.
  }
}

export function useSoundOn(): boolean {
  const [on, setOn] = useState(context?.state === 'running')
  useEffect(() => {
    const update = () => setOn(context?.state === 'running')
    listeners.add(update)
    update()
    return () => void listeners.delete(update)
  }, [])
  return on
}

/** A bronze bowl: a few slightly detuned partials, the high ones fading first. */
export function ring(pitch = 196, volume = 0.22): void {
  if (context?.state !== 'running') return
  const at = context.currentTime
  const out = context.createGain()
  out.gain.value = volume
  out.connect(context.destination)
  const partials = [
    [1, 1, 7],
    [1.004, 0.6, 7],
    [2.71, 0.35, 4],
    [5.15, 0.14, 2],
  ] as const
  for (const [ratio, level, seconds] of partials) {
    const tone = context.createOscillator()
    const fade = context.createGain()
    tone.frequency.value = pitch * ratio
    fade.gain.setValueAtTime(0, at)
    fade.gain.linearRampToValueAtTime(level, at + 0.02)
    fade.gain.exponentialRampToValueAtTime(0.0001, at + seconds)
    tone.connect(fade).connect(out)
    tone.start(at)
    tone.stop(at + seconds)
  }
}

type AskMotion = { requestPermission?: () => Promise<PermissionState> }

/** iPhones ask before sharing how the phone lies, and only in answer to a tap. */
export function askForMotion(): void {
  if (typeof DeviceOrientationEvent === 'undefined') return
  try {
    void (DeviceOrientationEvent as unknown as AskMotion).requestPermission?.().catch(() => undefined)
  } catch {
    // A refusal is fine: the "Good night" button does the same thing.
  }
}

const FACE_DOWN_MS = 1_200

export function useFaceDown(active: boolean, onFaceDown: () => void): void {
  useEffect(() => {
    if (!active) return
    let since: number | null = null
    const onOrientation = ({ beta, gamma }: DeviceOrientationEvent) => {
      if (beta === null || gamma === null) return
      // Lying on its face, a phone reports a front-to-back tilt close to a half turn.
      const faceDown = Math.abs(beta) > 155 && Math.abs(gamma) < 25
      if (!faceDown) since = null
      else if (since === null) since = Date.now()
      else if (Date.now() - since > FACE_DOWN_MS) {
        since = Number.POSITIVE_INFINITY // Once is enough until the phone is picked up again.
        onFaceDown()
      }
    }
    window.addEventListener('deviceorientation', onOrientation)
    return () => window.removeEventListener('deviceorientation', onOrientation)
  }, [active, onFaceDown])
}

/** Keeps the screen on during the circle. The lock is lost whenever the page is hidden. */
export function useWakeLock(active: boolean): void {
  useEffect(() => {
    if (!active || !('wakeLock' in navigator)) return
    let lock: WakeLockSentinel | null = null
    let stopped = false
    const acquire = async () => {
      if (document.visibilityState !== 'visible') return
      try {
        lock = await navigator.wakeLock.request('screen')
        if (stopped) void lock.release()
      } catch {
        // Low battery mode can refuse. The circle goes on.
      }
    }
    void acquire()
    document.addEventListener('visibilitychange', acquire)
    return () => {
      stopped = true
      document.removeEventListener('visibilitychange', acquire)
      void lock?.release()
    }
  }, [active])
}

const KEYBOARD_LEAVES = 460

/** On-screen keyboards cover the page without resizing it. Fit the room into what is left. */
export function useVisibleArea(): void {
  useEffect(() => {
    const view = window.visualViewport
    if (!view) return
    const root = document.documentElement
    const fit = () => {
      root.style.setProperty('--view-height', `${view.height}px`)
      root.style.setProperty('--view-top', `${view.offsetTop}px`)
      root.toggleAttribute('data-tight', view.height < KEYBOARD_LEAVES)
    }
    fit()
    view.addEventListener('resize', fit)
    view.addEventListener('scroll', fit)
    return () => {
      view.removeEventListener('resize', fit)
      view.removeEventListener('scroll', fit)
      root.removeAttribute('data-tight')
      root.style.removeProperty('--view-height')
      root.style.removeProperty('--view-top')
    }
  }, [])
}

export const isTouch = () => matchMedia('(pointer: coarse)').matches

export function newId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) => byte.toString(16).padStart(2, '0')).join('')
}
