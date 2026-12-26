import type { ReactNode } from 'react'
import { Top } from './Screens.tsx'
import { words } from './words.ts'

/** What an evening looks like, for someone who has never been to one. */
export function Film({ src, onBack, tabs }: { src: string; onBack: () => void; tabs: ReactNode }) {
  return (
    <main className="page">
      <Top title={words.home.filmTitle} onBack={onBack} />
      {/* The words are written in the picture, so it can be watched without sound. */}
      <video className="film" src={src} controls autoPlay playsInline />
      <p>{words.home.invitation}</p>
      {tabs}
    </main>
  )
}
