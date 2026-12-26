export interface Session {
  circleId: string
  key: string
}

export interface FirstStep {
  text: string
  savedAt: number
}

/** Private windows can refuse storage. The circle still works, it just can't survive a reload. */
function slot<T>(name: string) {
  return {
    read(): T | null {
      try {
        const raw = localStorage.getItem(name)
        return raw ? (JSON.parse(raw) as T) : null
      } catch {
        return null
      }
    },
    write(value: T | null): void {
      try {
        if (value === null) localStorage.removeItem(name)
        else localStorage.setItem(name, JSON.stringify(value))
      } catch {
        // Nothing to do: see above.
      }
    },
  }
}

export const sessionSlot = slot<Session>('circle.session')
export const firstStepSlot = slot<FirstStep>('circle.first-step')
