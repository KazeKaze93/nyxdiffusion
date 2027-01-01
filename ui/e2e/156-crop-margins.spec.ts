import { readFileSync } from 'node:fs'

import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

import { clearTray, open, ownSettings, settled, sheets } from './helpers'

/* Crop › With margins: even margins round the subject, its box moved by hand, a plain colour past the edge. */

const panel = (page: Page) => page.locator('aside')
const sized = (page: Page) => panel(page).locator('[data-frame-size]')
const size = async (page: Page) => ((await sized(page).getAttribute('data-frame-size')) ?? '').split(' × ').map(Number)
const field = (page: Page, name: string) => panel(page).getByRole('spinbutton', { name, exact: true }).or(panel(page).getByRole('textbox', { name, exact: true }))
const keep = (page: Page) => page.locator('header').getByRole('button', { name: 'Keep', exact: true })
const undo = (page: Page) => page.locator('header').getByRole('button', { name: 'Undo', exact: true })

/** A picture 800 × 600 in Crop, the finder answering with this box. */
async function cropping(page: Page, request: APIRequestContext, box: number[] | null, by = 'body', words: Record<string, string> = {}) {
  const { settings } = await (await request.get('/nyxdiffusion/options')).json()
  expect((await request.post('/nyxdiffusion/sheet', { data: { request: { ...settings, prompt: 'a cup on a table', count: 1, width: 800, height: 600, cards: [], refs: [] } } })).ok()).toBe(true)
  await settled(request)
  const { id } = (await sheets(request))[0].pictures[0]
  expect((await request.post('/nyxdiffusion/mark', { data: { id, picked: true } })).ok()).toBe(true)
  const asked: string[] = []
  if (box)
    await page.route('**/nyxdiffusion/frame/subject', (route) => {
      asked.push(route.request().postDataJSON().source)
      return route.fulfill({ json: { box, by } })
    })
  await page.addInitScript(`sessionStorage.setItem('nyxdiffusion.begun', '1'); window.localStorage.setItem('nyxdiffusion.station', JSON.stringify({ station: 'fix', fixing: '${id}' }))`)
  if (words.Crop) await page.goto('/nyxdiffusion/ui')
  else await open(page)
  await page.getByRole('group', { name: words['Tool of the Fix station'] ?? 'Tool of the Fix station' }).getByRole('button', { name: words.Crop ?? 'Crop', exact: true }).click()
  await expect(sized(page)).toHaveAttribute('data-frame-size', '800 × 600')
  return { id, asked }
}
const margins = (page: Page) => panel(page).getByRole('radio', { name: 'With margins' }).click()
const fit = (page: Page) => panel(page).getByRole('button', { name: 'Fit the subject' }).click()
async function margin(page: Page, to: number) {
  const slider = panel(page).getByRole('group', { name: 'Margins round the subject' }).getByRole('slider')
  await slider.focus()
  await page.keyboard.press('Home')
  for (let step = 0; step < to; step += 1) await page.keyboard.press('ArrowRight')
}

test('[FIX-096] even margins round the subject: the crop follows the margin, the shape and the box moved by hand', async ({ page, request }) => {
  // 200 × 300 in the middle: 300..500 by 150..450.
  const { id, asked } = await cropping(page, request, [0.375, 0.25, 0.625, 0.75])
  // Choosing the way alone changes nothing and asks nothing.
  await margins(page)
  await expect(keep(page)).toBeDisabled()
  expect(asked).toEqual([])
  await fit(page)
  // 10 % of 300 on each side.
  await expect(sized(page)).toHaveAttribute('data-frame-size', '260 × 360')
  expect(asked).toEqual([id])
  await expect(panel(page).getByRole('status')).toContainText('The body detector found the subject.')
  await margin(page, 20)
  await expect(sized(page)).toHaveAttribute('data-frame-size', '320 × 420')
  await panel(page).getByRole('radio', { name: '1:1' }).click()
  await expect(sized(page)).toHaveAttribute('data-frame-size', '420 × 420')
  await panel(page).getByRole('radio', { name: 'Free' }).click()
  await expect(sized(page)).toHaveAttribute('data-frame-size', '320 × 420')
  // The box pulled by its right side: the crop grows with it, and it says by hand.
  const handle = (await page.locator('[data-subject-handle="e"]').boundingBox())!
  const before = (await page.locator('[data-subject]').boundingBox())!
  await page.mouse.move(handle.x + 6, handle.y + 6)
  await page.mouse.down()
  await page.mouse.move(handle.x + 6 + before.width / 4, handle.y + 6, { steps: 5 })
  await page.mouse.up()
  const [wide, high] = await size(page)
  expect(Math.abs(wide - 370)).toBeLessThanOrEqual(4)
  expect(high).toBe(420)
  await expect(panel(page).getByRole('status')).toContainText('The box of the subject was set by hand.')
  // One step back takes the whole pull back, the box with it.
  await undo(page).click()
  await expect(sized(page)).toHaveAttribute('data-frame-size', '320 × 420')
  await expect(panel(page).getByRole('status')).toContainText('The body detector found the subject.')
  // By its name the whole box moves, and the crop as far.
  const name = (await page.locator('[data-subject-move]').boundingBox())!
  const left = Number(await field(page, 'X').inputValue())
  await page.mouse.move(name.x + 5, name.y + 5)
  await page.mouse.down()
  await page.mouse.move(name.x + 5 - before.width / 4, name.y + 5, { steps: 5 })
  await page.mouse.up()
  expect(Math.abs(Number(await field(page, 'X').inputValue()) - (left - 50))).toBeLessThanOrEqual(4)
  await expect(sized(page)).toHaveAttribute('data-frame-size', '320 × 420')
  // Turned a quarter, the subject turns with the picture; no second question to the finder.
  await undo(page).click()
  await panel(page).getByRole('button', { name: 'Rotate right' }).click()
  await expect(sized(page)).toHaveAttribute('data-frame-size', '420 × 320')
  expect(asked).toEqual([id])
})

test('[FIX-097] at the edge of the picture: stopped there, or a colour past it that the kept version has', async ({ page, request }) => {
  // 200 × 300 in the top left corner.
  const { id } = await cropping(page, request, [0, 0, 0.25, 0.5], 'figure')
  await margins(page)
  await fit(page)
  await expect(sized(page)).toHaveAttribute('data-frame-size', '230 × 330')
  await expect(page.locator('[data-fill]')).toHaveCount(0)
  await panel(page).getByRole('radio', { name: 'Plain colour' }).click()
  await expect(sized(page)).toHaveAttribute('data-frame-size', '260 × 360')
  await expect(field(page, 'X')).toHaveValue('-30')
  await panel(page).getByLabel('The colour of the margins').fill('#0a141e')
  await expect(page.locator('[data-fill]')).toHaveCSS('background-color', 'rgb(10, 20, 30)')
  // All of the crop is in sight, the part past the picture too.
  const canvas = (await page.locator('[data-canvas]').boundingBox())!
  const crop = (await page.getByRole('group', { name: 'The crop', exact: true }).boundingBox())!
  expect(crop.x).toBeGreaterThanOrEqual(canvas.x)
  expect(crop.y).toBeGreaterThanOrEqual(canvas.y)
  await keep(page).click()
  await expect.poll(async () => (await (await request.get('/nyxdiffusion/library')).json()).tray.find((one: { id: string }) => one.id === id)?.final ?? '').not.toBe('')
  const final = (await (await request.get('/nyxdiffusion/library')).json()).tray.find((one: { id: string }) => one.id === id).final
  const seen = await page.evaluate(async (made) => {
    const image = new Image()
    image.src = `/nyxdiffusion/image/${made}/full`
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = image.naturalWidth
    canvas.height = image.naturalHeight
    const context = canvas.getContext('2d')!
    context.drawImage(image, 0, 0)
    return { size: [canvas.width, canvas.height], corner: [...context.getImageData(3, 3, 1, 1).data], inside: [...context.getImageData(40, 40, 1, 1).data] }
  }, final)
  expect(seen.size).toEqual([260, 360])
  expect(seen.corner).toEqual([10, 20, 30, 255])
  expect(seen.inside).not.toEqual([10, 20, 30, 255])
  // The next picture begins with the margins last set.
  await expect(panel(page).getByRole('radio', { name: 'With margins' })).toHaveAttribute('aria-checked', 'true')
  // As large as fits again: nothing past the picture stays.
  await fit(page)
  await expect(page.locator('[data-fill]')).toHaveCount(1)
  await panel(page).getByRole('radio', { name: 'As large as fits' }).click()
  await expect(page.locator('[data-fill], [data-subject]')).toHaveCount(0)
  const [wide, high] = await size(page)
  expect(wide).toBeLessThanOrEqual(260)
  expect(high).toBeLessThanOrEqual(360)
})

test('[FIX-098] no detector: the box is round what stands out, and that is said; straightened there and back it is the same', async ({ page, request }) => {
  await cropping(page, request, null)
  await margins(page)
  await fit(page)
  await expect(panel(page).getByRole('status')).toContainText('No detector found a subject: the box is round what stands out.')
  await expect(page.locator('[data-subject]')).toBeVisible()
  const before = await size(page)
  const slider = panel(page).getByRole('slider').first()
  await slider.focus()
  for (let step = 0; step < 30; step += 1) await page.keyboard.press('ArrowRight')
  await expect(panel(page)).toContainText('+3.0°')
  await panel(page).getByRole('button', { name: 'Back to level' }).click()
  expect(await size(page)).toEqual(before)
  await panel(page).getByRole('button', { name: 'Whole picture' }).click()
  await expect(page.locator('[data-subject]')).toHaveCount(0)
  await expect(sized(page)).toHaveAttribute('data-frame-size', '800 × 600')
})

for (const language of ['ru', 'zh-CN'])
  test(`[FIX-099] the margins of Crop in ${language} at 960 × 520: no word of them is cut`, async ({ page, request }) => {
    const words = JSON.parse(readFileSync(`../nyxdiffusion/locales/${language}.json`, 'utf-8')).strings as Record<string, string>
    await page.setViewportSize({ width: 960, height: 520 })
    await ownSettings(page)
    await page.addInitScript((to) => {
      localStorage.setItem('nyxdiffusion.language', to)
      localStorage.setItem('nyxdiffusion.cropMargins', JSON.stringify({ on: true, margin: 12, past: 'fill', colour: '#ffffff' }))
    }, language)
    await cropping(page, request, [0, 0, 0.25, 0.5], 'saliency', words)
    await panel(page).getByRole('button', { name: words['Fit the subject'] }).click()
    await expect(panel(page).getByRole('status')).toContainText(words['No detector found a subject: the box is round what stands out.'])
    const cut = await panel(page).evaluate((aside) =>
      [...aside.querySelectorAll('[role="radio"], button, [data-row-name], p, label')].filter((one) => one.clientWidth && one.scrollWidth > one.clientWidth + 1).map((one) => one.textContent))
    expect(cut).toEqual([])
    expect(await panel(page).evaluate((aside) => aside.scrollWidth <= aside.clientWidth + 1)).toBe(true)
  })

test.afterAll(({ request }) => clearTray(request))
