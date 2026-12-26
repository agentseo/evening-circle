import { existsSync } from 'node:fs'
import type { IncomingMessage } from 'node:http'
import { join } from 'node:path'
import fastifyStatic from '@fastify/static'
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify'
import { type WebSocket, WebSocketServer } from 'ws'
import { CLOSE, type ClientMessage, LIMITS, MARKS, type Mark, type ServerMessage, type SharedMarks, cleanName, hasLink } from '../shared/protocol.ts'
import type { Accounts } from './accounts.ts'
import { Circles, calendarEvent } from './circles.ts'
import type { Store } from './store.ts'
import type { Voice } from './voice.ts'

const DIST = join(import.meta.dirname, '../../dist')
const JOIN_WITHIN_MS = 5_000
const HEARTBEAT_MS = 15_000
/** Generous, because everyone at the venue shares one address. */
const BOOKINGS_PER_ADDRESS = { count: 60, windowMs: 10 * 60_000 }

export interface AppOptions {
  store: Store
  eveningAt: number | null
  /** Without it the circle runs on written moments alone. */
  voice?: Voice | null
  /** Without it nobody can sign in, and only a practice for one is open. */
  accounts?: Accounts | null
  now?: () => number
}

export async function createApp({ store, eveningAt, voice = null, now = Date.now }: AppOptions): Promise<FastifyInstance> {
  // Request logs would carry room ids and timing of real people, so only failures are reported.
  const app = Fastify({ logger: { level: 'error' }, bodyLimit: 4096, trustProxy: ['loopback', 'uniquelocal'] })
  const circles = new Circles(store, eveningAt, now, voice)
  const allowBooking = limiter(BOOKINGS_PER_ADDRESS, now)

  app.get('/api/circles/next', async () => ({ now: now(), circle: circles.next()?.info ?? null }))

  app.post<{ Params: { id: string } }>(
    '/api/circles/:id/bookings',
    {
      schema: {
        body: {
          type: 'object',
          required: ['name', 'adult', 'agreed'],
          properties: {
            name: { type: 'string', maxLength: 200 },
            adult: { const: true },
            agreed: { const: true },
          },
        },
      },
    },
    async (request, reply) => {
      const room = circles.get(request.params.id)
      if (!room || room.phase === 'closed' || room.phase === 'farewell') return reply.code(410).send({ error: 'over' })
      if (!allowBooking(request.ip)) return reply.code(429).send({ error: 'slow-down' })
      const name = cleanName((request.body as { name: string }).name)
      if (!name || name.length > LIMITS.name || hasLink(name)) return reply.code(400).send({ error: 'name' })
      const key = room.book(name)
      if (!key) return reply.code(409).send({ error: 'full' })
      return reply.code(201).send({ key })
    },
  )

  app.delete('/api/bookings', async (request, reply) => {
    const booking = store.findBooking(bearer(request) ?? '')
    if (!booking) return reply.code(404).send({ error: 'unknown' })
    const room = circles.get(booking.circleId)
    if (!room) return reply.code(410).send({ error: 'over' })
    room.cancel(booking.personId)
    return reply.code(204).send()
  })

  app.post<{ Params: { id: string } }>('/api/circles/:id/voice-token', async (request, reply) => {
    const booking = store.findBooking(bearer(request) ?? '')
    if (booking?.circleId !== request.params.id) return reply.code(404).send({ error: 'unknown' })
    const pass = await circles.get(booking.circleId)?.voicePass(booking.personId)
    return pass ?? reply.code(409).send({ error: 'not-now' })
  })

  app.get<{ Params: { id: string } }>('/api/circles/:id/calendar.ics', async (request, reply) => {
    const circle = store.circle(request.params.id)
    const event = circle && calendarEvent(circle, `${request.protocol}://${request.host}/`, now())
    if (!event) return reply.code(404).send({ error: 'unknown' })
    return reply
      .type('text/calendar; charset=utf-8')
      .header('content-disposition', 'attachment; filename="evening-circle.ics"')
      .send(event)
  })

  if (existsSync(DIST)) await app.register(fastifyStatic, { root: DIST })

  const sockets = new WebSocketServer({ noServer: true, maxPayload: 4096 })
  const alive = new WeakSet<WebSocket>()
  const heartbeat = setInterval(() => {
    for (const socket of sockets.clients) {
      if (!alive.has(socket)) {
        socket.terminate()
        continue
      }
      alive.delete(socket)
      socket.ping()
    }
  }, HEARTBEAT_MS)

  app.server.on('upgrade', (request, socket, head) => {
    const id = /^\/ws\/([\w-]+)$/.exec(request.url ?? '')?.[1]
    if (!id || !sameOrigin(request)) {
      socket.destroy()
      return
    }
    sockets.handleUpgrade(request, socket, head, (ws) => {
      alive.add(ws)
      ws.on('pong', () => alive.add(ws))
      ws.on('error', () => ws.terminate())
      serve(ws, id)
    })
  })

  function serve(ws: WebSocket, circleId: string): void {
    const connection = {
      send: (message: ServerMessage) => {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(message))
      },
      close: (code: number) => ws.close(code),
    }
    let personId: string | null = null
    const deadline = setTimeout(() => ws.close(CLOSE.joinTimeout), JOIN_WITHIN_MS)

    ws.on('message', (data) => {
      const message = parse(String(data))
      if (!message) return
      const room = circles.get(circleId)
      if (!room) return ws.close(CLOSE.circleOver)
      if (message.type !== 'join') {
        if (personId) room.handle(personId, message, connection)
        return
      }
      if (personId) return
      clearTimeout(deadline)
      const booking = store.findBooking(message.key)
      if (booking?.circleId !== circleId) return ws.close(CLOSE.unknownKey)
      if (!room.join(booking.personId, connection, message.tab, message.returning)) return ws.close(CLOSE.circleOver)
      personId = booking.personId
    })
    ws.on('close', () => {
      clearTimeout(deadline)
      if (personId) circles.get(circleId)?.leave(personId, connection)
    })
  }

  app.addHook('preClose', async () => {
    clearInterval(heartbeat)
    for (const socket of sockets.clients) socket.terminate()
    circles.dispose()
  })

  return app
}

function limiter({ count, windowMs }: { count: number; windowMs: number }, now: () => number) {
  const windows = new Map<string, { start: number; used: number }>()
  return (address: string): boolean => {
    for (const [known, window] of windows) if (now() - window.start >= windowMs) windows.delete(known)
    const window = windows.get(address) ?? { start: now(), used: 0 }
    windows.set(address, window)
    window.used += 1
    return window.used <= count
  }
}

function bearer(request: FastifyRequest): string | null {
  return /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1] ?? null
}

function sameOrigin(request: IncomingMessage): boolean {
  const { origin, host } = request.headers
  if (!origin) return true // Not a browser, so there is no foreign page to protect against.
  return URL.canParse(origin) && new URL(origin).host === host
}

const isMark = (value: unknown): value is Mark => MARKS.some((mark) => mark === value)

function parseMarks(value: unknown): SharedMarks | undefined {
  if (value === null) return null
  const { before, after } = (value ?? {}) as Record<string, unknown>
  return isMark(before) && isMark(after) ? { before, after } : undefined
}

function parse(raw: string): ClientMessage | null {
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return null
  }
  if (typeof value !== 'object' || value === null) return null
  const m = value as Record<string, unknown>
  switch (m.type) {
    case 'join':
      return typeof m.key === 'string' && typeof m.tab === 'string' && m.tab.length <= 40
        ? { type: 'join', key: m.key, tab: m.tab, returning: m.returning === true }
        : null
    case 'moment':
      return typeof m.text === 'string' && typeof m.id === 'string' && /^[\w-]{8,40}$/.test(m.id)
        ? { type: 'moment', id: m.id, text: m.text }
        : null
    case 'heard':
      return typeof m.momentId === 'string' ? { type: 'heard', momentId: m.momentId } : null
    case 'marks': {
      const marks = parseMarks(m.marks)
      return marks === undefined ? null : { type: 'marks', marks }
    }
    case 'goodnight':
      return { type: 'goodnight', marks: parseMarks(m.marks) }
    case 'ping':
      return typeof m.t === 'number' ? { type: 'ping', t: m.t } : null
    case 'light':
    case 'takeMic':
    case 'micOpen':
    case 'releaseMic':
      return { type: m.type }
    default:
      return null
  }
}
