import { existsSync, statSync } from 'node:fs'
import type { IncomingMessage } from 'node:http'
import { join } from 'node:path'
import fastifyStatic from '@fastify/static'
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify'
import { type WebSocket, WebSocketServer } from 'ws'
import { CLOSE, type ClientMessage, LIMITS, MARKS, type Mark, type ServerMessage, type SharedMarks, cleanName, hasLink } from '../shared/protocol.ts'
import { ACCOUNT_HEADER, type ApiError, type MeResponse, type ReminderChoice } from '../shared/account.ts'
import { type Account, type Accounts, cleanEmail } from './accounts.ts'
import { AppDoor, CHALLENGE, backToApp, challengeIn, markOf } from './app-door.ts'
import { Circles, calendarEvent } from './circles.ts'
import { Diaries, diaryRoutes } from './diaries.ts'
import type { BookingRow, Store } from './store.ts'
import type { Voice } from './voice.ts'

const DIST = join(import.meta.dirname, '../../dist')
const JOIN_WITHIN_MS = 5_000
const HEARTBEAT_MS = 15_000
/** Generous, because everyone at the venue shares one address. */
const BOOKINGS_PER_ADDRESS = { count: 60, windowMs: 10 * 60_000 }
const CODES_PER_ADDRESS = { count: 60, windowMs: 10 * 60_000 }
const CODES_PER_PERSON = { count: 5, windowMs: 10 * 60_000 }
const TRIES_PER_ADDRESS = { count: 200, windowMs: 10 * 60_000 }
/** So that nobody can use us to flood other people's mail. */
const CODES_IN_ALL = { count: 300, windowMs: 60 * 60_000 }

const AGREEMENT = {
  type: 'object',
  required: ['name', 'adult', 'agreed'],
  properties: {
    name: { type: 'string', maxLength: 200 },
    adult: { const: true },
    agreed: { const: true },
  },
} as const
const MAKE_REFUSED = { time: 400, taken: 409, enough: 429 } as const
const ADDRESS = { type: 'string', maxLength: 254, pattern: '^\\s*[^\\s@]+@[^\\s@]+\\.[^\\s@]+\\s*$' } as const

export interface AppOptions {
  store: Store
  eveningAt: number | null
  /** Held every day at the time of `eveningAt`, not once. */
  daily?: boolean
  /** Without it the circle runs on written moments alone. */
  voice?: Voice | null
  /** Without it nobody can sign in, and only a practice for one is open. */
  accounts?: Accounts | null
  /** The address people open, when it is known. */
  publicUrl?: string | null
  /** A folder open to everyone. `about.mp4` in it is the film about the circle; it can be replaced at any time. */
  mediaDir?: string | null
  now?: () => number
}

export async function createApp(options: AppOptions): Promise<FastifyInstance> {
  const { store, eveningAt, daily = false, voice = null, accounts = null, publicUrl = null, mediaDir = null, now = Date.now } = options
  // Request logs would carry room ids and timing of real people, so only failures are reported.
  const app = Fastify({ logger: { level: 'error' }, bodyLimit: 4096, trustProxy: ['loopback', 'uniquelocal'] })
  const circles = new Circles(store, eveningAt, now, voice, accounts, daily)
  const allowBooking = limiter(BOOKINGS_PER_ADDRESS, now)
  const allowCodeFrom = limiter(CODES_PER_ADDRESS, now)
  const allowCodeTo = limiter(CODES_PER_PERSON, now)
  const allowCode = limiter(CODES_IN_ALL, now)
  const allowTry = limiter(TRIES_PER_ADDRESS, now)

  const whoseCookie = async (cookie: string | undefined): Promise<Account | null> => (await accounts?.who(cookie)) ?? null
  /** Null also for a page that was opened by one person and is asking with the cookie of the next. */
  const who = async (request: FastifyRequest): Promise<Account | null> => {
    const account = await whoseCookie(request.headers.cookie)
    const meant = request.headers[ACCOUNT_HEADER]
    return meant === undefined || meant === account?.id ? account : null
  }
  const sameOrigin = ourOwn(publicUrl)
  const refuse = (reply: FastifyReply, status: number, error: ApiError) => reply.code(status).send({ error })
  const isOut = ({ accountId, removed }: BookingRow) => removed || (accountId !== null && !!accounts?.isBlocked(accountId))

  const mayBook = async (request: FastifyRequest, reply: FastifyReply) => {
    if (!(await who(request))) return refuse(reply, 401, 'sign-in')
    if (!allowBooking(request.ip)) return refuse(reply, 429, 'slow-down')
  }

  // Cookies come along with requests from any page, so only our own pages may change anything.
  app.addHook('onRequest', async (request, reply) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method) && !sameOrigin(request.raw)) return refuse(reply, 403, 'not-now')
  })

  if (accounts) {
    const diaries = new Diaries(accounts.db, now)
    diaryRoutes(app, diaries, who)

    app.post<{ Body: Partial<ReminderChoice> }>(
      '/api/me/reminders',
      {
        schema: {
          body: {
            type: 'object',
            additionalProperties: false,
            minProperties: 1,
            properties: { email: { type: 'boolean' }, hour: { type: 'boolean' }, soon: { type: 'boolean' } },
          },
        },
      },
      async (request, reply) => {
        const account = await who(request)
        return account ? accounts.chooseReminders(account.id, request.body) : refuse(reply, 401, 'sign-in')
      },
    )

    app.delete('/api/me', async (request, reply) => {
      const account = await who(request)
      // There is no way back from this, so the page has to say whose account it means.
      if (!account || request.headers[ACCOUNT_HEADER] === undefined) return refuse(reply, 401, 'sign-in')
      circles.forgetAccount(account.id)
      if (account.diary) diaries.forget(account.diary)
      accounts.delete(account.id)
      return reply.code(204).send()
    })

    app.post<{ Body: { email: string } }>(
      '/api/auth/email-otp/send-verification-otp',
      {
        schema: {
          body: { type: 'object', required: ['email', 'type'], properties: { email: ADDRESS, type: { const: 'sign-in' } } },
        },
      },
      async (request, reply) => {
        if (!accounts.canSignIn) return refuse(reply, 503, 'mail')
        const { email } = request.body
        // Asking too often for one address must not use up what everyone at the venue shares.
        if (!allowCodeTo(cleanEmail(email)) || !allowCodeFrom(request.ip) || !allowCode('all')) {
          return refuse(reply, 429, 'slow-down')
        }
        const answer = await accounts.sendCode(email, originOf(request))
        return answer ? pass(reply, answer) : refuse(reply, 503, 'mail')
      },
    )

    app.post<{ Body: { email: string; otp: string } }>(
      '/api/auth/sign-in/email-otp',
      {
        schema: {
          body: {
            type: 'object',
            required: ['email', 'otp'],
            properties: { email: ADDRESS, otp: { type: 'string', maxLength: 20 } },
          },
        },
      },
      async (request, reply) => {
        if (!allowTry(request.ip)) return refuse(reply, 429, 'slow-down')
        return pass(reply, await accounts.signIn(request.body.email, request.body.otp, originOf(request)))
      },
    )

    if (accounts.google) {
      app.post('/api/auth/google', async (request, reply) => {
        if (!allowTry(request.ip)) return refuse(reply, 429, 'slow-down')
        return pass(reply, await accounts.goToGoogle(originOf(request)))
      })
      const ourAddress = (request: FastifyRequest) => publicUrl ?? originOf(request)
      /** A session leaves by its cookies. */
      const door = new AppDoor((cookies) => {
        const cookie = cookies.map((c) => c.split(';')[0]).join('; ')
        accounts.signOut(cookie, publicUrl ?? 'http://localhost').catch((error) => app.log.error(error))
      })
      const toApp = (reply: FastifyReply, result: Parameters<typeof backToApp>[0]) =>
        reply
          .header('cache-control', 'no-store')
          .header('referrer-policy', 'no-referrer')
          .header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'")
          .type('text/html')
          .send(backToApp(result))

      /** The app opens this in the phone's browser. */
      app.get<{ Querystring: { challenge: string } }>(
        '/api/auth/google/app',
        {
          schema: {
            querystring: { type: 'object', required: ['challenge'], properties: { challenge: { type: 'string', pattern: CHALLENGE } } },
          },
        },
        async (request, reply) => {
          if (!allowTry(request.ip)) return toApp(reply, { error: 'slow-down' })
          const answer = await accounts.goToGoogle(originOf(request))
          const { url } = (await answer.json().catch(() => ({}))) as { url?: string }
          const state = url && new URL(url).searchParams.get('state')
          if (!answer.ok || !url || !state) return toApp(reply, { error: 'google' })
          for (const cookie of answer.headers.getSetCookie()) reply.header('set-cookie', cookie)
          reply.header('set-cookie', markOf(state, request.query.challenge, ourAddress(request).startsWith('https:')))
          return reply.header('cache-control', 'no-store').redirect(url)
        },
      )
      app.get('/api/auth/callback/google', async (request, reply) => {
        const { search, searchParams } = new URL(request.url, 'http://any')
        const cookies = request.headers.cookie ?? ''
        const challenge = challengeIn(cookies, searchParams.get('state'))
        if (!allowTry(request.ip)) return challenge ? toApp(reply, { error: 'slow-down' }) : reply.redirect('/?error=slow-down')
        const answer = await accounts.fromGoogle(search, cookies, originOf(request))
        const to = answer.headers.get('location')
        // Only ever back to our first page, whatever the library says.
        const failed = !to || new URL(to, 'http://any').searchParams.has('error')
        const given = answer.headers.getSetCookie()
        if (challenge) {
          // The browser was only a way through: the session is for the app, and nobody stays signed in here.
          const session = given.filter((c) => /session_(token|data)=[^;]/.test(c))
          for (const cookie of given) if (!session.includes(cookie)) reply.header('set-cookie', cookie)
          return toApp(reply, failed || session.length === 0 ? { error: 'google' } : { code: door.leave(challenge, session) })
        }
        for (const cookie of given) reply.header('set-cookie', cookie)
        return reply.redirect(failed ? '/?error=google' : '/')
      })
      app.post<{ Body: { code: string; secret: string } }>(
        '/api/auth/google/app',
        {
          schema: {
            body: {
              type: 'object',
              required: ['code', 'secret'],
              properties: { code: { type: 'string', maxLength: 100 }, secret: { type: 'string', maxLength: 100 } },
            },
          },
        },
        async (request, reply) => {
          if (!allowTry(request.ip)) return refuse(reply, 429, 'slow-down')
          const cookies = door.collect(request.body.code, request.body.secret)
          if (!cookies) return refuse(reply, 401, 'sign-in')
          for (const cookie of cookies) reply.header('set-cookie', cookie)
          return reply.code(204).send()
        },
      )
    }

    app.post('/api/auth/sign-out', async (request, reply) => {
      const account = await whoseCookie(request.headers.cookie)
      if (account && !(await who(request))) return refuse(reply, 401, 'sign-in')
      const answer = await accounts.signOut(request.headers.cookie ?? '', originOf(request))
      if (account) await closeSignedOut(account.id)
      return pass(reply, answer)
    })

    app.register(async (owner) => {
      // To everyone else this page does not exist.
      owner.addHook('onRequest', async (request, reply) => {
        if ((await who(request))?.role !== 'owner') return refuse(reply, 404, 'unknown')
      })
      owner.get('/api/owner', async () => accounts.overview())
      owner.post<{ Params: { id: string }; Body: { verdict: 'upheld' | 'dismissed' } }>(
        '/api/owner/events/:id',
        {
          schema: {
            body: { type: 'object', required: ['verdict'], properties: { verdict: { enum: ['upheld', 'dismissed'] } } },
          },
        },
        async (request, reply) =>
          accounts.judge(request.params.id, request.body.verdict) ? reply.code(204).send() : refuse(reply, 404, 'unknown'),
      )
      owner.post<{ Params: { id: string }; Body: { blocked?: boolean; host?: boolean } }>(
        '/api/owner/accounts/:id',
        {
          schema: {
            body: { type: 'object', minProperties: 1, properties: { blocked: { type: 'boolean' }, host: { type: 'boolean' } } },
          },
        },
        async (request, reply) => {
          const { id } = request.params
          const { blocked, host } = request.body
          const by = (await who(request))?.id
          if (!by) return refuse(reply, 404, 'unknown')
          if (blocked !== undefined && !accounts.setBlocked(id, blocked, by)) return refuse(reply, 404, 'unknown')
          if (blocked) circles.expel(id)
          if (host !== undefined && !accounts.setHost(id, host)) return refuse(reply, 404, 'unknown')
          circles.roleChanged(id)
          return reply.code(204).send()
        },
      )
    })
  }

  // The one question that is not asked on anybody's behalf: it finds out whose cookie this is now.
  /** The address changes with the file, so nobody is shown an old one. */
  const film = () => {
    const file = mediaDir && statSync(join(mediaDir, 'about.mp4'), { throwIfNoEntry: false })
    return file ? `/media/about.mp4?v=${Math.floor(file.mtimeMs)}` : null
  }

  app.get('/api/me', async (request): Promise<MeResponse> => {
    const account = await whoseCookie(request.headers.cookie)
    return { account: (account && accounts?.mine(account.id)) ?? null, canSignIn: accounts?.canSignIn ?? false, google: accounts?.google ?? false, film: film() }
  })

  app.get('/api/circles/next', async () => ({ now: now(), circle: circles.next()?.info ?? null }))

  app.get('/api/circles', async (request) => ({ now: now(), circles: circles.list((await who(request))?.id ?? null) }))

  /** Whoever knows the id was given the link. */
  app.get<{ Params: { id: string } }>('/api/circles/:id', async (request, reply) => {
    const room = circles.get(request.params.id)
    if (!room || room.info.solo || room.phase === 'closed') return refuse(reply, 404, 'unknown')
    const circle = circles.seen(room, (await who(request))?.id ?? null)
    return { now: now(), circle, by: room.inviter }
  })

  app.post<{ Body: { startsAt: number; open: boolean } }>(
    '/api/circles',
    {
      schema: {
        body: {
          ...AGREEMENT,
          required: [...AGREEMENT.required, 'startsAt', 'open'],
          properties: { ...AGREEMENT.properties, startsAt: { type: 'integer' }, open: { type: 'boolean' } },
        },
      },
      preValidation: mayBook,
    },
    async (request, reply) => {
      const account = await who(request)
      if (!account) return refuse(reply, 401, 'sign-in')
      const name = nameIn(request)
      if (!name) return refuse(reply, 400, 'name')
      if (account.blocked) return refuse(reply, 403, 'blocked')
      const made = circles.make(account.id, name, request.body.startsAt, request.body.open)
      if (!('error' in made)) accounts?.called(account.id, name)
      return reply.code('error' in made ? MAKE_REFUSED[made.error] : 201).send(made)
    },
  )

  /** Back to a place this person already has, from this device or another. */
  app.post<{ Params: { id: string } }>('/api/circles/:id/enter', async (request, reply) => {
    const account = await who(request)
    if (!account) return refuse(reply, 401, 'sign-in')
    const key = circles.get(request.params.id)?.enter(account.id)
    return key ? reply.code(201).send({ key }) : refuse(reply, 404, 'unknown')
  })

  app.post<{ Params: { id: string } }>(
    '/api/circles/:id/bookings',
    {
      schema: { body: AGREEMENT },
      preValidation: mayBook,
    },
    async (request, reply) => {
      const account = await who(request)
      if (!account) return refuse(reply, 401, 'sign-in')
      const name = nameIn(request)
      if (!name) return refuse(reply, 400, 'name')
      if (account.blocked) return refuse(reply, 403, 'blocked')
      const room = circles.get(request.params.id)
      if (!room || room.info.solo || room.phase === 'closed' || room.phase === 'farewell') return refuse(reply, 410, 'over')
      if (room.isRemoved(account.id)) return refuse(reply, 403, 'removed')
      const key = room.book(name, account.id)
      if (key) accounts?.called(account.id, name)
      return key ? reply.code(201).send({ key }) : refuse(reply, 409, 'full')
    },
  )

  /** Trying it out alone needs no account: there is nobody to be careful of. */
  app.post(
    '/api/practice',
    {
      schema: { body: AGREEMENT },
      preValidation: async (request, reply) => {
        if (!allowBooking(request.ip)) return refuse(reply, 429, 'slow-down')
      },
    },
    async (request, reply) => {
      const name = nameIn(request)
      if (!name) return refuse(reply, 400, 'name')
      const room = circles.alone()
      const key = room?.book(name)
      return key ? reply.code(201).send({ circleId: room?.id, key }) : refuse(reply, 503, 'full')
    },
  )

  app.delete('/api/bookings', async (request, reply) => {
    const booking = store.findBooking(bearer(request) ?? '')
    if (!booking) return reply.code(404).send({ error: 'unknown' })
    if (isOut(booking)) return refuse(reply, 403, 'removed')
    if (booking.accountId !== null && booking.accountId !== (await who(request))?.id) return refuse(reply, 401, 'sign-in')
    const room = circles.get(booking.circleId)
    if (!room) return reply.code(410).send({ error: 'over' })
    return room.cancel(booking.personId) ? reply.code(204).send() : refuse(reply, 409, 'not-now')
  })

  app.post<{ Params: { id: string } }>('/api/circles/:id/voice-token', async (request, reply) => {
    const booking = store.findBooking(bearer(request) ?? '')
    if (booking?.circleId !== request.params.id) return reply.code(404).send({ error: 'unknown' })
    if (isOut(booking)) return refuse(reply, 403, 'removed')
    if (booking.accountId !== null && booking.accountId !== (await who(request))?.id) return refuse(reply, 401, 'sign-in')
    const voicePass = await circles.get(booking.circleId)?.voicePass(booking.personId)
    return voicePass ?? reply.code(409).send({ error: 'not-now' })
  })

  app.get<{ Params: { id: string } }>('/api/circles/:id/calendar.ics', async (request, reply) => {
    const circle = store.circle(request.params.id)
    const event = circle && calendarEvent(circle, `${request.protocol}://${request.host}/#c=${circle.id}`, now())
    if (!event) return reply.code(404).send({ error: 'unknown' })
    return reply
      .type('text/calendar; charset=utf-8')
      .header('content-disposition', 'attachment; filename="evening-circle.ics"')
      .send(event)
  })

  if (existsSync(DIST)) await app.register(fastifyStatic, { root: DIST })
  if (mediaDir) await app.register(fastifyStatic, { root: mediaDir, prefix: '/media/', decorateReply: false })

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

  /** The key to a place opens it only together with the account it belongs to. */
  const visitors = new Map<WebSocket, Visitor>()
  async function closeSignedOut(accountId: string): Promise<void> {
    for (const [ws, visitor] of visitors) {
      if (visitor.accountId !== accountId || (await whoseCookie(visitor.cookie))) continue
      visitor.gone = true
      ws.close(CLOSE.unknownKey)
    }
  }

  app.server.on('upgrade', async (request, socket, head) => {
    const drop = () => socket.destroy()
    socket.on('error', drop)
    const id = /^\/ws\/([\w-]+)$/.exec(request.url ?? '')?.[1]
    if (!id || !sameOrigin(request)) return drop()
    const { cookie } = request.headers
    let accountId: string | null
    try {
      accountId = (await whoseCookie(cookie))?.id ?? null
    } catch (error) {
      console.error('A connection could not be checked:', error)
      return drop()
    }
    if (socket.destroyed) return
    socket.off('error', drop)
    sockets.handleUpgrade(request, socket, head, (ws) => {
      alive.add(ws)
      ws.on('pong', () => alive.add(ws))
      ws.on('error', () => ws.terminate())
      serve(ws, id, { accountId, cookie, gone: false })
    })
  })

  function serve(ws: WebSocket, circleId: string, visitor: Visitor): void {
    visitors.set(ws, visitor)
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
      if (!message || visitor.gone) return
      try {
        receive(message)
      } catch (error) {
        // A full disk, for example. The circle goes on, and this person can try again.
        console.error('A message could not be handled:', error)
        connection.send({ type: 'error', code: 'failed' })
      }
    })
    const receive = (message: ClientMessage) => {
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
      if (isOut(booking)) return ws.close(CLOSE.removed)
      if (booking.accountId !== null && booking.accountId !== visitor.accountId) return ws.close(CLOSE.unknownKey)
      if (!room.join(booking.personId, connection, message.tab, message.returning)) return ws.close(CLOSE.circleOver)
      personId = booking.personId
    }
    ws.on('close', () => {
      visitors.delete(ws)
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

interface Visitor {
  accountId: string | null
  cookie: string | undefined
  /** Signed out while the page was open. */
  gone: boolean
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

function originOf(request: FastifyRequest): string {
  return `${request.protocol}://${request.host}`
}

/** Null when there is no name, or it isn't one. */
function nameIn(request: FastifyRequest): string | null {
  const name = cleanName((request.body as { name: string }).name)
  return name && name.length <= LIMITS.name && !hasLink(name) ? name : null
}

async function pass(reply: FastifyReply, answer: Response): Promise<FastifyReply> {
  for (const cookie of answer.headers.getSetCookie()) reply.header('set-cookie', cookie)
  return reply.code(answer.status).type('application/json').send(await answer.text())
}

/** Tells requests from our own pages from those of others. */
function ourOwn(publicUrl: string | null): (request: IncomingMessage) => boolean {
  const scheme = publicUrl && new URL(publicUrl).protocol
  return ({ headers: { origin, host } }) => {
    if (!origin) return true // Not a browser, so there is no foreign page to protect against.
    if (!URL.canParse(origin)) return false
    const from = new URL(origin)
    return from.host === host && (!scheme || from.protocol === scheme)
  }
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
    case 'quiet':
    case 'remove':
      return typeof m.personId === 'string' ? { type: m.type, personId: m.personId } : null
    case 'report':
      return typeof m.personId === 'string' && typeof m.note === 'string'
        ? { type: 'report', personId: m.personId, note: m.note }
        : null
    case 'light':
    case 'takeMic':
    case 'micOpen':
    case 'releaseMic':
      return { type: m.type }
    default:
      return null
  }
}
