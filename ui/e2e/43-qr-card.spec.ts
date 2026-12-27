import { expect, test } from '@playwright/test'

import { goTo, makeSheet, open, results, sheets } from './helpers'

// a QR code made into a reference card for a QR guide; the server refuses empty and
// over-long text.
test('A QR code: typed, made into a card, refused when empty or too long', async ({ page, request }) => {
  const empty = await request.post('/nyxdiffusion/references/qr', { data: { text: '   ' } })
  expect([empty.status(), (await empty.json()).error]).toEqual([400, 'Write what the QR code should say.'])
  const long = await request.post('/nyxdiffusion/references/qr', { data: { text: 'ж'.repeat(1000) } })
  expect(long.status()).toBe(400)

  await open(page)
  await goTo(page, 'Generate')
  await page.getByRole('navigation', { name: 'Style packs' }).getByRole('button', { name: /^Reference images/ }).click()
  await page.getByRole('button', { name: 'A QR code', exact: true }).click()
  const text = page.getByLabel('What the code says: a link or a few words')
  const make = page.getByRole('button', { name: 'Make the QR code' })
  await expect(make).toBeDisabled()
  // Cancel puts the form away.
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

// The picture says whether its code reads, on its tile and in `How it was made`, and is asked again.
test('A picture drawn round a QR code says whether the code reads, and is checked again', async ({ page, request }) => {
  await makeSheet(request, 'a quiet garden', 1)
  const id = (await sheets(request))[0].pictures[0].id
  // The fake host has no QR ControlNet: its picture is told to be of one, in the library and among its versions.
  const guide = { ref: 'gone', type: 'qr', preprocessor: 'none', model: 'qr-xl', weight: 1.1, start: 0, end: 1, mode: 'balanced' }
  await page.route(/nyxdiffusion\/(library|mark|picture\/versions\?.*)$/, async (route) => {
    const answer = await (await route.fetch()).text()
    await route.fulfill({ contentType: 'application/json', body: answer.replaceAll('"params":{', `"params":{"controls":${JSON.stringify([guide])},`) })
  })
  let text: string | null = null
  let broken = false
  const asked: string[] = []
  await page.route('**/nyxdiffusion/picture/qr?*', (route) => {
    asked.push(new URL(route.request().url()).searchParams.get('id') ?? '')
    return route.fulfill(broken ? { status: 500, json: { error: 'The engine is busy.' } } : { json: { text, drawn: true } })
  })
  await open(page)
  await results(page)
  const tile = page.getByRole('main').locator('.tile-box').first()
  await expect(tile.locator('[data-control]')).toContainText('does not read')
  await tile.locator('[data-tile]').dblclick()
  await page.getByRole('dialog', { name: 'Picture, large' }).getByRole('button', { name: 'How it was made' }).click()
  const said = page.locator('[data-qr]')
  await expect(said).toContainText('The QR code does not read. A higher weight draws it more plainly.')
  // [UI-097] A check that failed is said, not waited for.
  broken = true
  await said.getByRole('button', { name: 'Check again' }).click()
  await expect(said).toContainText('The QR code could not be checked.')
  broken = false
  text = 'https://example.com/a-garden'
  await said.getByRole('button', { name: 'Check again' }).click()
  await expect(said).toContainText('The QR code reads: https://example.com/a-garden')
  // Once for the tile and what is told of it, once more each time it is asked again.
  expect(asked.filter((one) => one === id)).toHaveLength(3)
})
