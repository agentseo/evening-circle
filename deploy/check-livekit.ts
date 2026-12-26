/** Says whether the LiveKit keys work. Prints no values. */
import { RoomServiceClient } from 'livekit-server-sdk'

const { LIVEKIT_URL: url = '', LIVEKIT_API_KEY: key = '', LIVEKIT_API_SECRET: secret = '' } = process.env
if (!/^wss:\/\/\S+$/.test(url)) {
  console.error('LIVEKIT_URL must start with wss://')
  process.exit(1)
}
try {
  await new RoomServiceClient(url.replace(/^ws/, 'http'), key, secret, { requestTimeout: 10 }).listRooms()
  console.log('LiveKit: the keys work')
} catch (error) {
  console.error('LiveKit refused:', (error as { code?: string }).code ?? (error as Error).message)
  process.exit(1)
}
