export interface Session {
  circleId: string
  key: string
  /** Whose place this is. Null for a practice for one, which anyone may continue. */
  accountId: string | null
}
/** Private windows can refuse storage. The circle still works, it just can't survive a reload. */
export function slot<T>(name: string) {
  return {
    /** Undefined when the browser refuses, null when nothing is there. */
    load(): T | null | undefined {
      try {
        const raw = localStorage.getItem(name)
        return raw ? (JSON.parse(raw) as T) : null
      } catch {
        return undefined
      }
    },
    read(): T | null {
      return this.load() ?? null
    },
    /** False when the browser refuses to keep it. */
    write(value: T | null): boolean {
      try {
        if (value === null) localStorage.removeItem(name)
        else localStorage.setItem(name, JSON.stringify(value))
        return true
      } catch {
        return false
      }
    },
  }
}

export const sessionSlot = slot<Session>('circle.session')
