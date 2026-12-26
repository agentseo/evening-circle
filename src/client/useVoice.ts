import type { LocalAudioTrack, RemoteTrack, Room, createAudioAnalyser } from 'livekit-client'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ClientMessage, MicState, Person } from '../shared/protocol.ts'
import { voicePass } from './api.ts'
import type { Session } from './storage.ts'

/** Loud enough to be speech. Browsers already remove most of the background noise. */
const SPEECH = 0.06
const SILENCE_LIMIT_MS = 30_000
const SILENCE_WARNING_MS = 10_000
/** In a noisy place silence is never noticed, so every five minutes we simply ask. */
const CHECK_IN_WARNING_MS = 30_000
const CHECK_IN_MS = 5 * 60_000 + CHECK_IN_WARNING_MS
/** How long a request for the microphone may stay unanswered. */
const TAKE_LIMIT_MS = 6_000
const RETRY_MS = 3_000

export type Problem = 'denied' | 'taken'

interface Options {
  session: Session
  online: boolean
  /** I am in the circle and voices are in use. */
  active: boolean
  mic: MicState | null
  meId: string | null
  people: Person[]
  hidden: ReadonlySet<string>
  send: (message: ClientMessage) => boolean
}

const loadLiveKit = () => import('livekit-client')

/** Carries the voices: plays whoever holds the microphone, and sends mine when it is my turn. */
export function useVoice({ session, online, active, mic, meId, people, hidden, send }: Options) {
  const [room, setRoom] = useState<Room | null>(null)
  const [blocked, setBlocked] = useState(false)
  const [allowed, setAllowed] = useState(false)
  /** My microphone, opened but not heard by anyone until I hold the shared one. */
  const [track, setTrack] = useState<LocalAudioTrack | null>(null)
  /** From my tap until the shared microphone is mine or I lose it to someone else. */
  const [asking, setAsking] = useState(false)
  /** The browser is opening my microphone, or asking me for permission. */
  const [opening, setOpening] = useState(false)
  const [open, setOpen] = useState(false)
  const [turnsOffIn, setTurnsOffIn] = useState<number | null>(null)
  const [problem, setProblem] = useState<Problem | null>(null)
  /** How loud my microphone is right now. Null while there is nothing to measure it with. */
  const [level, setLevel] = useState<(() => number) | null>(null)
  const mine = mic?.status === 'held' && mic.holderId === meId

  const attempt = useRef(0)
  /** Closes my microphone at once. A permission given after this moment opens nothing. */
  const drop = useCallback(() => {
    attempt.current += 1
    setTrack(null)
    setOpening(false)
    setAsking(false)
  }, [])

  useEffect(() => {
    if (!active) return
    let stopped = false
    let current: Room | null = null
    let retry: ReturnType<typeof setTimeout>

    /** The library may report one failure twice. Only the first report about the current room counts. */
    const lost = (which: Room | null) => {
      if (which !== current) return
      current = null
      setRoom(null)
      setAllowed(false)
      drop()
      clearTimeout(retry)
      if (!stopped) retry = setTimeout(connect, RETRY_MS)
    }
    const connect = async () => {
      let next: Room | null = null
      try {
        const [{ Room, RoomEvent }, pass] = await Promise.all([loadLiveKit(), voicePass(session)])
        if (stopped) return
        if (!pass) throw new Error('No pass')
        const opened = new Room()
        next = current = opened
        const readPermissions = () =>
          current === opened && setAllowed(opened.localParticipant.permissions?.canPublish ?? false)
        opened.on(RoomEvent.AudioPlaybackStatusChanged, () => setBlocked(!opened.canPlaybackAudio))
        opened.on(RoomEvent.ParticipantPermissionsChanged, readPermissions)
        opened.on(RoomEvent.Disconnected, () => lost(opened))
        await opened.connect(pass.url, pass.token, { autoSubscribe: false })
        if (stopped || current !== opened) return void opened.disconnect()
        setBlocked(!opened.canPlaybackAudio)
        readPermissions()
        setRoom(opened)
      } catch {
        lost(next)
      }
    }
    void connect()
    return () => {
      stopped = true
      clearTimeout(retry)
      const last = current
      current = null
      void last?.disconnect()
      setRoom(null)
      setAllowed(false)
      drop()
    }
  }, [active, session, drop])

  // Only the holder's voice is played, and never the voice of someone hidden.
  const holder = people.find((p) => p.id === mic?.holderId)
  const voiceId = holder && holder.id !== meId && !hidden.has(holder.id) ? holder.voiceId : null
  useEffect(() => {
    if (!room) return
    const choose = () => {
      for (const person of room.remoteParticipants.values())
        for (const publication of person.trackPublications.values()) {
          const chosen = person.identity === voiceId
          publication.setSubscribed(chosen)
          // Unsubscribing takes a moment. Silence must not.
          if (!chosen) publication.track?.detach()
          else if (publication.track && publication.track.attachedElements.length === 0) publication.track.attach()
        }
    }
    const play = (track: RemoteTrack, _: unknown, person: { identity: string }) => {
      if (person.identity === voiceId) track.attach()
    }
    const stop = (track: RemoteTrack) => void track.detach()
    choose()
    room.on('trackPublished', choose).on('trackSubscribed', play).on('trackUnsubscribed', stop)
    return () => {
      room.off('trackPublished', choose).off('trackSubscribed', play).off('trackUnsubscribed', stop)
    }
  }, [room, voiceId])

  /** Whoever taps first gets the turn, so the request goes before the browser's own question. */
  const take = useCallback(async () => {
    setProblem(null)
    if (!send({ type: 'takeMic' })) return
    const mineIs = ++attempt.current
    setAsking(true)
    setOpening(true)
    try {
      const { createLocalAudioTrack } = await loadLiveKit()
      const next = await createLocalAudioTrack({ echoCancellation: true, noiseSuppression: true, autoGainControl: true })
      if (attempt.current !== mineIs) return next.stop()
      setTrack(next)
      setOpening(false)
    } catch {
      if (attempt.current !== mineIs) return
      setProblem('denied')
      drop()
      send({ type: 'releaseMic' })
    }
  }, [send, drop])

  const putDown = useCallback(() => {
    drop()
    send({ type: 'releaseMic' })
  }, [send, drop])

  // The microphone on this device never stays on without a reason.
  useEffect(() => {
    if (track) return () => track.stop()
  }, [track])
  const held = useRef(false)
  useEffect(() => {
    if (mine) {
      held.current = true
      return
    }
    if (held.current) {
      held.current = false
      return drop()
    }
    if (!asking) return
    const lost = () => {
      drop()
      setProblem('taken')
    }
    if (mic?.status === 'held') return lost()
    const timer = setTimeout(lost, TAKE_LIMIT_MS)
    return () => clearTimeout(timer)
  }, [mine, asking, mic?.status, drop])
  // The turn is mine but nothing here is open: after a reload, or when letting go didn't get through.
  useEffect(() => {
    if (mine && online && !track && !opening) send({ type: 'releaseMic' })
  }, [mine, online, track, opening, send])

  useEffect(() => {
    if (!mine || !allowed || !room || !track) return
    let stopped = false
    room.localParticipant.publishTrack(track).then(
      () => !stopped && setOpen(true),
      () => !stopped && putDown(),
    )
    return () => {
      stopped = true
      setOpen(false)
      void room.localParticipant.unpublishTrack(track).catch(() => undefined)
    }
  }, [mine, allowed, room, track, putDown])

  // Said again after a reconnection: otherwise the server would think the microphone never opened.
  useEffect(() => {
    if (online && mine && open) send({ type: 'micOpen' })
  }, [online, mine, open, send])

  const spokeAt = useRef(0)
  const checkedAt = useRef(0)
  const stay = useCallback(() => {
    spokeAt.current = checkedAt.current = Date.now()
    setTurnsOffIn(null)
  }, [])
  useEffect(() => {
    if (!open || !track) return
    stay()
    let analyser: ReturnType<typeof createAudioAnalyser> | null = null
    let stopped = false
    void loadLiveKit().then((livekit) => {
      if (stopped) return
      try {
        const meter = livekit.createAudioAnalyser(track, { cloneTrack: true })
        analyser = meter
        setLevel(() => () => meter.calculateVolume())
      } catch {
        // This browser can't measure loudness. The five-minute question still works.
      }
    })
    const timer = setInterval(() => {
      const now = Date.now()
      // A meter that isn't running reads as silence. Don't cut anyone off because of that.
      const measuring = analyser?.analyser.context.state === 'running'
      if (!measuring || (analyser?.calculateVolume() ?? 0) > SPEECH) spokeAt.current = now
      const quiet = spokeAt.current + SILENCE_LIMIT_MS - now
      const check = checkedAt.current + CHECK_IN_MS - now
      if (Math.min(quiet, check) <= 0) return putDown()
      const warn = quiet <= SILENCE_WARNING_MS || check <= CHECK_IN_WARNING_MS
      setTurnsOffIn(warn ? Math.ceil(Math.min(quiet, check) / 1000) * 1000 : null)
    }, 200)
    return () => {
      stopped = true
      clearInterval(timer)
      void analyser?.cleanup()
      setLevel(null)
      setTurnsOffIn(null)
    }
  }, [open, track, stay, putDown])

  return {
    connected: room !== null,
    /** The browser waits for a tap before it plays voices. */
    blocked: room !== null && blocked,
    /** Must be called directly from a tap. */
    unblock: () => void room?.startAudio().catch(() => undefined),
    mine,
    open,
    asking,
    level,
    turnsOffIn,
    problem,
    take,
    putDown,
    stay,
  }
}
