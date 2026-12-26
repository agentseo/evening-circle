/** Says whether the mail server lets us in. Sends nothing and prints no values. */
import { createTransport } from 'nodemailer'
import { reasonOf } from '../src/server/mail.ts'

const { MAIL_USER: user = '', MAIL_PASSWORD: pass = '', OWNER_EMAIL: owner = '' } = process.env
const host = process.argv[2]
if (!host || !/^\S+@\S+$/.test(user) || !pass || !/^\S+@\S+$/.test(owner)) {
  console.error('Usage: check-mail <mail server>, with MAIL_USER and OWNER_EMAIL as full addresses and MAIL_PASSWORD')
  process.exit(1)
}
try {
  await createTransport({ host, port: 465, secure: true, auth: { user, pass }, connectionTimeout: 20_000 }).verify()
  console.log('Mail: the server lets us in')
} catch (error) {
  console.error('Mail refused:', reasonOf(error))
  process.exit(1)
}
