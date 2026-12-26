/** The way in for every scenario: a real sign-in, with the code read from the letter that would have been sent. */
import assert from 'node:assert/strict'
import type { Page } from 'playwright'
import { Accounts } from '../../src/server/accounts.ts'

export const OWNER = 'owner@example.test'
export const addressOf = (name: string) => `${name.toLowerCase()}@example.test`

const codes = new Map<string, string>()

export const openAccounts = () =>
  Accounts.open({
    path: ':memory:',
    secret: 'only for the scenarios, never for a server',
    ownerEmail: OWNER,
    mail: async ({ to, text }) => {
      const code = /\b\d{6}\b/.exec(text)?.[0]
      if (code) codes.set(to, code)
    },
  })

export async function signIn(page: Page, email: string): Promise<void> {
  await page.getByLabel('Your email address').fill(email)
  await page.getByRole('button', { name: 'Email me a code' }).click()
  const field = page.getByLabel('Code from the email')
  await field.waitFor()
  const code = codes.get(email)
  assert.ok(code, `a code was mailed to ${email}`)
  await field.fill(code)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
}

const agreeButton = (page: Page) => page.getByRole('button', { name: 'I agree, count me in' })

/** Signs in if needed. The name and the age are asked for only the first time. */
export async function agreeAs(page: Page, name: string, email = addressOf(name)): Promise<void> {
  await toAgreement(page, email)
  const field = page.getByLabel('Your name')
  if (await field.isVisible()) {
    await field.fill(name)
    await page.getByLabel('I am 18 or older').check()
  } else await page.getByText(`You come in as ${name}.`).waitFor()
  await agreeButton(page).click()
}

async function toAgreement(page: Page, email: string): Promise<void> {
  const address = page.getByLabel('Your email address')
  await address.or(agreeButton(page)).first().waitFor()
  if (await address.isVisible()) await signIn(page, email)
  await agreeButton(page).waitFor()
}

/** From the front page to the agreement, signing in on the way if this browser hasn't yet. */
export async function join(page: Page, email: string): Promise<void> {
  await page.getByRole('button', { name: 'Join the circle' }).click()
  await toAgreement(page, email)
}
