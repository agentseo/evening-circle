import { AccessToken, RoomServiceClient, TrackSource } from 'livekit-server-sdk'

/** What the room needs from a voice service. People are known to it only by a random voice id. */
export interface Voice {
  /** Where browsers connect. */
  readonly url: string
  /** Lets someone listen. Nobody arrives with the right to speak. */
  token(room: string, voiceId: string): Promise<string>
  allow(room: string, voiceId: string): Promise<void>
  /**
   * Makes sure that only the holder may speak and only those present may listen.
   * Resolves when the service has confirmed it, and rejects otherwise. The answer says whether the
   * holder's sound is really arriving.
   */
  reconcile(room: string, holder: string | null, isPresent: (voiceId: string) => boolean): Promise<boolean>
  /** Puts someone out, and with them every pass they were given before, used or not. */
  expel(room: string, voiceId: string): Promise<void>
  close(room: string): Promise<void>
}

/** Only for coming in, which happens at once. A pass nobody used must not lie around. */
const TOKEN_TTL = '2m'
const LISTENER = { canSubscribe: true, canPublish: false, canPublishData: false, canPublishSources: [] }
const SPEAKER = { ...LISTENER, canPublish: true, canPublishSources: [TrackSource.MICROPHONE] }

export class LiveKitVoice implements Voice {
  readonly url: string
  #key: string
  #secret: string
  #rooms: RoomServiceClient

  constructor(url: string, key: string, secret: string) {
    this.url = url
    this.#key = key
    this.#secret = secret
    this.#rooms = new RoomServiceClient(url.replace(/^ws/, 'http'), key, secret, { requestTimeout: 4 })
  }

  async token(room: string, voiceId: string): Promise<string> {
    const token = new AccessToken(this.#key, this.#secret, { identity: voiceId, ttl: TOKEN_TTL })
    token.addGrant({ room, roomJoin: true, ...LISTENER })
    return token.toJwt()
  }

  async allow(room: string, voiceId: string): Promise<void> {
    await this.#rooms.updateParticipant(room, voiceId, { permission: SPEAKER })
  }

  async reconcile(room: string, holder: string | null, isPresent: (voiceId: string) => boolean): Promise<boolean> {
    const mayNotSpeak = (p: Listed) => p.canPublish && p.id !== holder
    const people = await this.#list(room)
    const strangers = people.filter((p) => !isPresent(p.id))
    const intruders = people.filter((p) => isPresent(p.id) && mayNotSpeak(p))
    const audible = people.some((p) => p.id === holder && p.canPublish && p.hasTrack)
    if (strangers.length === 0 && intruders.length === 0) return audible

    await Promise.all([
      ...strangers.map((p) => this.expel(room, p.id)),
      ...intruders.map(async (p) => {
        try {
          await this.#rooms.updateParticipant(room, p.id, { permission: LISTENER })
        } catch {
          await this.expel(room, p.id)
        }
      }),
    ])
    const after = await this.#list(room)
    if (after.some((p) => !isPresent(p.id) || mayNotSpeak(p))) throw new Error('The voice room still has an open microphone')
    return audible
  }

  async expel(room: string, voiceId: string): Promise<void> {
    // Passes from before this second are refused, and the last one may have been given in this very second.
    const revokeTokenTs = BigInt(Math.floor(Date.now() / 1000) + 1)
    await unlessMissing(this.#rooms.removeParticipant(room, voiceId, { revokeTokenTs }), undefined)
  }

  async close(room: string): Promise<void> {
    await unlessMissing(this.#rooms.deleteRoom(room), undefined)
  }

  async #list(room: string): Promise<Listed[]> {
    const people = await unlessMissing(this.#rooms.listParticipants(room), [])
    return people.map((p) => ({ id: p.identity, canPublish: p.permission?.canPublish ?? false, hasTrack: p.tracks.length > 0 }))
  }

}

interface Listed {
  id: string
  canPublish: boolean
  hasTrack: boolean
}

/** A room or a person that is already gone needs nothing more done to it. */
async function unlessMissing<T>(request: Promise<T>, otherwise: T): Promise<T> {
  try {
    return await request
  } catch (error) {
    // Only the service's own word counts. A proxy's 404 page says nothing about who is speaking.
    if ((error as { code?: string }).code === 'not_found') return otherwise
    throw error
  }
}
