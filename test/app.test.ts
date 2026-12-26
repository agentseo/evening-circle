import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import { after, before, test } from 'node:test'
import type { FastifyInstance } from 'fastify'
import { WebSocket } from 'ws'
import { Accounts } from '../src/server/accounts.ts'
import { createApp } from '../src/server/app.ts'
import { Store } from '../src/server/store.ts'
import { CLOSE, type ServerMessage } from '../src/shared/protocol.ts'
import { signIn, testAccounts } from './sign-in.ts'

let app: FastifyInstance
let base: string
let circleId: string
let accounts: Accounts
let cookie: string

before(async () => {
  accounts = await testAccounts()
  app = await createApp({ store: new Store(':memory:'), eveningAt: Date.now() + 60_000, accounts })
  await app.listen({ host: '127.0.0.1', port: 0 })
  base = `127.0.0.1:${(app.server.address() as AddressInfo).port}`
  const next = (await (await fetch(`http://${base}/api/circles/next`)).json()) as { circle: { id: string } }
  circleId = next.circle.id
  cookie = await signIn(`http://${base}`, 'ana@example.org')
})
after(() => app.close())

const book = (body: unknown) =>
  fetch(`http://${base}/api/circles/${circleId}/bookings`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify(body),
  })

function connect(key: string, headers: Record<string, string> = { cookie }) {
  const ws = new WebSocket(`ws://${base}/ws/${circleId}`, { headers })
  ws.on('open', () => ws.send(JSON.stringify({ type: 'join', key, tab: 'tab-1', returning: false })))
  return ws
}
const firstMessage = (ws: WebSocket) =>
  new Promise<ServerMessage>((resolve) => ws.once('message', (data) => resolve(JSON.parse(String(data)))))
const closeCode = (ws: WebSocket) => new Promise<number>((resolve) => ws.once('close', resolve))

test('nobody gets in without agreeing and being an adult', async () => {
  assert.equal((await book({ name: 'Ana', adult: true })).status, 400)
  assert.equal((await book({ name: 'Ana', adult: true, agreed: false })).status, 400)
  assert.equal((await book({ name: 'Ana', adult: false, agreed: true })).status, 400)
  assert.equal((await book({ name: '  ', adult: true, agreed: true })).status, 400)
})

test('a booked person enters the room, and a stranger does not', async () => {
  const response = await book({ name: ' Ana  Maria ', adult: true, agreed: true })
  assert.equal(response.status, 201)
  const { key } = (await response.json()) as { key: string }

  const ws = connect(key)
  const state = await firstMessage(ws)
  assert.equal(state.type, 'state')
  assert.ok(state.type === 'state' && state.people.some((p) => p.name === 'Ana Maria'))
  assert.ok(!JSON.stringify(state).includes(key))
  ws.close()

  assert.equal(await closeCode(connect('not-a-key')), CLOSE.unknownKey)
})

test('a page from another site cannot open the room', async () => {
  const ws = connect('any', { origin: 'https://evil.example' })
  await new Promise((resolve) => ws.once('error', resolve))
})

test('a cancelled booking stops working', async () => {
  const { key } = (await (await book({ name: 'Bo', adult: true, agreed: true })).json()) as { key: string }
  const cancel = () =>
    fetch(`http://${base}/api/bookings`, { method: 'DELETE', headers: { cookie, authorization: `Bearer ${key}` } })
  assert.equal((await cancel()).status, 204)
  assert.equal((await cancel()).status, 404)
  assert.equal(await closeCode(connect(key)), CLOSE.unknownKey)
})
