import { useState } from 'react'
import { Code } from './Circles.tsx'
import { appOffer } from './native.ts'
import { words } from './words.ts'

const FILE = '/evening-circle.apk'
const show = (hint: HTMLElement | null) => hint?.scrollIntoView({ block: 'end' })

/** The way to the Android app: a download on an Android phone, a code to scan on a computer, nothing elsewhere. */
export function GetApp() {
  const [offer] = useState(appOffer)
  const [open, setOpen] = useState(false)
  if (offer === null) return null
  if (offer === 'phone') {
    return (
      <>
        <a className="quiet" href={FILE} download onClick={() => setOpen(true)}>
          {words.app.get}
        </a>
        {open && (
          <p ref={show} className="aside" role="status">
            {words.app.install}
          </p>
        )}
      </>
    )
  }
  return (
    <>
      <button type="button" className="quiet" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? words.app.hide : words.app.get}
      </button>
      {open && (
        <>
          <p className="aside">{words.app.scan}</p>
          <Code url={new URL(FILE, location.href).href} alt={words.app.codeAlt} />
          <p className="aside">{words.app.install}</p>
          <a className="quiet" href={FILE} download>
            {words.app.download}
          </a>
        </>
      )}
    </>
  )
}
