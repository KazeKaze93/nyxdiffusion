import { expect, test, type Page } from '@playwright/test'

import { current, open, settled, sheets } from './helpers'

// Pixel art in Fix. The preview at its small size drawn large, the size shown as the
// settings change, settings refused by the server, the palettes, and Keep making a new version.
test.describe.configure({ mode: 'serial' })

const panel = (page: Page) => page.locator('aside')
const sized = (page: Page) => panel(page).locator('[data-pixel-size]')
type Natural = { naturalWidth: number; naturalHeight: number }

test('Pixel art: sized, palettes, refused settings, kept small', async ({ page, request }) => {
  const { settings } = await (await request.get('/nyxdiffusion/options')).json()
  const answer = await request.post('/nyxdiffusion/sheet', {
    data: { request: { ...settings, prompt: 'a castle on a hill', count: 1, width: 512, height: 768, cards: [], refs: [] } },
  })
  expect(answer.ok()).toBe(true)
  await settled(request)
  const picture = (await sheets(request))[0].pictures[0]
  expect((await request.post('/nyxdiffusion/mark', { data: { id: picture.id, picked: true } })).ok()).toBe(true)
  await page.addInitScript(`sessionStorage.setItem('nyxdiffusion.begun', '1'); window.localStorage.setItem('nyxdiffusion.station', JSON.stringify({ station: 'fix', fixing: '${picture.id}' }))`)
  await open(page)
  await expect(current(page)).toHaveText('Fix')
  await page.getByRole('group', { name: 'Tool of the Fix station' }).getByRole('button', { name: 'Pixel art', exact: true }).click()

  // Blocks of 8: 64 × 96 large pixels, kept at the picture's size.
  await expect(sized(page)).toHaveAttribute('data-pixel-size', '512 × 768')
  const shown = page.getByRole('img', { name: 'The picture as pixel art' })
  await expect(shown).toBeVisible()
  // `\` held: the picture as it was, at the same scale; let go, the pixel art again.
  await page.keyboard.down('\\')
  await expect(page.getByRole('img', { name: 'The picture as it was' })).toBeVisible()
  await expect(shown).toHaveCount(0)
  await page.keyboard.up('\\')
  await expect(shown).toBeVisible()
  await expect(page.getByRole('button', { name: /^Original/ })).toHaveAttribute('title', 'Hold to see the original, or hold the \\ key')
  expect(await shown.evaluate((image) => [(image as unknown as Natural).naturalWidth, (image as unknown as Natural).naturalHeight])).toEqual([64, 96])

  // One pixel each: the small picture's size.
  await panel(page).getByRole('radio', { name: 'One pixel each' }).click()
  await expect(sized(page)).toHaveAttribute('data-pixel-size', '64 × 96')

  // Larger blocks: fewer pixels; past 64 the picture would be under 8 wide, and is refused.
  const block = panel(page).getByRole('slider').nth(0)
  await block.focus()
  for (let step = 0; step < 2; step++) await page.keyboard.press('ArrowRight')
  await expect(panel(page)).toContainText('10 px')
  await expect(sized(page)).toHaveAttribute('data-pixel-size', '51 × 76')
  await expect.poll(() => shown.evaluate((image) => (image as unknown as Natural).naturalWidth), { timeout: 30_000 }).toBe(51)
  await page.keyboard.press('End')
  await expect(panel(page)).toContainText('32 px')
  await expect(sized(page)).toHaveAttribute('data-pixel-size', '16 × 24')
  // The server refuses settings the page would not send.
  const refused = await request.post('/nyxdiffusion/pixel/preview', { data: { id: picture.id, source: picture.id, pixel: { block: 65 } } })
  expect(refused.status()).toBe(400)
  expect((await refused.json()).error).toBe('A block is from 1 to 64 pixels.')
  const coarse = await request.post('/nyxdiffusion/pixel/preview', { data: { id: picture.id, source: picture.id, pixel: { block: 64 } } })
  expect(coarse.status()).toBe(200)
  const wrong = await request.post('/nyxdiffusion/pixel/keep', { data: { id: picture.id, source: picture.id, pixel: { palette: 'nes' } } })
  expect((await wrong.json()).error).toBe('Pixel art does not support that palette.')

  // A fixed palette hides the count of colours; Its own brings it back.
  await expect(panel(page).getByText('How many colours')).toBeVisible()
  await panel(page).getByRole('radio', { name: 'Game Boy' }).click()
  await expect(panel(page).getByText('How many colours')).toHaveCount(0)
  await panel(page).getByRole('radio', { name: 'Greys' }).click()
  await expect(panel(page).getByText('How many colours')).toBeVisible()
  await panel(page).getByRole('radio', { name: 'Game Boy' }).click()

  // The Game Boy's four greens are all the preview has.
  // The preview before it was 16 wide too: waited for by its colours, not by its size.
  const greens = new Set(['15,56,15', '48,98,48', '139,172,15', '155,188,15'])
  const seen = async () => (await page.evaluate(`(async () => {
    const image = document.querySelector('img[alt="The picture as pixel art"]')
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = image.naturalWidth
    canvas.height = image.naturalHeight
    const context = canvas.getContext('2d')
    context.drawImage(image, 0, 0)
    const data = context.getImageData(0, 0, canvas.width, canvas.height).data
    const seen = new Set()
    for (let index = 0; index < data.length; index += 4) seen.add(data[index] + ',' + data[index + 1] + ',' + data[index + 2])
    return [...seen]
  })()`)) as string[]
  await expect.poll(async () => (await seen()).filter((colour) => !greens.has(colour))).toEqual([])
  expect((await seen()).length).toBeGreaterThan(1)

  // Kept: a new version at the size shown, with what made it.
  await page.locator('header').getByRole('button', { name: 'Keep', exact: true }).click()
  await expect(page.getByText('Kept.', { exact: true })).toBeVisible()
  const { versions } = await (await request.get(`/nyxdiffusion/picture/versions?id=${picture.id}`)).json()
  const made = versions[versions.length - 1]
  expect([made.made, made.tool, made.width, made.height]).toEqual(['fixed', 'pixel', 16, 24])
})
