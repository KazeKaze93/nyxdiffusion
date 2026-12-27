import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test, type Page } from '@playwright/test'

import { goTo, notice, open } from './helpers'

// The list of styles: all packs together, equal styles once, a category narrowed to a pack, a
// random style of the pack looked at, and the wait for an answer.
const port = process.env.NYXD_E2E_PORT ?? '7871'
const styles = join(dirname(fileURLToPath(import.meta.url)), port === '7871' ? '.run' : `.run-${port}`, 'styles')
const HEAD = '"name","prompt","negative_prompt","description","category"'
const csv = (rows: string[][]) => [HEAD, ...rows.map((row) => row.map((field) => `"${field}"`).join(','))].join('\r\n') + '\r\n'
const PACKS = {
  // Lantern is the same in both; Neon differs in its negative; the rest is of one pack.
  'styles_glow_one.csv': [
    ['GLOW_Lantern', 'lantern light', '', '', 'GLOW'],
    ['GLOW_Neon', 'neon light', '', '', 'GLOW'],
    ['GLOW_Ember', 'embers', '', 'Slow fire. Combos: GLOW_Neon.', 'GLOW'],
  ],
  'styles_glow_two.csv': [
    ['GLOW_Lantern', 'lantern light', '', '', 'GLOW'],
    ['GLOW_Neon', 'neon light', 'daylight', '', 'GLOW'],
  ],
}
const files = Object.keys(PACKS).map((name) => join(styles, name))

test.beforeAll(() => {
  mkdirSync(styles, { recursive: true })
  for (const [name, rows] of Object.entries(PACKS)) writeFileSync(join(styles, name), csv(rows))
})
test.afterAll(() => files.forEach((file) => rmSync(file, { force: true })))

const packs = (page: Page) => page.getByRole('navigation', { name: 'Style packs' })
const panel = (page: Page) => page.locator('aside').last()
const prompt = (page: Page) => page.getByLabel('Prompt', { exact: true })
const heading = (page: Page) => page.locator('main h3').filter({ hasText: /^Glow/ })
const tiles = (page: Page) => page.locator('main [data-cell]')
const tile = (page: Page, name: string) => tiles(page).filter({ has: page.getByRole('button', { name, exact: true }) })
const only = async (page: Page, name: string | RegExp) => {
  await heading(page).getByRole('combobox', { name: 'Pack for Glow' }).click()
  await page.getByRole('option', { name }).click()
}

async function glow(page: Page) {
  await open(page)
  await goTo(page, 'Generate')
  await packs(page).getByRole('button', { name: /^Glow \d+$/ }).click()
  await expect(heading(page)).toHaveCount(1)
}

test('[STYLE-008] a style several packs have is one tile, chosen and taken out whichever copy is in', async ({ page }) => {
  await glow(page)
  // Five rows of two packs are four styles, in the list at the left too.
  await expect(packs(page).getByRole('button', { name: 'Glow 4', exact: true })).toBeVisible()
  await expect(tiles(page)).toHaveCount(4)
  await expect(tile(page, 'Lantern')).toHaveCount(1)
  await expect(tile(page, 'Neon')).toHaveCount(2)

  // Taken from the second pack, it is chosen among all packs too, and a click there takes it out.
  await only(page, /^Glow two/)
  await expect(tiles(page)).toHaveCount(2)
  await tile(page, 'Lantern').getByRole('button', { name: 'Lantern', exact: true }).click()
  await only(page, /^All packs/)
  await expect(tiles(page)).toHaveCount(4)
  await expect(tile(page, 'Lantern').getByRole('button', { name: 'Lantern', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await tile(page, 'Lantern').getByRole('button', { name: 'Lantern', exact: true }).click()
  await expect(panel(page).locator('[data-style-chip]')).toHaveCount(0)
})

test('[STYLE-008] a category narrowed to a pack stays to be widened when a search finds nothing in it', async ({ page }) => {
  await glow(page)
  await packs(page).getByRole('button', { name: /^All categories/ }).click()
  await only(page, /^Glow two/)
  await expect(tile(page, 'Neon')).toHaveCount(1)
  await expect(tile(page, 'Dragon')).toHaveCount(1) // the other categories keep all packs
  await page.getByLabel('Find a style').fill('ember')
  await expect(page.locator('main')).toContainText('Nothing found in this pack.')
  await only(page, /^All packs/)
  await expect(tile(page, 'Ember')).toHaveCount(1)
})

test('[STYLE-006] a random style is drawn from the pack looked at, and says so', async ({ page }) => {
  await glow(page)
  await prompt(page).fill('a street')
  const random = () => heading(page).getByRole('button', { name: /^(Random style per image|In the prompt)/ })
  await random().click()
  await expect(prompt(page)).toHaveValue('a street, {sg:glow}')
  await random().click()
  await expect(prompt(page)).toHaveValue('a street')

  await only(page, /^Glow one/)
  await expect(random()).toHaveText(/3$/)
  await random().click()
  await expect(prompt(page)).toHaveValue('a street, {sg:glow@styles_glow_one}')
  await expect(random()).toHaveAttribute('aria-pressed', 'true')
  const chip = panel(page).getByRole('button', { name: 'random: Glow · Glow one', exact: true })
  await expect(chip).toHaveAttribute('title', /one of 3 styles per picture/)

  // The menu of the category, with the pack open: the same pack, also for a choice of styles.
  await packs(page).getByRole('combobox', { name: 'Style pack' }).click()
  await page.getByRole('option', { name: /^Glow two/ }).click()
  await packs(page).getByRole('button', { name: 'More for Glow', exact: true }).click()
  await expect(page.getByRole('menu')).toContainText('One of 2 styles of Glow two')
  await page.getByRole('menu').getByText('Random of chosen styles…').click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('checkbox')).toHaveCount(2)
  await dialog.getByLabel('Neon').check()
  await dialog.getByRole('button', { name: 'Add to the prompt' }).click()
  await expect(prompt(page)).toHaveValue('a street, {sg:glow@styles_glow_one}, {sg:glow@styles_glow_two:Neon}')
  await expect(panel(page).getByRole('list', { name: 'What the prompt asks for and is not here' })).toHaveCount(0)

  await prompt(page).fill('a street, {sg:light@styles_glow_two}')
  await expect(panel(page).getByRole('list', { name: 'What the prompt asks for and is not here' })).toContainText('Pack styles_glow_two has no category')
})

test('[STYLE-011] the star of a style of several packs goes on and off as one, with Undo', async ({ page }) => {
  await glow(page)
  // Other files of the run may have left stars of their own.
  const stars = packs(page).getByRole('button', { name: /^Favourites \d+$/ })
  await expect(stars).toBeVisible()
  const before = Number((await stars.innerText()).match(/\d+/)![0])
  await only(page, /^Glow two/)
  await tile(page, 'Lantern').hover()
  await tile(page, 'Lantern').getByRole('button', { name: 'Mark as favourite' }).click()
  await expect(stars).toContainText(String(before + 1))
  await stars.click()
  await expect(tiles(page)).toHaveCount(before + 1)
  await tile(page, 'Lantern').getByRole('button', { name: 'Remove from favourites' }).click()
  await expect(tiles(page)).toHaveCount(before)
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await expect(tiles(page)).toHaveCount(before + 1)
  await tile(page, 'Lantern').getByRole('button', { name: 'Remove from favourites' }).click()
  await expect(stars).toContainText(String(before))
})

test('[STYLE-034] a star still on its way counts among the favourites opened at once', async ({ page }) => {
  await glow(page)
  await only(page, /^Glow two/)
  await page.route('**/nyxdiffusion/cards/favourite', async (route) => {
    await new Promise((later) => setTimeout(later, 800))
    await route.continue()
  })
  await tile(page, 'Lantern').hover()
  await tile(page, 'Lantern').getByRole('button', { name: 'Mark as favourite' }).click()
  await packs(page).getByRole('button', { name: /^Favourites \d+$/ }).click()
  await expect(tile(page, 'Lantern')).toHaveCount(1)
  await tile(page, 'Lantern').getByRole('button', { name: 'Remove from favourites' }).click()
  await expect(notice(page)).toContainText('is no longer a favourite')
})

test('[STYLE-012] while other styles are read those shown stay, dimmed; a late answer is thrown away', async ({ page }) => {
  await glow(page)
  let let_go = () => {}
  const held = new Promise<void>((resolve) => (let_go = resolve))
  await page.route('**/nyxdiffusion/cards/find*q=dragon*', async (route) => {
    await held
    await route.continue().catch(() => undefined)
  })
  const grid = page.locator('main [aria-busy]').filter({ has: page.locator('[data-cell]') })
  await expect(grid).toHaveAttribute('aria-busy', 'false')
  await packs(page).getByRole('button', { name: /^All categories/ }).click()
  await page.getByLabel('Find a style').fill('dragon')
  await expect(grid).toHaveAttribute('aria-busy', 'true')
  await expect(tile(page, 'Lantern')).toHaveCount(1)
  await page.getByLabel('Find a style').fill('neon')
  await expect(tiles(page)).toHaveCount(2)
  await expect(grid).toHaveAttribute('aria-busy', 'false')
  let_go()
  await page.waitForTimeout(400)
  await expect(tile(page, 'Dragon')).toHaveCount(0)
})

test('[STYLE-013] the heading of a category keeps its name and its packs in the smallest window', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 700 })
  await open(page)
  await goTo(page, 'Generate')
  await packs(page).getByRole('button', { name: /^All categories/ }).click()
  const box = page.getByRole('combobox', { name: /^Pack for / }).first()
  await expect(box).toBeVisible()
  const heading = box.locator('xpath=ancestor::h3')
  const seen = await heading.evaluate((one) => {
    const right = one.getBoundingClientRect().right
    const name = one.querySelector<HTMLElement>('span.truncate')!
    return { name: name.offsetWidth, whole: name.scrollWidth, box: one.querySelector<HTMLElement>('[role=combobox]')!.offsetWidth, over: [...one.children].filter((part) => part.getBoundingClientRect().right > right + 1).length }
  })
  expect(seen.name).toBeGreaterThanOrEqual(Math.min(seen.whole, 60))
  expect(seen.box).toBeGreaterThanOrEqual(100)
  expect(seen.over).toBe(0)
})
