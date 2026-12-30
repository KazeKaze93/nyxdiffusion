import { expect, test, type Page } from '@playwright/test'

import { current, open, settled, sheets } from './helpers'

// Colour in Fix, a black and white photo coloured by a model (the fake host's tones
// it brown). The preview coloured, the strength mixing it with the photo, Keep making a version.
const panel = (page: Page) => page.locator('aside')

const meanColour = (page: Page) =>
  page.evaluate(`(async () => {
    const image = document.querySelector('img[alt="The picture coloured"]')
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = image.naturalWidth
    canvas.height = image.naturalHeight
    const context = canvas.getContext('2d')
    context.drawImage(image, 0, 0)
    const data = context.getImageData(0, 0, canvas.width, canvas.height).data
    let red = 0, blue = 0
    for (let index = 0; index < data.length; index += 4) { red += data[index]; blue += data[index + 2] }
    return (red - blue) / (data.length / 4)
  })()`) as Promise<number>

test('Colour: coloured, mixed by the strength, refused settings, kept', async ({ page, request }) => {
  const { settings, colour_models } = await (await request.get('/nyxdiffusion/options')).json()
  expect(colour_models).toEqual(['ddcolor_fake.pth'])
  const answer = await request.post('/nyxdiffusion/sheet', {
    data: { request: { ...settings, prompt: 'an old street', count: 1, width: 512, height: 512, seed: 7, cards: [], refs: [] } },
  })
  expect(answer.ok()).toBe(true)
  await settled(request)
  const picture = (await sheets(request))[0].pictures[0]
  expect((await request.post('/nyxdiffusion/mark', { data: { id: picture.id, picked: true } })).ok()).toBe(true)
  await page.addInitScript(`sessionStorage.setItem('nyxdiffusion.begun', '1'); window.localStorage.setItem('nyxdiffusion.station', JSON.stringify({ station: 'fix', fixing: '${picture.id}' }))`)
  await open(page)
  await expect(current(page)).toHaveText('Fix')
  await page.getByRole('group', { name: 'Tool of the Fix station' }).getByRole('button', { name: 'Colorize', exact: true }).click()
  // Thirteen tools are wider than a 1280 window: the row scrolls, the page is not pushed aside,
  // and the tool in use is in sight.
  await page.setViewportSize({ width: 1280, height: 800 })
  expect(await page.evaluate('document.documentElement.scrollWidth <= window.innerWidth && window.scrollX === 0')).toBe(true)
  await expect(page.locator('header')).toBeInViewport()
  const pressed = page.getByRole('group', { name: 'Tool of the Fix station' }).getByRole('button', { name: 'Colorize', exact: true })
  await expect(pressed).toBeInViewport()
  await expect(page.locator('header').getByRole('button', { name: 'Close', exact: true })).toBeInViewport()
  await page.setViewportSize({ width: 1600, height: 1000 })

  // One model: no list to choose from. The preview is the fake model's brown (red well over blue).
  await expect(panel(page).getByRole('combobox')).toHaveCount(0)
  await expect(page.getByRole('img', { name: 'The picture coloured' })).toBeVisible()
  await expect.poll(() => meanColour(page), { timeout: 30_000 }).toBeGreaterThan(30)
  await expect(panel(page)).toContainText('100%')

  // Strength 0: the photo as it was (the fake picture's own colours, not the brown).
  const strength = panel(page).getByRole('slider')
  await strength.focus()
  await page.keyboard.press('Home')
  await expect(panel(page)).toContainText('0%')
  const brown = await (async () => {
    await page.keyboard.press('End')
    await expect(panel(page)).toContainText('150%')
    await expect.poll(() => meanColour(page), { timeout: 30_000 }).toBeGreaterThan(45)
    return meanColour(page)
  })()
  expect(brown).toBeGreaterThan(45)

  // The server refuses settings the page would not send.
  const refused = await request.post('/nyxdiffusion/colour/preview', { data: { id: picture.id, source: picture.id, colour: { strength: 2 } } })
  expect([refused.status(), (await refused.json()).error]).toEqual([400, 'The strength of the colours is from 0 to 1.5.'])
  const unknown = await request.post('/nyxdiffusion/colour/keep', { data: { id: picture.id, source: picture.id, colour: { model: 'other.pth' } } })
  expect([unknown.status(), (await unknown.json()).error]).toEqual([400, 'There is no such colouring model.'])

  // Kept: a new version, with what made it.
  await page.locator('header').getByRole('button', { name: 'Keep', exact: true }).click()
  await expect(page.getByText('Kept.', { exact: true })).toBeVisible()
  const { versions } = await (await request.get(`/nyxdiffusion/picture/versions?id=${picture.id}`)).json()
  const made = versions[versions.length - 1]
  expect([made.made, made.tool, made.width, made.height]).toEqual(['fixed', 'colour', 512, 512])
})
