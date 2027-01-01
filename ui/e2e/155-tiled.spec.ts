import { crc32, deflateSync } from 'node:zlib'

import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

import { clearTray, makeSheet, open, results, settled, sheets } from './helpers'

/* The large view lays a picture 3 × 3: a line between two tiles is in the picture, never made by the page. */

/** A PNG of one colour a pixel. */
function png(width: number, height: number, at: (x: number, y: number) => [number, number, number]) {
  const rows: Buffer[] = []
  for (let y = 0; y < height; y += 1) {
    const row = Buffer.alloc(1 + width * 3)
    for (let x = 0; x < width; x += 1) row.set(at(x, y), 1 + x * 3)
    rows.push(row)
  }
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
    const out = Buffer.alloc(8 + data.length + 4)
    out.writeUInt32BE(data.length, 0)
    body.copy(out, 4)
    out.writeUInt32BE(crc32(body), 8 + data.length)
    return out
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(width, 0)
  head.writeUInt32BE(height, 4)
  head.set([8, 2, 0, 0, 0], 8)
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))])
}
const WIDE = 701
const TALL = 503
const wave = (at: number, of: number) => Math.round(128 + 60 * Math.sin((2 * Math.PI * at) / of))
/** Its edges meet: both waves go round whole. */
const MEETS = png(WIDE, TALL, (x, y) => [wave(x, WIDE), wave(y, TALL), 120])
/** Its edges do not: it grows lighter from left to right. */
const TORN = png(WIDE, TALL, (x, y) => [Math.round((x / WIDE) * 255), wave(y, TALL), 120])

const large = (page: Page) => page.getByRole('dialog', { name: 'Picture, large' })
const tiles = (page: Page) => large(page).locator('canvas[data-tiled]')
async function opened(page: Page, request: APIRequestContext, picture: Buffer) {
  await makeSheet(request, 'a tile of waves', 2)
  const [one, two] = (await sheets(request))[0].pictures.map((entry: { id: string }) => entry.id)
  await page.route(/\/nyxdiffusion\/image\/.*full/, (route) => route.fulfill({ contentType: 'image/png', body: picture }))
  await open(page)
  await results(page)
  await page.locator(`main img[src*="${one}"]`).first().dblclick()
  await expect(large(page)).toBeVisible()
  return { one, two }
}
/** Where the tiles were drawn, and the largest step of red between neighbours along the middle line, at a border and elsewhere. */
const look = (page: Page, at = 0) =>
  tiles(page).nth(at).evaluate((element) => {
    const canvas = element as HTMLCanvasElement
    const [left, top, wide, high] = (canvas.dataset.drawn ?? '0,0,0,0').split(',').map(Number)
    const row = canvas.getContext('2d')!.getImageData(0, Math.min(canvas.height - 1, Math.max(0, top + Math.round(high * 1.5))), canvas.width, 1).data
    let border = 0
    let inside = 0
    let clear = 0
    for (let x = Math.max(1, left + 1); x < Math.min(canvas.width, left + wide * 3); x += 1) {
      const step = Math.abs(row[x * 4] - row[x * 4 - 4])
      if ((x - left) % wide === 0) border = Math.max(border, step)
      else inside = Math.max(inside, step)
      if (row[x * 4 + 3] < 255) clear += 1
    }
    return { left, top, wide, high, width: canvas.width, height: canvas.height, border, inside, clear }
  })

for (const dense of [1, 1.25, 1.5])
  test.describe(`a screen of ${dense}`, () => {
    test.use({ deviceScaleFactor: dense })
    test(`[UI-139] laid 3 × 3, edges that meet show no line at any zoom (screen of ${dense})`, async ({ page, request }) => {
      await opened(page, request, MEETS)
      await expect(tiles(page)).toHaveCount(0)
      await page.keyboard.press('t')
      await expect.poll(async () => (await look(page)).wide).toBeGreaterThan(50)
      const whole = await look(page)
      expect(whole.wide * 3).toBeLessThanOrEqual(whole.width + 3)
      expect(whole.high * 3).toBeLessThanOrEqual(whole.height + 3)
      await page.mouse.move(500, 300)
      for (let turn = 0; turn < 8; turn += 1) {
        const now = await look(page)
        expect(now.clear, JSON.stringify(now)).toBe(0)
        expect(now.border, JSON.stringify(now)).toBeLessThanOrEqual(now.inside + 2)
        await page.mouse.wheel(0, -130)
        await expect.poll(async () => (await look(page)).wide).not.toBe(now.wide)
      }
    })
  })

test('[UI-140] edges that do not meet are seen; 1 : 1 goes where four tiles meet, 0 and T go back, and the next opening is plain', async ({ page, request }) => {
  const { one, two } = await opened(page, request, TORN)
  await large(page).getByRole('button', { name: 'More', exact: true }).click()
  await large(page).getByRole('menuitemcheckbox', { name: /^Tiled 3 × 3/ }).click()
  await expect.poll(async () => (await look(page)).border).toBeGreaterThan(150)
  const whole = await look(page)
  await large(page).getByRole('button', { name: '1 : 1' }).click()
  await expect.poll(async () => (await look(page)).wide).toBe(WIDE)
  const close = await look(page)
  expect(Math.abs(close.left + close.wide - close.width / 2)).toBeLessThanOrEqual(1)
  expect(Math.abs(close.top + close.high - close.height / 2)).toBeLessThanOrEqual(1)
  await page.keyboard.press('0')
  await expect.poll(async () => (await look(page)).wide).toBe(whole.wide)
  // The next picture of the batch is laid out too.
  await page.keyboard.press('ArrowRight')
  await expect(tiles(page)).toHaveAttribute('data-tiled', two)
  await expect.poll(async () => (await look(page)).border).toBeGreaterThan(150)
  // What is on is seen in the bar and goes off there.
  const chip = large(page).getByRole('button', { name: 'Tiled 3 × 3' })
  await expect(chip).toHaveAttribute('aria-pressed', 'true')
  await chip.click()
  await expect(tiles(page)).toHaveCount(0)
  await expect(chip).toHaveCount(0)
  await expect(large(page).locator(`img[data-viewed="${two}"]`)).toBeVisible()
  // A click on a tile closes nothing, one beside them closes the view, and nothing of it is kept.
  await page.keyboard.press('t')
  await expect.poll(async () => (await look(page)).wide).toBe(whole.wide)
  const box = (await tiles(page).boundingBox())!
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await expect(large(page)).toBeVisible()
  await page.mouse.click(box.x + 6, box.y + box.height / 2)
  await expect(large(page)).toHaveCount(0)
  await page.locator(`main img[src*="${one}"]`).first().dblclick()
  await expect(large(page)).toBeVisible()
  await expect(tiles(page)).toHaveCount(0)
})

test('[UI-141] the newest version and the draft are laid out beside each other at one spot, and under the line of Split', async ({ page, request }) => {
  await clearTray(request) // what other files left there
  await makeSheet(request, 'a tile of waves', 1)
  const { id } = (await sheets(request))[0].pictures[0]
  expect((await request.post('/nyxdiffusion/mark', { data: { id, picked: true } })).ok()).toBe(true)
  expect((await request.post('/nyxdiffusion/finish', { data: { ids: [id] } })).ok()).toBe(true)
  await settled(request)
  await open(page)
  await page.locator('footer button, [data-tray] button').filter({ has: page.locator('img') }).first().dblclick()
  await expect(large(page)).toBeVisible()
  if (!(await large(page).getByRole('button', { name: 'Side by side' }).count())) await page.keyboard.press('b')
  await large(page).getByRole('button', { name: 'Side by side' }).click()
  await page.keyboard.press('t')
  await expect(tiles(page)).toHaveCount(2)
  const same = async () => {
    const [a, b] = [await look(page, 0), await look(page, 1)]
    return a.wide > 20 && [a.left - b.left, a.top - b.top, a.wide - b.wide, a.high - b.high].every((off) => Math.abs(off) <= 1)
  }
  await expect.poll(same).toBe(true)
  await page.mouse.move(400, 300)
  await page.mouse.wheel(0, -600)
  await expect.poll(same).toBe(true)
  await page.keyboard.press('0')
  await large(page).getByRole('button', { name: 'Split' }).click()
  await expect(large(page).getByRole('slider', { name: 'Where Before ends' })).toBeVisible()
  await expect(tiles(page)).toHaveCount(2)
  await expect.poll(same).toBe(true)
  const now = await look(page)
  const line = (await large(page).getByRole('slider').boundingBox())!
  expect(Math.abs(line.x + line.width / 2 - now.width / 2)).toBeLessThan(3)
  await large(page).getByRole('button', { name: 'Side by side' }).click()
})

test('[UI-142] a seamless tile has the button in the bar at once, another picture in the menu alone', async ({ page, request }) => {
  const { settings } = await (await request.get('/nyxdiffusion/options')).json()
  expect((await request.post('/nyxdiffusion/sheet', { data: { request: { ...settings, prompt: 'a pattern', count: 1, width: 512, height: 512, seamless: true, cards: [], refs: [] } } })).ok()).toBe(true)
  await settled(request)
  const { id } = (await sheets(request))[0].pictures[0]
  await open(page)
  await results(page)
  await page.locator(`main img[src*="${id}"]`).first().dblclick()
  const chip = large(page).getByRole('button', { name: 'Tiled 3 × 3' })
  await expect(chip).toHaveAttribute('aria-pressed', 'false')
  await chip.click()
  await expect.poll(async () => (await look(page)).wide).toBeGreaterThan(50)
  await expect(chip).toHaveAttribute('aria-pressed', 'true')
})

test.afterAll(({ request }) => clearTray(request))
