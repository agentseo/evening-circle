import { useCallback, useEffect, useState } from 'react'

export type Tab = 'circle' | 'diary' | 'you'

/** Where in the app this is: a tab, and at most one screen opened from it. */
export interface Place {
  tab: Tab
  /** One evening in the diary. */
  entry?: string
  /** The owner's page, opened from "You" or from a person in the circle. */
  owner?: boolean
}

const HOME: Place = { tab: 'circle' }
const same = (a: Place, b: Place) => a.tab === b.tab && a.entry === b.entry && !a.owner === !b.owner

/** Places live in the browser's history, so the phone's own "back" works as it does in any app. */
export function useNav() {
  const [place, setPlace] = useState(HOME)

  useEffect(() => {
    history.replaceState(HOME, '')
    const moved = (event: PopStateEvent) => setPlace((event.state as Place | null) ?? HOME)
    window.addEventListener('popstate', moved)
    return () => window.removeEventListener('popstate', moved)
  }, [])

  const show = useCallback((next: Place, how: 'push' | 'replace') => {
    if (how === 'push') history.pushState(next, '')
    else history.replaceState(next, '')
    setPlace(next)
    scrollTo(0, 0)
  }, [])

  return {
    place,
    /** Opens a screen above this one. */
    open: useCallback((next: Place) => show(next, 'push'), [show]),
    /** From any other tab, "back" leads to the circle. */
    toTab: useCallback(
      (tab: Tab) => {
        const next: Place = { tab }
        if (!same(place, next)) show(next, same(place, HOME) ? 'push' : 'replace')
      },
      [place, show],
    ),
    home: useCallback(() => show(HOME, 'replace'), [show]),
    back: useCallback(() => history.back(), []),
  }
}
