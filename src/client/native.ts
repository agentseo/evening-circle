// The Android app (mobile/) puts its plugins on `window.Capacitor`. Nothing here imports Capacitor,
// so the web build stays as it is.
import { REMINDERS } from '../shared/phase.ts'
import { words } from './words.ts'

interface Plugins {
  LocalNotifications?: {
    requestPermissions(): Promise<{ display: string }>
    checkExactNotificationSetting(): Promise<{ exact_alarm: string }>
    getPending(): Promise<{ notifications: { id: number }[] }>
    cancel(options: { notifications: { id: number }[] }): Promise<void>
    schedule(options: { notifications: Notice[] }): Promise<unknown>
  }
  Filesystem?: {
    writeFile(options: { path: string; data: string; directory: 'CACHE'; encoding: 'utf8' }): Promise<{ uri: string }>
  }
  Share?: { share(options: { files: string[] } | { text: string; url: string }): Promise<unknown> }
  Browser?: { open(options: { url: string }): Promise<void> }
  App?: {
    addListener(event: 'appUrlOpen', heard: (opened: { url: string }) => void): unknown
    getLaunchUrl(): Promise<{ url: string } | undefined>
  }
  KeepAwake?: { keepAwake(): Promise<void>; allowSleep(): Promise<void> }
}

interface Notice {
  id: number
  title: string
  body: string
  schedule: { at: Date; allowWhileIdle: boolean }
  isExactNotification: boolean
}

interface Capacitor {
  isNativePlatform?: () => boolean
  Plugins?: Plugins
}

const capacitor = () => (globalThis as { Capacitor?: Capacitor }).Capacitor
const plugins = () => (isApp() ? capacitor()?.Plugins : undefined)

/** Always the same number for the same reminder: asking twice doesn't ring twice. Android takes 31 bits. */
function reminderId(circleId: string, before: number): number {
  let hash = 0
  for (const letter of `${circleId}:${before}`) hash = (Math.imul(hash, 31) + letter.charCodeAt(0)) | 0
  return (hash & 0x7fffffff) || 1
}

/** True inside the Android app. Everything below does nothing and answers false in a browser. */
export function isApp(): boolean {
  return capacitor()?.isNativePlatform?.() === true
}

/** The first builds of the app could not leave for the browser and come back. */
export const canLeaveForBrowser = (): boolean => !!(plugins()?.Browser && plugins()?.App)

/** Opens the page over the app, in the phone's own browser. */
export async function openInBrowser(url: string): Promise<boolean> {
  try {
    await plugins()?.Browser?.open({ url })
    return true
  } catch {
    return false
  }
}

/** Hears the links that lead back into the app, also the one that has just started it. */
export function onLinkBack(heard: (url: URL) => void): void {
  const app = plugins()?.App
  if (!app) return
  const pass = (opened: { url: string } | undefined) => opened && URL.canParse(opened.url) && heard(new URL(opened.url))
  app.addListener('appUrlOpen', pass)
  void app.getLaunchUrl().then(pass, () => undefined)
}

/** Where the Android app could be offered: an Android phone, a computer, or nowhere (an iPhone, or the app itself). */
export function appOffer(): 'phone' | 'computer' | null {
  if (isApp()) return null
  if (/Android/i.test(navigator.userAgent)) return 'phone'
  // An iPad calls itself a Mac, but a Mac has no touch screen.
  const apple = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
  return apple ? null : 'computer'
}

/** Asks the phone for the right to ring. False if it was refused. */
export async function allowReminders(): Promise<boolean> {
  try {
    return (await plugins()?.LocalNotifications?.requestPermissions())?.display === 'granted'
  } catch {
    return false
  }
}

/** One change at a time: two at once would undo each other. */
let changing: Promise<void> = Promise.resolve()

function change(work: (reminders: NonNullable<Plugins['LocalNotifications']>) => Promise<void>): Promise<void> {
  changing = changing.then(async () => {
    const reminders = plugins()?.LocalNotifications
    // At worst it doesn't ring, or rings once too often.
    if (reminders) await work(reminders).catch(() => undefined)
  })
  return changing
}

/** Exactly these circles will ring, this many minutes before. Whatever was planned earlier is dropped. */
export const planReminders = (circles: { id: string; startsAt: number }[], minutes: number[]): Promise<void> =>
  change(async (reminders) => {
    const { notifications: old } = await reminders.getPending()
    if (old.length > 0) await reminders.cancel({ notifications: old.map(({ id }) => ({ id })) })
    const ahead = circles
      .flatMap(({ id, startsAt }) => minutes.map((before) => ({ id, before, at: startsAt - before * 60_000 })))
      .filter(({ at }) => at > Date.now())
    if (ahead.length === 0) return
    // Asking for an exact alarm without the right to one would throw the person into system settings.
    const exact = (await reminders.checkExactNotificationSetting()).exact_alarm === 'granted'
    await reminders.schedule({
      notifications: ahead.map(({ id, before, at }) => ({
        id: reminderId(id, before),
        title: 'Evening Circle',
        body: words.booked.reminder(before),
        schedule: { at: new Date(at), allowWhileIdle: true },
        isExactNotification: exact,
      })),
    })
  })

/** The place was given up, so nothing should ring. */
export const forgetReminders = (circleId: string): Promise<void> =>
  change((reminders) => reminders.cancel({ notifications: REMINDERS.map((before) => ({ id: reminderId(circleId, before / 60_000) })) }))

/** Whoever left this phone has no circles on it. */
export const forgetAllReminders = (): Promise<void> => planReminders([], [])

/** Offers the text to other apps as a file: a WebView cannot download one. */
export async function shareText(name: string, text: string): Promise<boolean> {
  const { Filesystem, Share } = plugins() ?? {}
  if (!Filesystem || !Share) return false
  try {
    const { uri } = await Filesystem.writeFile({ path: name, data: text, directory: 'CACHE', encoding: 'utf8' })
    await Share.share({ files: [uri] })
    return true
  } catch {
    return false
  }
}

/** Offers a link to other apps, or copies it where there is no such menu. */
export async function shareLink(text: string, url: string): Promise<'shared' | 'copied' | 'failed'> {
  const native = plugins()?.Share
  try {
    if (native) await native.share({ text, url })
    else if (navigator.share) await navigator.share({ text, url })
    else {
      await navigator.clipboard.writeText(url)
      return 'copied'
    }
    return 'shared'
  } catch (error) {
    // The person closed the menu: they have seen it, and need nothing else.
    return native || (error instanceof DOMException && error.name === 'AbortError') ? 'shared' : 'failed'
  }
}

export async function keepAwake(on: boolean): Promise<void> {
  const screen = plugins()?.KeepAwake
  try {
    await (on ? screen?.keepAwake() : screen?.allowSleep())
  } catch {
    // The screen may then sleep. The circle goes on.
  }
}
