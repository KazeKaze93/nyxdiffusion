import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { expect, test, type Page } from '@playwright/test'

import { goTo, inApp, notice, open, results, settled, sheets } from './helpers'

const viewer = (page: Page) => page.getByRole('dialog', { name: 'Picture, large' })
const tile = (page: Page, at = 0) => page.locator('main .tile-box').nth(at)
const tray = (page: Page) => page.locator('footer')
type Known = { id: string; picked: boolean; final: string; last: string }

/** A new batch, alone in the tray with its first `picked` pictures. */
async function batch(page: Page, count = 2, picked = 0) {
  const { request } = page
  const { tray } = await (await request.get('/nyxdiffusion/library')).json()
  for (const one of tray) await request.post('/nyxdiffusion/mark', { data: { id: one.id, picked: false } })
  const { settings } = await (await request.get('/nyxdiffusion/options')).json()
  expect((await request.post('/nyxdiffusion/sheet', { data: { request: { ...settings, prompt: 'a quiet harbour', count, cards: [], refs: [] } } })).ok()).toBe(true)
  await settled(request)
  const { pictures } = (await sheets(request))[0]
  for (const one of pictures.slice(0, picked)) await request.post('/nyxdiffusion/mark', { data: { id: one.id, picked: true } })
  return pictures.map((one) => one.id)
}
const known = async (page: Page) => (await sheets(page.request))[0].pictures as unknown as Known[]
/** What the shell tells when a file is written. */
const written = (page: Page, detail: Record<string, unknown>) => page.evaluate((detail) => window.dispatchEvent(new CustomEvent('nyx-saved', { detail })), detail)

test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

test('[GEN-013] a picture is downloaded from its tile, its menu, the large view and the tray, whole and with its settings', async ({ page }) => {
  const [first] = await batch(page, 2, 1)
  const whole = await (await page.request.get(`/nyxdiffusion/image/${first}/full`)).body()
  await open(page)
  await results(page)
  const take = async (press: () => Promise<unknown>) => {
    const [download] = await Promise.all([page.waitForEvent('download'), press()])
    expect(download.suggestedFilename()).toMatch(/^\d+\.png$/)
    const file = readFileSync(await download.path())
    expect(file.equals(whole)).toBe(true)
    expect(file.includes(Buffer.from('parameters'))).toBe(true)
  }
  await tile(page).hover()
  await take(() => tile(page).getByRole('button', { name: /: download$/ }).click())
  await expect(notice(page)).toHaveText(/^1 picture sent to the browser’s downloads\./)
  await tile(page).click({ button: 'right' })
  const menu = page.locator('[data-picture-menu]')
  await expect(menu.getByRole('menuitem', { name: 'Export…' })).toBeVisible()
  await take(() => menu.getByRole('menuitem', { name: 'Download' }).click())

  // Under the right button of the tray, and both for all of it.
  await tray(page).getByRole('button', { name: /^Seed / }).click({ button: 'right' })
  await take(() => menu.getByRole('menuitem', { name: 'Download' }).click())
  await tray(page).getByRole('button', { name: 'With these' }).click()
  await take(() => page.getByRole('menuitem', { name: 'Download all (1)' }).click())
  await tray(page).getByRole('button', { name: 'With these' }).click()
  await page.getByRole('menuitem', { name: 'Export all…' }).click()
  await expect(page.getByRole('heading', { name: 'Export the picture' })).toBeVisible()
  await page.keyboard.press('Escape')

  // The large view: buttons in sight, and Ctrl+S by the place of the key.
  await tile(page).dblclick()
  await take(() => viewer(page).getByRole('button', { name: 'Download' }).click())
  await take(() => page.keyboard.press('Control+KeyS'))
  await viewer(page).getByRole('button', { name: 'More', exact: true }).click()
  await expect(viewer(page).getByRole('menu').getByText('Export…')).toHaveCount(0)
  await viewer(page).getByRole('button', { name: 'More', exact: true }).click()
  await viewer(page).getByRole('button', { name: 'Export…' }).click()
  await expect(page.getByRole('heading', { name: 'Export the picture' })).toBeVisible()
})

test('[GEN-014] where a file was saved is said, and shown on a press; an Undo said before it stays', async ({ page }) => {
  await batch(page, 1)
  await open(page)
  await results(page)
  await inApp(page)
  const asked = () => page.evaluate(() => (window as unknown as { nyxAsked: unknown[] }).nyxAsked)
  await written(page, { number: 3, name: '658580809 (2).png', folder: 'C:\\Users\\me\\Downloads', usual: true })
  await expect(notice(page)).toContainText('658580809 (2).png saved in Downloads folder.')
  await page.getByRole('button', { name: 'Show in folder' }).click()
  expect(await asked()).toEqual([['show_saved', { number: 3 }]])

  // Several of one press are one message; elsewhere than the usual folder, its path.
  for (const number of [4, 5, 6]) await written(page, { number, name: `${number}.png`, folder: 'D:\\Pictures', usual: false })
  await expect(notice(page)).toContainText('3 files saved in D:\\Pictures.')
  await written(page, { failed: true })
  await expect(page.getByRole('alert')).toContainText('1 file could not be saved.')

  // The Undo of what was done before a file was saved still works.
  await page.getByRole('button', { name: 'Clear results' }).first().click()
  const undo = page.getByRole('button', { name: 'Undo', exact: true })
  await expect(undo).toBeVisible()
  await written(page, { number: 7, name: '7.png', folder: 'D:\\Pictures', usual: false })
  await expect(notice(page)).toContainText('7.png saved in')
  await expect(undo).toBeVisible()
  await undo.click()
  await expect(tile(page)).toBeVisible()
})

test('[GEN-015] after Hires fix the tile, the large view and a download give the finished picture, which stands in the tray in its place', async ({ page }) => {
  const [first, second] = await batch(page, 2, 1)
  await open(page)
  await results(page)
  await expect(tile(page).locator('img')).toHaveAttribute('src', new RegExp(first))
  await tray(page).getByRole('button', { name: /^Hires fix \d+$/ }).click()
  await expect(tile(page).locator('[data-made="finished"]')).toHaveText('Hires fix', { timeout: 30_000 })
  await settled(page.request)
  const [done, other] = await known(page)
  expect(done).toMatchObject({ id: first, picked: true, last: 'finished' })
  expect(done.final).not.toBe('')
  expect(other).toMatchObject({ id: second, final: '' })

  // Its own version on the tile and in the tray, still picked; the other picture as it was.
  await expect(tile(page).locator('img')).toHaveAttribute('src', new RegExp(done.final))
  await expect(tile(page).locator('[data-tile]')).toHaveAttribute('aria-pressed', 'true')
  await expect(tray(page).getByRole('group', { name: 'hires fix' }).getByRole('button', { name: /^Seed / }).locator('img')).toHaveAttribute('src', new RegExp(done.final))
  await expect(tile(page, 1).locator('img')).toHaveAttribute('src', new RegExp(second))
  await expect(tile(page, 1).locator('[data-made]')).toHaveCount(0)

  // Large: the finished one; the draft is one press away; picking works on it.
  await tile(page).dblclick()
  await expect(viewer(page).locator('img').first()).toHaveAttribute('src', new RegExp(`${done.final}/full`))
  await viewer(page).getByRole('button', { name: /^Before/ }).click()
  await expect(viewer(page).locator(`img[src*="${first}"]`).first()).toBeAttached()
  await page.keyboard.press('KeyB')
  const [download] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Control+KeyS')])
  expect(readFileSync(await download.path()).equals(await (await page.request.get(`/nyxdiffusion/image/${done.final}/full`)).body())).toBe(true)
  await page.keyboard.press('ArrowRight')
  await expect(viewer(page).locator('img').first()).toHaveAttribute('src', new RegExp(second))
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('KeyP')
  await expect.poll(async () => (await known(page))[0].picked).toBe(false)
  await page.keyboard.press('KeyP')
  await expect.poll(async () => (await known(page))[0].picked).toBe(true)

  // The same after a start.
  await page.keyboard.press('Escape')
  await page.reload()
  await results(page)
  await expect(tray(page).getByRole('group', { name: 'hires fix' }).getByRole('button', { name: /^Seed / })).toHaveCount(1)
  await expect(tile(page).locator('img')).toHaveAttribute('src', new RegExp(done.final))
})

test('[GEN-016] the large view open on a picture goes to its finished version by itself', async ({ page }) => {
  const [first] = await batch(page, 1, 1)
  await open(page)
  await results(page)
  await tile(page).dblclick()
  await expect(viewer(page).locator('img').first()).toHaveAttribute('src', new RegExp(first))
  await page.keyboard.press('Escape')
  await tray(page).getByRole('button', { name: /^Hires fix \d+$/ }).click()
  await tile(page).dblclick()
  await expect.poll(async () => (await known(page))[0].final, { timeout: 30_000 }).not.toBe('')
  await expect(viewer(page).locator('img').first()).toHaveAttribute('src', new RegExp((await known(page))[0].final))
})

test('[UI-036] the edge of a panel has no colour of its own under the mouse or while pulled', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  const edge = page.getByRole('separator').first()
  await edge.hover()
  const colour = () => edge.evaluate((element) => getComputedStyle(element).backgroundColor)
  expect(await colour()).toBe('rgba(0, 0, 0, 0)')
  await page.mouse.down()
  await page.mouse.move(400, 300)
  expect(await colour()).toBe('rgba(0, 0, 0, 0)')
  await page.mouse.up()
})

for (const [language, width] of [['en', 1440], ['ru', 960], ['zh-CN', 960]] as const)
  test(`[UI-037] what stands at the right of the tray is of one height, ${language} at ${width}`, async ({ page }) => {
    await batch(page, 1, 1)
    await page.setViewportSize({ width, height: 600 })
    await page.addInitScript((language) => localStorage.setItem('nyxdiffusion.language', language), language)
    await open(page).catch(() => undefined)
    const buttons = page.locator('footer [data-tray-action]')
    await expect(buttons).toHaveCount(3)
    const boxes = await buttons.evaluateAll((all) => all.map((one) => one.getBoundingClientRect()).map(({ top, height }) => ({ top, height })))
    expect(new Set(boxes.map((box) => `${box.top} ${box.height}`)).size).toBe(1)
  })

for (const [language, width] of [['en', 960], ['ru', 960], ['ru', 1440], ['zh-CN', 1000]] as const)
  test(`[UI-039] the bar of the large view and the actions of a small tile fit whole, ${language} at ${width}`, async ({ page }) => {
    await batch(page, 4, 1)
    await page.setViewportSize({ width, height: 600 })
    await page.addInitScript((language) => localStorage.setItem('nyxdiffusion.language', language), language)
    await page.goto('/nyxdiffusion/ui')
    await page.getByRole('radio').filter({ hasText: /^(Results|Результаты|结果)/ }).click()
    for (const size of ['S', 'M', 'L']) {
      await page.locator('main').getByRole('button', { name: size, exact: true }).click()
      await tile(page).hover()
      const row = tile(page).locator('[data-acts]')
      await expect(row).toBeVisible()
      expect(await row.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0)
      for (const icon of await row.locator('svg').evaluateAll((all) => all.map((one) => one.getBoundingClientRect().width))) expect(icon).toBeGreaterThanOrEqual(13)
    }
    await tile(page).dblclick()
    const line = page.locator('[data-bar]').locator('..')
    await expect(line).toBeVisible()
    await expect.poll(() => line.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
    const { x, width: wide } = (await line.boundingBox())!
    expect(x).toBeGreaterThanOrEqual(0)
    expect(x + wide).toBeLessThanOrEqual(width)
  })

test('[UI-038] no field on the page takes the path of a folder', () => {
  const files = (folder: string): string[] =>
    readdirSync(folder, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? files(join(folder, entry.name)) : /\.tsx$/.test(entry.name) ? [join(folder, entry.name)] : []))
  const found: string[] = []
  for (const file of files('src')) {
    const text = readFileSync(file, 'utf8')
    for (const [field] of text.matchAll(/<(?:input|Input|textarea|Textarea)\b(?:[^<>]|=>|<(?!\/?[A-Za-z]))*?\/>/g)) {
      const named = /(value=\{[^}]*(folder|directory|path)\b)|(placeholder="?[^"\n]*[A-Z]:\\)|(t\('[^']*\bfolder\b)/i.test(field)
      // The one name that is typed: of a new folder among the models.
      if (named && !field.includes('Name of the new folder')) found.push(`${file}: ${field.slice(0, 120)}`)
    }
  }
  expect(found).toEqual([])
})
