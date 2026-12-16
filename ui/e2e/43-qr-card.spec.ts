import { expect, test } from '@playwright/test'

import { goTo, open } from './helpers'

// ROADMAP 369: a QR code made into a reference card for a QR guide; the server refuses empty and
// over-long text.
test('A QR code: typed, made into a card, refused when empty or too long', async ({ page, request }) => {
  const empty = await request.post('/nyxdiffusion/references/qr', { data: { text: '   ' } })
  expect([empty.status(), (await empty.json()).error]).toEqual([400, 'Write what the QR code should say.'])
  const long = await request.post('/nyxdiffusion/references/qr', { data: { text: 'ж'.repeat(1000) } })
  expect(long.status()).toBe(400)

  await open(page)
  await goTo(page, 'Compose')
  await page.getByRole('navigation', { name: 'Packs of cards' }).getByRole('button', { name: /^Reference pictures/ }).click()
  await page.getByRole('button', { name: 'A QR code', exact: true }).click()
  const text = page.getByLabel('What the code says: a link or a few words')
  const make = page.getByRole('button', { name: 'Make the card' })
  await expect(make).toBeDisabled()
  // Cancel puts the tile back.
  await page.getByRole('button', { name: 'Cancel' }).click()
  await expect(text).toHaveCount(0)
  await page.getByRole('button', { name: 'A QR code', exact: true }).click()
  await text.fill('https://example.com/a-qr-test')
  await make.click()
  await expect(text).toHaveCount(0)
  const card = page.getByRole('button', { name: /^QR https:\/\/example\.com\/a-qr-test: / })
  await expect(card).toBeVisible()
  // The card is the code: 768 pixels square, a grey border.
  const { cards } = await (await request.get('/nyxdiffusion/references')).json()
  const made = cards.find((one: { name: string }) => one.name === 'QR https://example.com/a-qr-test')
  expect([made.width, made.height]).toEqual([768, 768])
})
