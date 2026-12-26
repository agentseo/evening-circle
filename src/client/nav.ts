import { useCallback, useEffect, useRef, useState } from 'react'

export type Tab = 'circle' | 'diary' | 'you'

/** Where in the app this is: a tab, and at most one screen opened from it. */
export interface Place {
  tab: Tab
  /** One evening in the diary. */
  entry?: string
  /** The owner's page, opened from "You" or from a person in the circle. */
  owner?: boolean
  /** One circle, opened from the list or by its link. */
  circle?: string
  /** All circles, or making one's own. */
  list?: boolean
  make?: boolean
  /** The film about the circle. */
  film?: boolean
  /** What the rules are being agreed to for. */
  agree?: { to: 'alone' } | { to: 'join'; circle: string } | { to: 'make'; startsAt: number; open: boolean }
}

const HOME: Place = { tab: 'circle' }
const isTab = (place: Place, tab: Tab) => place.tab === tab && Object.keys(place).length === 1

/** What the browser remembers with each step of its history. */
interface Step {
  place: Place
  /** Steps from the first screen. */
  depth: number
  /** Made while the lamp was lit: going back past it would lead out of the room. */
  held: boolean
}
const ROOT: Step = { place: HOME, depth: 0, held: false }

/** The invitation in the address: a circle's id after the "#", which browsers never send to the server. */
export const linkTo = (circleId: string) => `${location.origin}/#c=${circleId}`
const invitation = () => /^#c=([\w-]+)$/.exec(location.hash)?.[1]

const REMEMBERED = 'circle.going'
/** Signing in elsewhere leaves this page. On the way back the same circle opens again. */
export function rememberCircle(circleId: string): void {
  try {
    sessionStorage.setItem(REMEMBERED, circleId)
  } catch {
    // They will find it in the list or by the link.
  }
}
/** Whoever comes next on this device was not going there. */
export function forgetCircle(): void {
  remembered()
}
function remembered(): string | undefined {
  try {
    const circleId = sessionStorage.getItem(REMEMBERED) ?? undefined
    sessionStorage.removeItem(REMEMBERED)
    return circleId
  } catch {
    return undefined
  }
}

/** Places live in the browser's history, so the phone's own "back" works as it does in any app. */
export function useNav() {
  const [place, setPlace] = useState(HOME)
  const step = useRef<Step>(ROOT)
  const held = useRef(false)
  /** The browser steps back in its own time. Until then this is where it is going, and everything else waits. */
  const next = useRef<Place | 'back' | null>(null)
  const waiting = useRef<(() => void)[]>([])
  const backAt = useRef(0)

  const keep = useCallback((to: Step, how: 'push' | 'replace') => {
    if (how === 'push') history.pushState(to, '', location.pathname)
    else history.replaceState(to, '', location.pathname)
    step.current = to
    setPlace(to.place)
  }, [])
  const push = useCallback(
    (to: Place) => {
      keep({ place: to, depth: step.current.depth + 1, held: held.current }, 'push')
      scrollTo(0, 0)
    },
    [keep],
  )

  const arrive = useCallback(
    (to: Place | 'back') => {
      next.current = null
      if (to === 'back') setPlace(step.current.place)
      else keep({ ...step.current, place: to }, 'replace')
      while (!next.current && waiting.current.length > 0) waiting.current.shift()?.()
    },
    [keep],
  )
  /** One at a time: two steps back at once would lead out of the app. */
  const inTurn = useCallback((act: () => void) => {
    if (next.current) waiting.current.push(act)
    else act()
  }, [])

  useEffect(() => {
    /** The first screen goes under the invitation, for "back". */
    const invited = (circle: string) => {
      keep(ROOT, 'replace')
      push({ tab: 'circle', circle })
    }
    const first = invitation() ?? remembered()
    if (first) invited(first)
    else keep(ROOT, 'replace')

    const moved = (event: PopStateEvent) => {
      // A link opened in this very tab comes here too. While the lamp is lit it has to wait.
      const circle = invitation()
      if (circle && !held.current) return invited(circle)
      const to = (event.state as Step | null) ?? ROOT
      const after = next.current
      if (after) {
        step.current = to
        return arrive(after)
      }
      if (held.current && !to.held) return keep({ place: HOME, depth: to.depth + 1, held: true }, 'push')
      step.current = to
      setPlace(to.place)
    }
    window.addEventListener('popstate', moved)
    return () => window.removeEventListener('popstate', moved)
  }, [keep, push, arrive])

  /** Steps back to this depth, so that no used-up screens are left for "back" to walk through. */
  const unwind = useCallback(
    (depth: number, to: Place) => {
      setPlace(to)
      scrollTo(0, 0)
      if (step.current.depth > depth) {
        const target = { ...to }
        next.current = target
        history.go(depth - step.current.depth)
        // Should the browser never answer, the app must not stand still.
        setTimeout(() => {
          if (next.current !== target) return
          step.current = { ...step.current, depth }
          arrive(target)
        }, 1_000)
      } else keep({ ...step.current, place: to }, 'replace')
    },
    [keep, arrive],
  )

  return {
    place,
    /** Opens a screen above this one. */
    open: useCallback((to: Place) => inTurn(() => push(to)), [inTurn, push]),
    /** Another page in place of this one: "back" still leads out of both. */
    swap: useCallback(
      (to: Place) =>
        inTurn(() => {
          keep({ ...step.current, place: to }, 'replace')
          scrollTo(0, 0)
        }),
      [inTurn, keep],
    ),
    /** From any other tab, "back" leads to the circle. */
    toTab: useCallback(
      (tab: Tab) =>
        inTurn(() => {
          if (isTab(step.current.place, tab)) return
          if (tab === 'circle') unwind(0, HOME)
          else if (step.current.depth === 0) push({ tab })
          else unwind(1, { tab })
        }),
      [inTurn, push, unwind],
    ),
    home: useCallback(() => inTurn(() => unwind(0, HOME)), [inTurn, unwind]),
    back: useCallback(() => {
      // A second tap on the same arrow must not go one step further.
      if (next.current || step.current.depth === 0 || Date.now() - backAt.current < 400) return
      const at = Date.now()
      backAt.current = at
      next.current = 'back'
      history.back()
      setTimeout(() => backAt.current === at && next.current === 'back' && arrive('back'), 1_000)
    }, [arrive]),
    /** While the lamp is lit, "back" stays in the room. */
    hold: useCallback(
      (on: boolean) => {
        if (on === held.current) return
        held.current = on
        inTurn(() => {
          if (held.current !== on) return
          if (on) push(HOME)
          // The step that guarded the room has done its work.
          else if (step.current.held && isTab(step.current.place, 'circle')) unwind(0, HOME)
        })
      },
      [inTurn, push, unwind],
    ),
  }
}
