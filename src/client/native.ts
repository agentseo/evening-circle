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

/** Where the Android app could be offered: an Android phone, a computer, or nowhere (an iPhone, or the app itself). */
export function appOffer(): 'phone' | 'computer' | null {
  if (isApp()) return null
  if (/Android/i.test(navigator.userAgent)) return 'phone'
  // An iPad calls itself a Mac, but a Mac has no touch screen.
  const apple = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
  return apple ? null : 'computer'
}

/** Plans the reminders of a circle that are still ahead. False if they were refused. */
export async function remindBefore(circleId: string, startsAt: number): Promise<boolean> {
  const notifications = plugins()?.LocalNotifications
  if (!notifications) return false
  try {
    if ((await notifications.requestPermissions()).display !== 'granted') return false
    // Asking for an exact alarm without the right to one would throw the person into system settings.
    const exact = (await notifications.checkExactNotificationSetting()).exact_alarm === 'granted'
    const ahead = REMINDERS.map((before) => ({ before, at: startsAt - before })).filter(({ at }) => at > Date.now())
    await forgetReminders(circleId)
    if (ahead.length === 0) return true
    await notifications.schedule({
      notifications: ahead.map(({ before, at }) => ({
        id: reminderId(circleId, before),
        title: 'Evening Circle',
        body: words.booked.reminder(before / 60_000),
        schedule: { at: new Date(at), allowWhileIdle: true },
        isExactNotification: exact,
      })),
    })
    return true
  } catch {
    return false
  }
}

/** The place was given up, so nothing should ring. */
export async function forgetReminders(circleId: string): Promise<void> {
  try {
    await plugins()?.LocalNotifications?.cancel({ notifications: REMINDERS.map((before) => ({ id: reminderId(circleId, before) })) })
  } catch {
    // At worst it rings once.
  }
}

/** Whoever left this phone has no circles on it. */
export async function forgetAllReminders(): Promise<void> {
  const reminders = plugins()?.LocalNotifications
  try {
    const { notifications = [] } = (await reminders?.getPending()) ?? {}
    if (notifications.length > 0) await reminders?.cancel({ notifications: notifications.map(({ id }) => ({ id })) })
  } catch {
    // At worst it rings once.
  }
}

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
