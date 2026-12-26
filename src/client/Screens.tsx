import { type ReactNode, useEffect, useState } from 'react'
import { phaseAt } from '../shared/phase.ts'
import type { CircleInfo } from '../shared/protocol.ts'
import type { Tab } from './nav.ts'
import { words } from './words.ts'
import './screens.css'

const ICONS: Record<Tab, ReactNode> = {
  circle: <path d="M12 3c3 3.6 4.6 6 4.6 8.6a4.6 4.6 0 0 1-9.2 0C7.4 9 9 6.6 12 3ZM5 19.500h14M8.5 22h7" />,
  diary: <path d="M6 3.500h11a1.5 1.5 0 0 1 1.5 1.500v15.500H7A2.5 2.5 0 0 1 4.5 18V5A1.5 1.5 0 0 1 6 3.500ZM4.5 18A2.5 2.5 0 0 1 7 15.500h11.500M8.5 7.500h6" />,
  you: <path d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM4.5 20.500c.8-3.6 3.8-5.5 7.5-5.500s6.7 1.9 7.5 5.5" />,
}

interface TabsProps {
  current: Tab
  onOpen: (tab: Tab) => void
  /** The circle this person has a place in. */
  waiting: { circle: CircleInfo; now: () => number } | null
}

/** The three places of the app. Out of sight while a lamp is lit: the evening needs no menu. */
export function Tabs({ current, onOpen, waiting }: TabsProps) {
  return (
    <nav className="tabs" aria-label={words.tabs.label}>
      {waiting && current !== 'circle' && <DoorsOpen {...waiting} onOpen={() => onOpen('circle')} />}
      <div>
        {(['circle', 'diary', 'you'] as const).map((tab) => (
          <button key={tab} type="button" aria-current={tab === current ? 'page' : undefined} onClick={() => onOpen(tab)}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              {ICONS[tab]}
            </svg>
            {words.tabs[tab]}
          </button>
        ))}
      </div>
    </nav>
  )
}

/** Whoever is reading their diary must not miss the beginning. */
function DoorsOpen({ circle, now, onOpen }: { circle: CircleInfo; now: () => number; onOpen: () => void }) {
  const [phase, setPhase] = useState(() => phaseAt(circle, now()))
  useEffect(() => {
    const look = () => setPhase(phaseAt(circle, now()))
    look()
    const timer = setInterval(look, 1_000)
    return () => clearInterval(timer)
  }, [circle, now])
  if (phase === 'booking' || phase === 'closed') return null
  return (
    <button type="button" className="doors" role="status" onClick={onOpen}>
      {words.tabs.open}
    </button>
  )
}

/** The head of a screen that was opened from another one. */
export function Top({ title, onBack }: { title: string; onBack: () => void }) {
  return (
    <header className="top">
      <button type="button" aria-label={words.tabs.back} onClick={onBack}>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M14.5 5 7.5 12l7 7" />
        </svg>
      </button>
      <h1>{title}</h1>
    </header>
  )
}
