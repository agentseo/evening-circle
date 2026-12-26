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
  /** The circles this person has a place in, except the one on the screen. */
  waiting: CircleInfo[]
  now: () => number
  onEnter: (circleId: string) => void
}

/** The three places of the app. Out of sight while a lamp is lit: the evening needs no menu. */
export function Tabs({ current, onOpen, waiting, now, onEnter }: TabsProps) {
  return (
    <nav className="tabs" aria-label={words.tabs.label}>
      {waiting.length > 0 && <DoorsOpen circles={waiting} now={now} onEnter={onEnter} />}
      <div className="menu">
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
function DoorsOpen({ circles, now, onEnter }: { circles: CircleInfo[]; now: () => number; onEnter: (id: string) => void }) {
  const [, tick] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 1_000)
    return () => clearInterval(timer)
  }, [])
  const open = circles.find((circle) => ['gather', 'silence', 'circle'].includes(phaseAt(circle, now())))
  if (!open) return null
  return (
    <div role="status">
      <button type="button" className="doors" onClick={() => onEnter(open.id)}>
        {words.tabs.open}
      </button>
    </div>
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
