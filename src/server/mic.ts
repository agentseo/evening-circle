import type { MicState } from '../shared/protocol.ts'
import type { Voice } from './voice.ts'

const OPEN_WITHIN_MS = 15_000
const SILENT_CONNECTION_MS = 10_000
const RECONCILE_MS = 5_000
const RETRY_MS = 2_000

interface Options {
  room: string
  voice: Voice
  now: () => number
  /** The voice ids of everyone in the circle right now. */
  present: () => ReadonlyMap<string, string>
  lastSeen: (personId: string) => number
  onChange: (change: 'taken' | 'released' | 'status') => void
}

/**
 * The one microphone in the middle of the circle. It is shown as free only after the voice service
 * has confirmed that nobody can speak, so two people are never heard at once.
 */
export class Mic {
  #o: Options
  #status: MicState['status'] = 'settling'
  #holderId: string | null = null
  #takenAt = 0
  #open = false
  /** Requests to the voice service go strictly one after another. */
  #queue: Promise<void> = Promise.resolve()
  #checkedAt = Number.NEGATIVE_INFINITY
  /** Grows with every take and release, so that an answer about the past changes nothing. */
  #turn = 0
  #disposed = false

  constructor(options: Options) {
    this.#o = options
    // After a restart someone may still be speaking with a right we no longer remember giving.
    this.#settle()
  }

  get state(): MicState {
    return { status: this.#status, holderId: this.#holderId }
  }

  /** The first request to arrive wins. */
  take(personId: string): boolean {
    const voiceId = this.#o.present().get(personId)
    if (this.#status !== 'free' || !voiceId) return false
    this.#status = 'held'
    this.#holderId = personId
    this.#open = false
    this.#takenAt = this.#o.now()
    const turn = ++this.#turn
    this.#enqueue(async () => {
      if (this.#turn !== turn) return
      try {
        await this.#o.voice.allow(this.#o.room, voiceId)
      } catch {
        if (this.#turn === turn) this.release(personId)
      }
    })
    this.#o.onChange('taken')
    return true
  }

  /** The holder's browser is sending sound. */
  opened(personId: string): void {
    if (this.#holderId === personId) this.#open = true
  }

  release(personId: string): void {
    if (this.#status !== 'held' || this.#holderId !== personId) return
    this.#holderId = null
    this.#turn++
    this.#settle()
    this.#o.onChange('released')
  }

  /** Called every second while the circle is on. */
  tick(): void {
    const now = this.#o.now()
    const holder = this.#holderId
    if (holder !== null) {
      const neverOpened = !this.#open && now - this.#takenAt > OPEN_WITHIN_MS
      const vanished = now - this.#o.lastSeen(holder) > SILENT_CONNECTION_MS || !this.#o.present().has(holder)
      if (neverOpened || vanished) return this.release(holder)
    }
    if (now - this.#checkedAt < (this.#status === 'off' ? RETRY_MS : RECONCILE_MS)) return
    this.#checkedAt = now
    if (this.#status === 'off') this.#settle()
    else if (this.#status !== 'settling') this.#enqueue(() => this.#reconcile())
  }

  /** Someone has just left the circle: the voice service must hear about it now, not at the next tick. */
  expel(voiceId: string): void {
    this.#enqueue(async () => {
      try {
        await this.#o.voice.expel(this.#o.room, voiceId)
      } catch (error) {
        // Whoever is still connected is found and put out by the checks that follow.
        console.error('The voice service failed:', error)
      }
      await this.#reconcile()
    })
  }

  /** Resolves when every request made so far has finished. */
  idle(): Promise<void> {
    return this.#queue
  }

  dispose(): void {
    this.#disposed = true
  }

  #settle(): void {
    this.#status = 'settling'
    this.#checkedAt = this.#o.now()
    this.#enqueue(() => this.#reconcile())
  }

  async #reconcile(): Promise<void> {
    const turn = this.#turn
    const voiceIds = this.#o.present()
    const holder = this.#holderId === null ? null : (voiceIds.get(this.#holderId) ?? null)
    const here = new Set(voiceIds.values())
    const wasOpen = this.#open
    let confirmed = true
    let audible = true
    try {
      audible = await this.#o.voice.reconcile(this.#o.room, holder, (id) => here.has(id))
    } catch (error) {
      confirmed = false
      if (this.#status !== 'off') console.error('The voice service failed:', error)
    }
    if (this.#turn !== turn) return
    if (this.#holderId !== null) {
      // Their browser still answers us, but their voice is gone from the room.
      if (wasOpen && !audible) this.release(this.#holderId)
      return
    }
    const status = confirmed ? 'free' : 'off'
    if (status === this.#status) return
    this.#status = status
    this.#o.onChange('status')
  }

  #enqueue(work: () => Promise<void>): void {
    this.#queue = this.#queue.then(async () => {
      if (this.#disposed) return
      try {
        await work()
      } catch (error) {
        // One failure must not stop everything that waits behind it.
        console.error('The microphone failed:', error)
      }
    })
  }
}
