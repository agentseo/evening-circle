// The Android app (mobile/) puts its plugins on `window.Capacitor`. Nothing here imports Capacitor,
// so the web build stays as it is.
interface Plugins {
  LocalNotifications?: {
    requestPermissions(): Promise<{ display: string }>
    checkExactNotificationSetting(): Promise<{ exact_alarm: string }>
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

/** One reminder for each time: asking twice doesn't ring twice. */
const reminderId = (at: number) => Math.floor(at / 60_000)
const REMIND_MS = 15 * 60_000

/** True inside the Android app. Everything below does nothing and answers false in a browser. */
export function isApp(): boolean {
  return capacitor()?.isNativePlatform?.() === true
}

/** Plans a reminder 15 minutes before the circle. False if it was refused or it is too late. */
export async function remindBefore(startsAt: number): Promise<boolean> {
  const notifications = plugins()?.LocalNotifications
  const at = startsAt - REMIND_MS
  if (!notifications || !(at > Date.now())) return false
  try {
    if ((await notifications.requestPermissions()).display !== 'granted') return false
    // Asking for an exact alarm without the right to one would throw the person into system settings.
    const exact = (await notifications.checkExactNotificationSetting()).exact_alarm === 'granted'
    await notifications.cancel({ notifications: [{ id: reminderId(at) }] })
    await notifications.schedule({
      notifications: [
        {
          id: reminderId(at),
          title: 'Evening Circle',
          body: 'The circle starts in 15 minutes.',
          schedule: { at: new Date(at), allowWhileIdle: true },
          isExactNotification: exact,
        },
      ],
    })
    return true
  } catch {
    return false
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
