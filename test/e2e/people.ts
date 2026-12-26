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

/** From the front page to the agreement, signing in on the way if this browser hasn't yet. */
export async function join(page: Page, email: string): Promise<void> {
  await page.getByRole('button', { name: 'Join the circle' }).click()
  const address = page.getByLabel('Your email address')
  const name = page.getByLabel('Your name')
  await address.or(name).first().waitFor()
  if (await address.isVisible()) await signIn(page, email)
  await name.waitFor()
}
