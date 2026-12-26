import { createTransport } from 'nodemailer'

export interface Letter {
  to: string
  subject: string
  text: string
}
export type Mail = (letter: Letter) => Promise<void>

export interface MailSettings {
  host: string
  user: string
  password: string
}

export function createMail({ host, user, password }: MailSettings): Mail {
  const transport = createTransport({
    host,
    port: 465,
    secure: true,
    auth: { user, pass: password },
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
  })
  return async (letter) => {
    await transport.sendMail({ from: { name: 'Evening Circle', address: user }, ...letter })
  }
}

/** Mail errors can quote the address and the whole letter. Only the reason is safe to log. */
export function reasonOf(error: unknown): string {
  const { code } = (error ?? {}) as { code?: unknown }
  return typeof code === 'string' ? code : 'unknown'
}
