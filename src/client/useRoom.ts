import { useCallback, useEffect, useReducer, useRef, useState } from 'react'
import {
  CLOSE,
  type CircleInfo,
  type ClientMessage,
  type Me,
  type MicState,
  type Moment,
  type Person,
  type RoomError,
  type ServerMessage,
} from '../shared/protocol.ts'
import { newId } from './device.ts'
import type { Session } from './storage.ts'

export interface RoomState {
  circle: CircleInfo
  me: Me
  people: Person[]
  moments: Moment[]
  /** Null when this circle has no voice. */
  mic: MicState | null
}

export type RoomEnd = 'unknown' | 'over' | 'replaced' | 'removed'

interface Notice {
  kind: 'error' | 'heard' | 'reported'
  code?: RoomError
  at: number
}

interface Model {
  /** Whose state this is. */
  circleId: string | null
  room: RoomState | null
  online: boolean
  end: RoomEnd | null
  notice: Notice | null
}

type Action = ServerMessage | { type: 'offline' } | { type: 'end'; end: RoomEnd } | { type: 'reset'; circleId: string | null }

const initial: Model = { circleId: null, room: null, online: false, end: null, notice: null }

function reduce(model: Model, action: Action): Model {
  switch (action.type) {
    case 'reset':
      return { ...initial, circleId: action.circleId }
    case 'offline':
      return { ...model, online: false }
    case 'end':
      return { ...model, online: false, end: action.end }
    case 'state': {
      const { circle, me, people, moments, mic } = action
      return { ...model, online: true, end: null, room: { circle, me, people, moments, mic } }
    }
    case 'error':
      return { ...model, notice: { kind: 'error', code: action.code, at: Date.now() } }
    case 'heard':
      return { ...model, notice: { kind: 'heard', at: Date.now() } }
    case 'reported':
      return { ...model, notice: { kind: 'reported', at: Date.now() } }
    case 'pong':
      return model
  }
  const { room } = model
  if (!room) return model
  switch (action.type) {
    case 'people':
      return { ...model, room: { ...room, people: action.people } }
    case 'circle':
      return { ...model, room: { ...room, circle: action.circle } }
    case 'me':
      return { ...model, room: { ...room, me: action.me } }
    case 'mic':
      return { ...model, room: { ...room, mic: action.mic } }
    case 'gone':
      return { ...model, room: { ...room, moments: room.moments.filter((m) => m.personId !== action.personId) } }
    case 'moment':
      return { ...model, room: { ...room, moments: [...room.moments, action.moment] } }
  }
}

const ENDS: Record<number, RoomEnd | undefined> = {
  [CLOSE.unknownKey]: 'unknown',
  [CLOSE.circleOver]: 'over',
  [CLOSE.replaced]: 'replaced',
  [CLOSE.removed]: 'removed',
}

const PING_MS = 5_000
/** No answer for this long means the connection is dead even if the browser hasn't noticed. */
const SILENT_MS = 12_000

/** Keeps the connection alive and the server's clock in hand. */
export function useRoom(session: Session | null) {
  const [model, dispatch] = useReducer(reduce, initial)
  const [attempt, setAttempt] = useState(0)
  const tab = useRef('')
  const socket = useRef<WebSocket | null>(null)
  const offset = useRef(0)

  useEffect(() => {
    dispatch({ type: 'reset', circleId: session?.circleId ?? null })
    if (!session) return
    /** Set when we leave, or when the server says there is nothing to come back to. */
    let stopped = false
    let retry: ReturnType<typeof setTimeout>
    let failures = 0
    // Opening the page, or pressing "Continue here", is a choice. A reconnection is not.
    let returning = false
    tab.current = newId()

    const connect = () => {
      // The old connection may never report its end. Whatever waits for a new one must hear about it.
      dispatch({ type: 'offline' })
      const url = new URL(`/ws/${session.circleId}`, location.href)
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
      const ws = new WebSocket(url)
      socket.current = ws
      let bestTrip = Number.POSITIVE_INFINITY
      let lastAnswer = Date.now()
      const ping = () => ws.send(JSON.stringify({ type: 'ping', t: Date.now() } satisfies ClientMessage))
      const pinger = setInterval(() => {
        if (Date.now() - lastAnswer > SILENT_MS) ws.close()
        else if (ws.readyState === ws.OPEN) ping()
      }, PING_MS)

      ws.onopen = () => {
        ws.send(
          JSON.stringify({ type: 'join', key: session.key, tab: tab.current, returning } satisfies ClientMessage),
        )
        returning = true
        ping()
      }
      ws.onmessage = (event) => {
        const message = JSON.parse(event.data) as ServerMessage
        lastAnswer = Date.now()
        if (message.type === 'state') {
          failures = 0
          offset.current = message.now - Date.now()
        }
        if (message.type === 'pong') {
          // The fastest round trip gives the most honest reading of the server's clock.
          const trip = Date.now() - message.t
          if (trip <= bestTrip) {
            bestTrip = trip
            offset.current = message.now + trip / 2 - Date.now()
          }
          return
        }
        dispatch(message)
      }
      ws.onclose = (event) => {
        clearInterval(pinger)
        if (stopped || socket.current !== ws) return
        const end = ENDS[event.code]
        if (end) {
          stopped = true
          dispatch({ type: 'end', end })
          return
        }
        dispatch({ type: 'offline' })
        retry = setTimeout(connect, Math.min(500 * 2 ** failures++, 5_000))
      }
    }

    // Phones freeze pages in the background. On return, don't wait out the silence limit.
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return
      const ws = socket.current
      if (ws && ws.readyState > ws.OPEN && !stopped) {
        clearTimeout(retry)
        failures = 0
        connect()
      }
    }

    connect()
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      stopped = true
      clearTimeout(retry)
      document.removeEventListener('visibilitychange', onVisible)
      socket.current?.close()
      socket.current = null
    }
  }, [session, attempt])

  const send = useCallback((message: ClientMessage) => {
    const ws = socket.current
    if (ws?.readyState !== WebSocket.OPEN) return false
    ws.send(JSON.stringify(message))
    return true
  }, [])
  const now = useCallback(() => Date.now() + offset.current, [])
  const reconnect = useCallback(() => setAttempt((n) => n + 1), [])

  // Right after a change of rooms the model still tells of the one before.
  const current = model.circleId === (session?.circleId ?? null) ? model : initial
  return { ...current, send, now, reconnect }
}
