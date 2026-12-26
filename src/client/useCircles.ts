import { useCallback, useEffect, useRef, useState } from 'react'
import type { Listed } from '../shared/protocol.ts'
import { listCircles } from './api.ts'

const LOOK_AGAIN_MS = 10_000

export interface Circles {
  /** Null until the first answer. */
  circles: Listed[] | null
  /** The last question got no answer. */
  offline: boolean
  now: () => number
  reload: () => Promise<void>
}

/** The circles this person can see, asked anew while the page is open. Not asked while `paused`. */
export function useCircles(accountId: string | null | undefined, paused: boolean): Circles {
  const [seen, setSeen] = useState<{ of: string | null; circles: Listed[] } | null>(null)
  const [offline, setOffline] = useState(false)
  const skew = useRef(0)
  const asked = useRef(0)

  const reload = useCallback(async () => {
    if (accountId === undefined) return
    const mine = ++asked.current
    try {
      const { now, circles } = await listCircles()
      if (mine !== asked.current) return
      skew.current = now - Date.now()
      setSeen({ of: accountId, circles })
      setOffline(false)
    } catch {
      if (mine === asked.current) setOffline(true)
    }
  }, [accountId])

  useEffect(() => {
    if (paused) return
    void reload()
    const timer = setInterval(reload, LOOK_AGAIN_MS)
    return () => clearInterval(timer)
  }, [reload, paused])

  return {
    // Another person's private circles are not shown even for a moment.
    circles: seen && seen.of === accountId ? seen.circles : null,
    offline,
    now: useCallback(() => Date.now() + skew.current, []),
    reload,
  }
}
