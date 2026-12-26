import type { LocalAudioTrack, RemoteTrack, Room } from 'livekit-client'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ClientMessage, MicState, Person } from '../shared/protocol.ts'
import { voicePass } from './api.ts'
import type { Session } from './storage.ts'

/** Loud enough to be speech. Browsers already remove most of the background noise. */
const SPEECH = 0.06
const SILENCE_LIMIT_MS = 30_000
/** In a noisy place silence is never noticed, so now and then we simply ask. */
const CHECK_IN_MS = 5.5 * 60_000
const WARNING_MS = 10_000
/** How long a request for the microphone may stay unanswered. */
const TAKE_LIMIT_MS = 6_000
const RETRY_MS = 3_000

export type Problem = 'denied' | 'taken'

interface Options {
  session: Session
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
export function useVoice({ session, active, mic, meId, people, hidden, send }: Options) {
  const [room, setRoom] = useState<Room | null>(null)
  const [blocked, setBlocked] = useState(false)
  const [allowed, setAllowed] = useState(false)
  /** My microphone, opened but not heard by anyone until I hold the shared one. */
  const [track, setTrack] = useState<LocalAudioTrack | null>(null)
  const [asking, setAsking] = useState(false)
  const [open, setOpen] = useState(false)
  const [turnsOffIn, setTurnsOffIn] = useState<number | null>(null)
  const [problem, setProblem] = useState<Problem | null>(null)
  const mine = mic?.status === 'held' && mic.holderId === meId

  useEffect(() => {
    if (!active) return
    let stopped = false
    let current: Room | null = null
    let retry: ReturnType<typeof setTimeout>

    const connect = async () => {
      try {
        const [{ Room, RoomEvent }, pass] = await Promise.all([loadLiveKit(), voicePass(session)])
        if (stopped) return
        if (!pass) throw new Error('No pass')
        const next = new Room()
        current = next
        next.on(RoomEvent.AudioPlaybackStatusChanged, () => setBlocked(!next.canPlaybackAudio))
        next.on(RoomEvent.ParticipantPermissionsChanged, () =>
          setAllowed(next.localParticipant.permissions?.canPublish ?? false),
        )
        next.on(RoomEvent.Disconnected, () => {
          if (current !== next) return
          current = null
          setRoom(null)
          setAllowed(false)
          if (!stopped) retry = setTimeout(connect, RETRY_MS)
        })
        await next.connect(pass.url, pass.token, { autoSubscribe: false })
        if (stopped) return void next.disconnect()
        setBlocked(!next.canPlaybackAudio)
        setAllowed(next.localParticipant.permissions?.canPublish ?? false)
        setRoom(next)
      } catch {
        current = null
        if (!stopped) retry = setTimeout(connect, RETRY_MS)
      }
    }
    void connect()
    return () => {
      stopped = true
      clearTimeout(retry)
      void current?.disconnect()
      setRoom(null)
      setAllowed(false)
    }
  }, [active, session])

  // Only the holder's voice is played, and never the voice of someone hidden.
  const holder = people.find((p) => p.id === mic?.holderId)
  const voiceId = holder && holder.id !== meId && !hidden.has(holder.id) ? holder.voiceId : null
  useEffect(() => {
    if (!room) return
    const choose = () => {
      for (const person of room.remoteParticipants.values())
        for (const publication of person.trackPublications.values())
          publication.setSubscribed(person.identity === voiceId)
    }
    const play = (track: RemoteTrack) => void track.attach()
    const stop = (track: RemoteTrack) => void track.detach()
    choose()
    room.on('trackPublished', choose).on('trackSubscribed', play).on('trackUnsubscribed', stop)
    return () => void room.off('trackPublished', choose).off('trackSubscribed', play).off('trackUnsubscribed', stop)
  }, [room, voiceId])

  const live = useRef({ active, mine })
  live.current = { active, mine }

  /** Opens my own microphone first, so nobody waits while a browser asks for permission. */
  const take = useCallback(async () => {
    setProblem(null)
    setAsking(true)
    try {
      const { createLocalAudioTrack } = await loadLiveKit()
      const next = await createLocalAudioTrack({ echoCancellation: true, noiseSuppression: true, autoGainControl: true })
      if (live.current.active && send({ type: 'takeMic' })) return setTrack(next)
      next.stop()
    } catch {
      setProblem('denied')
    }
    setAsking(false)
  }, [send])

  const putDown = useCallback(() => {
    setTrack(null)
    send({ type: 'releaseMic' })
  }, [send])

  // The microphone on this device never stays on without a reason.
  useEffect(() => {
    if (track) return () => track.stop()
  }, [track])
  const held = useRef(false)
  useEffect(() => {
    if (mine) {
      held.current = true
      setAsking(false)
      return
    }
    if (held.current) {
      held.current = false
      setTrack(null)
      return
    }
    if (!track) return
    const lost = () => {
      setTrack(null)
      setAsking(false)
      setProblem('taken')
    }
    if (mic?.status === 'held') return lost()
    const timer = setTimeout(lost, TAKE_LIMIT_MS)
    return () => clearTimeout(timer)
  }, [mine, track, mic?.status])
  // After a reload the turn may still be mine, but this page has no open microphone.
  useEffect(() => {
    if (mine && !track) send({ type: 'releaseMic' })
  }, [mine, track, send])
  useEffect(() => {
    if (!active) {
      setTrack(null)
      setAsking(false)
    }
  }, [active])

  useEffect(() => {
    if (!mine || !allowed || !room || !track) return
    let stopped = false
    room.localParticipant.publishTrack(track).then(
      () => {
        if (stopped) return
        send({ type: 'micOpen' })
        setOpen(true)
      },
      () => !stopped && putDown(),
    )
    return () => {
      stopped = true
      setOpen(false)
      void room.localParticipant.unpublishTrack(track).catch(() => undefined)
    }
  }, [mine, allowed, room, track, send, putDown])

  const spokeAt = useRef(0)
  const checkedAt = useRef(0)
  const stay = useCallback(() => {
    spokeAt.current = checkedAt.current = Date.now()
    setTurnsOffIn(null)
  }, [])
  useEffect(() => {
    if (!open || !track) return
    stay()
    let stopped = false
    let cleanup = () => {}
    void loadLiveKit().then(({ createAudioAnalyser }) => {
      if (stopped) return
      const analyser = createAudioAnalyser(track, { cloneTrack: true })
      const timer = setInterval(() => {
        const now = Date.now()
        if (analyser.calculateVolume() > SPEECH) spokeAt.current = now
        const left = Math.min(spokeAt.current + SILENCE_LIMIT_MS, checkedAt.current + CHECK_IN_MS) - now
        if (left <= 0) putDown()
        else setTurnsOffIn(left <= WARNING_MS ? Math.ceil(left / 1000) * 1000 : null)
      }, 200)
      cleanup = () => {
        clearInterval(timer)
        void analyser.cleanup()
      }
    })
    return () => {
      stopped = true
      cleanup()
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
    turnsOffIn,
    problem,
    take,
    putDown,
    stay,
  }
}
