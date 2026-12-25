/** The shared parts of the page on their sample (ui/sample): every state readable, nothing cut or
 * overlapping at any scale, and the number field as the hand and the keyboard use it. */
import { execSync } from 'node:child_process'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { expect, test } from '@playwright/test'

import { faults, unreadable } from './look'
import { keepIn, readNumber, showNumber, stepFrom } from '../src/lib/numbers'

const ui = path.resolve(import.meta.dirname, '..')
const page_ = pathToFileURL(path.join(ui, 'node_modules/.sample/index.html')).href

test.beforeAll(() => {
  execSync('npx vite build -c vite.sample.config.ts', { cwd: ui, stdio: 'pipe' })
})

test('every state can be read in both themes', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' }) // the colours a state ends at, not one on the way
  await page.goto(page_)
  const { read, bad } = await unreadable(page)
  expect(read).toBeGreaterThan(200)
  expect(bad).toEqual([])
})

// The scale of Windows as the page sees it: so many device pixels to one of its own, and a
// window of the same screen as much smaller. The real window is looked at by hand.
for (const [scale, width, height] of [[1, 1920, 1080], [1.25, 1536, 864], [1.5, 1280, 720], [2, 960, 540], [1.25, 1000, 700]] as const)
  test(`nothing is cut or lies over another at ${scale * 100} %, ${width} px`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: scale })
    const page = await context.newPage()
    await page.goto(page_)
    expect(await faults(page)).toEqual([])
    await context.close()
  })

test('numbers are read with a point or a comma, stepped on their grid and kept to their ends', () => {
  expect([',5', '0,4', ' 1 024 ', '−1', '+2', '5.'].map(readNumber)).toEqual([0.5, 0.4, 1024, -1, 2, 5])
  expect(['', '-', 'abc', '1.2.3', '1,2,3', '1e5', 'Infinity', '.'].map(readNumber)).toEqual(Array(8).fill(null))
  expect(stepFrom(0.1, 2, 0.1, 0, 1)).toBe(0.3)
  expect([stepFrom(13, 1, 8, 0, 64), stepFrom(13, -1, 8, 0, 64), stepFrom(64, 1, 8, 0, 64), stepFrom(0, -1, 8, 0, 64)]).toEqual([16, 8, 64, 0])
  expect(stepFrom(5, 1, 0.5, 1, 30)).toBe(5.5)
  expect(stepFrom(7, -1, 1, -Infinity, Infinity)).toBe(6)
  expect(keepIn(99, 1, 64)).toBe(64)
  expect([5, 0.4, 0.1 + 0.2, 1e-7].map(showNumber)).toEqual(['5', '0.4', '0.3', '0'])
})

test('the number field: buttons, holding, typing, keys, ends and the wheel', async ({ page }) => {
  await page.setViewportSize({ width: 1700, height: 900 })
  await page.goto(page_)
  const panel = page.locator('[data-side=dark] [data-panel=ru]')
  const field = panel.getByRole('spinbutton', { name: 'Картинки' })
  const more = panel.getByRole('button', { name: 'Картинки: больше' })
  const less = panel.getByRole('button', { name: 'Картинки: меньше' })
  await more.click()
  await expect(field).toHaveValue('5')
  await field.fill('9')
  await less.click() // steps from what is typed
  await expect(field).toHaveValue('8')
  await field.fill('999')
  await field.press('Enter')
  await expect(field).toHaveValue('64')
  await expect(more).toBeDisabled()
  await field.fill('abc')
  await field.press('Enter')
  await expect(field).toHaveValue('64')
  await field.fill('3')
  await field.press('Escape')
  await expect(field).toHaveValue('64')
  await field.press('Shift+ArrowDown')
  await expect(field).toHaveValue('54')
  await field.fill('1')
  await field.press('Tab')
  await expect(field).toHaveValue('1')
  await expect(less).toBeDisabled()
  await field.hover()
  await page.mouse.wheel(0, 200)
  await expect(field).toHaveValue('1')

  await more.hover()
  await page.mouse.down()
  await expect.poll(async () => Number(await field.inputValue())).toBeGreaterThan(5)
  await page.mouse.up()
  const stopped = await field.inputValue()
  await page.waitForTimeout(300)
  await expect(field).toHaveValue(stopped)

  const cfg = panel.getByRole('spinbutton', { name: 'CFG' })
  await cfg.fill('4,5')
  await cfg.press('Enter')
  await expect(cfg).toHaveValue('4.5')
})

test('the seed: random said in words, the last one taken, an empty field is random again', async ({ page }) => {
  await page.goto(page_)
  const panel = page.locator('[data-side=light] [data-panel=ru]')
  const seed = panel.getByRole('textbox', { name: 'Сид' })
  await expect(seed).toHaveValue('')
  await expect(seed).toHaveAttribute('placeholder', 'Случайный')
  await panel.getByRole('button', { name: 'Сид последней картинки' }).click()
  await expect(seed).toHaveValue('1099321845')
  await expect(panel.getByRole('button', { name: 'Сид последней картинки' })).toBeDisabled()
  await seed.fill('')
  await seed.press('Enter')
  await expect(panel.getByRole('button', { name: 'Случайный сид' })).toBeDisabled()
  await seed.fill('12x')
  await seed.press('Enter')
  await expect(seed).toHaveValue('')
})

test('a button that is off says why and the keyboard still reaches it', async ({ page }) => {
  await page.goto(page_)
  const panel = page.locator('[data-side=dark] [data-panel=ru]')
  await panel.getByRole('switch').click()
  const run = panel.getByRole('button', { name: 'Генерировать' })
  await expect(run).toHaveAttribute('aria-disabled', 'true')
  await expect(run).toHaveAccessibleDescription('Сначала скачайте модель или выберите файл с диска.')
  await run.focus()
  await expect(run).toBeFocused()
})
