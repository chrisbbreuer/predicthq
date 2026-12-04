// Signup spam reached a sibling Stacks app: names like "Rekor 70.000 TL bonus!
// https://bit.ly/..." registered against victims' addresses. Social sign-up
// here takes the provider's name (Apple's arrives unsigned in the callback
// body), so a link in it falls back to the address instead.
import { describe, expect, it } from 'bun:test'
import { nameContainsLink } from '../../app/Support/signup-guard'

const spamNames = [
  '💰Rekor 70.000 TL bonus! Ucretsiz hesabini ac ve parayi aninda katla! https://bit.ly/4gqgm1l 💰',
  'Free bonus at www.example-casino.ru',
  'claim example.ru/bonus',
]
const realNames = ['Ada Lovelace', 'J.R.R. Tolkien', 'Mary-Jane O\'Neil', 'Zoë Saldaña', 'Glenn Michael Torregosa']

describe('signup guard', () => {
  it('spots a link in a name and leaves real names alone', () => {
    for (const name of spamNames) expect(nameContainsLink(name)).toBe(true)
    for (const name of realNames) expect(nameContainsLink(name)).toBe(false)
  })

  it('keeps a linked name out of a new social account', async () => {
    const callback = await Bun.file(`${import.meta.dir}/../../app/Actions/Auth/SocialCallback.ts`).text()
    const checked = callback.indexOf('nameContainsLink(offeredName)')
    expect(checked).toBeGreaterThan(-1)
    expect(checked).toBeLessThan(callback.indexOf('INSERT INTO users'))
  })
})
