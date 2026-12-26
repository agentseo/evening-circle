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

/** Places live in the browser's history, so the phone's own "back" works as it does in any app. */
export function useNav() {
  const [place, setPlace] = useState(HOME)
  const step = useRef<Step>(ROOT)
  const held = useRef(false)
  /** Where to go once the browser has stepped back. */
  const next = useRef<Place | null>(null)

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

  useEffect(() => {
    /** The first screen goes under the invitation, for "back". */
    const invited = (circle: string) => {
      keep(ROOT, 'replace')
      push({ tab: 'circle', circle })
    }
    const first = invitation()
    if (first) invited(first)
    else keep(ROOT, 'replace')

    const moved = (event: PopStateEvent) => {
      // A link opened in this very tab comes here too. While the lamp is lit it has to wait.
      const circle = invitation()
      if (circle && !held.current) return invited(circle)
      const to = (event.state as Step | null) ?? ROOT
      const after = next.current
      next.current = null
      if (held.current && !to.held) return keep({ place: HOME, depth: to.depth + 1, held: true }, 'push')
      step.current = to
      if (after) keep({ ...to, place: after }, 'replace')
      else setPlace(to.place)
    }
    window.addEventListener('popstate', moved)
    return () => window.removeEventListener('popstate', moved)
  }, [keep, push])

  /** Steps back to this depth, so that no used-up screens are left for "back" to walk through. */
  const unwind = useCallback(
    (depth: number, to: Place) => {
      setPlace(to)
      scrollTo(0, 0)
      if (step.current.depth > depth) {
        next.current = to
        history.go(depth - step.current.depth)
      } else keep({ ...step.current, place: to }, 'replace')
    },
    [keep],
  )

  return {
    place,
    /** Opens a screen above this one. */
    open: push,
    /** From any other tab, "back" leads to the circle. */
    toTab: useCallback(
      (tab: Tab) => {
        if (isTab(step.current.place, tab)) return
        if (tab === 'circle') unwind(0, HOME)
        else if (step.current.depth === 0) push({ tab })
        else unwind(1, { tab })
      },
      [push, unwind],
    ),
    home: useCallback(() => unwind(0, HOME), [unwind]),
    back: useCallback(() => history.back(), []),
    /** While the lamp is lit, "back" stays in the room. */
    hold: useCallback(
      (on: boolean) => {
        if (on === held.current) return
        held.current = on
        if (on) push(HOME)
      },
      [push],
    ),
  }
}
