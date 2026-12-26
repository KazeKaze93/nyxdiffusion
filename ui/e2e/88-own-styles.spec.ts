import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test, type Page } from '@playwright/test'

import { goTo, notice, open } from './helpers'

// The user's own styles, a pack from a file, a preview from a file, styles that do not go
// together, and the arrow keys in the grid.
const port = process.env.NYXD_E2E_PORT ?? '7871'
const styles = join(dirname(fileURLToPath(import.meta.url)), port === '7871' ? '.run' : `.run-${port}`, 'styles')
const OWN = join(styles, 'my_styles.csv')
const PACK =
  '"name","prompt","negative_prompt","description","category"\r\n' +
  ['Coral,coral light,,Conflicts: TIDE_Slate.', 'Slate,slate light,,', 'Amber,amber light,grey sky,', 'Ivory,ivory light,,', 'Jade,jade light,,']
    .map((row) => row.split(','))
    .map(([name, prompt, negative, about]) => `"TIDE_${name}","${prompt}","${negative}","${about}","TIDE"\r\n`)
    .join('')
const clean = () => {
  if (!existsSync(styles)) return
  for (const name of readdirSync(styles)) if (/^(my_styles|tide)/.test(name)) rmSync(join(styles, name), { force: true, recursive: true })
}
test.beforeAll(() => mkdirSync(styles, { recursive: true }))
test.beforeEach(clean)
test.afterAll(() => {
  clean()
  rmSync(join(styles, 'removed'), { recursive: true, force: true })
})

const packs = (page: Page) => page.getByRole('navigation', { name: 'Style packs' })
const panel = (page: Page) => page.locator('aside').last()
const tiles = (page: Page) => page.locator('main [data-cell]')
const tile = (page: Page, name: string) => tiles(page).filter({ has: page.getByRole('button', { name, exact: true }) })
const menu = async (page: Page, name: string, item: string) => {
  await tile(page, name).click({ button: 'right' })
  await page.getByRole('menuitem', { name: item, exact: true }).click()
}
async function tide(page: Page) {
  await open(page)
  await goTo(page, 'Generate')
  await page.getByLabel('A pack of styles (CSV)').setInputFiles({ name: 'tide.csv', mimeType: 'text/csv', buffer: Buffer.from(PACK) })
  await expect(notice(page)).toContainText('Added the pack Tide: 5 styles.')
  await expect(tiles(page)).toHaveCount(5)
}

test('[STYLE-014] a style of my own: from the prompt, like another, changed, deleted, with Undo', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  await page.getByLabel('Prompt', { exact: true }).fill('a pier in the fog')
  await packs(page).getByRole('button', { name: 'New style…' }).click()
  const dialog = page.getByRole('dialog', { name: 'New style' })
  await expect(dialog.getByLabel('Prompt', { exact: true })).toHaveValue('a pier in the fog')
  await expect(dialog.getByRole('button', { name: 'Save' })).toBeDisabled()
  await expect(dialog).toContainText('Give the style a name.')
  await dialog.getByLabel('Name', { exact: true }).fill('Pier')
  await dialog.getByLabel('Category', { exact: true }).fill('Seaside')
  await dialog.getByLabel('Negative prompt', { exact: true }).fill('people')
  // A click beside the window does not lose what was written.
  await page.mouse.click(5, 5)
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(tile(page, 'Pier')).toHaveCount(1)
  expect(readFileSync(OWN, 'utf8')).toContain('"SEASIDE_Pier","a pier in the fog","people","","SEASIDE"')

  // The same name again is refused in the window, which stays.
  await packs(page).getByRole('button', { name: 'New style…' }).click()
  await dialog.getByLabel('Name', { exact: true }).fill('pier')
  await dialog.getByLabel('Category', { exact: true }).fill('Seaside')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog.getByRole('alert')).toContainText('A style of this name is there already.')
  await dialog.getByRole('button', { name: 'Cancel' }).click()

  // Changed while it is chosen: the request follows.
  await packs(page).getByRole('combobox', { name: 'Style pack' }).click()
  await page.getByRole('option', { name: /^All packs/ }).click()
  await packs(page).getByRole('button', { name: /^Seaside 1$/ }).click()
  await page.getByLabel('Prompt', { exact: true }).fill('')
  await tile(page, 'Pier').getByRole('button', { name: 'Pier', exact: true }).click()
  await menu(page, 'Pier', 'Change the style…')
  const change = page.getByRole('dialog', { name: 'Change the style Pier' })
  await expect(change.getByLabel('Name', { exact: true })).toHaveCount(0)
  await change.getByLabel('Prompt', { exact: true }).fill('a long pier')
  await change.getByRole('button', { name: 'Save' }).click()
  await expect(panel(page).getByRole('button', { name: /^Full prompt/ })).toContainText('a long pier')
  // [GEN-026] Its words in the prompt are the new ones, in the place of the old.
  await expect(panel(page).getByLabel('Prompt', { exact: true })).toHaveValue('a long pier')

  await menu(page, 'Pier', 'Delete the style')
  await expect(tile(page, 'Pier')).toHaveCount(0)
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await expect(tile(page, 'Pier')).toHaveCount(1)
})

test('[STYLE-015] a pack from a file, copied to my styles, and put away by Undo', async ({ page }) => {
  await tide(page)
  const before = readFileSync(join(styles, 'tide.csv'), 'utf8')
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await expect(packs(page).getByRole('button', { name: /^Tide \d/ })).toHaveCount(0)
  expect(existsSync(join(styles, 'tide.csv'))).toBe(false)

  await tide(page)
  // A style of a pack has no Change and no Delete; its copy has.
  await tile(page, 'Amber').click({ button: 'right' })
  await expect(page.getByRole('menuitem', { name: 'Copy to my styles…' })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: 'Change the style…' })).toHaveCount(0)
  await expect(page.getByRole('menuitem', { name: 'Delete the style' })).toHaveCount(0)
  await page.getByRole('menuitem', { name: 'Copy to my styles…' }).click()
  const dialog = page.getByRole('dialog', { name: 'New style' })
  await expect(dialog.getByLabel('Name', { exact: true })).toHaveValue('Amber')
  await dialog.getByLabel('Prompt', { exact: true }).fill('deep amber light')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(tiles(page)).toHaveCount(1)
  await tile(page, 'Amber').click({ button: 'right' })
  await expect(page.getByRole('menuitem', { name: 'Change the style…' })).toBeVisible()
  expect(readFileSync(join(styles, 'tide.csv'), 'utf8')).toBe(before)

  await page.getByLabel('A pack of styles (CSV)').setInputFiles({ name: 'photo.csv', mimeType: 'text/csv', buffer: Buffer.from('a,b\n1,2\n') })
  await expect(page.locator('body')).toContainText('photo.csv: This is not a pack of styles')
})

test('[STYLE-016] a preview from a file, taken off by Undo', async ({ page }) => {
  await tide(page)
  const picture = Buffer.from(await page.evaluate(async () => {
    const canvas = document.createElement('canvas')
    canvas.width = 60
    canvas.height = 80
    canvas.getContext('2d')!.fillRect(0, 0, 60, 80)
    return canvas.toDataURL('image/png').split(',')[1]
  }), 'base64')
  const chooser = page.waitForEvent('filechooser')
  await menu(page, 'Jade', 'Preview from a file…')
  await (await chooser).setFiles({ name: 'p.png', mimeType: 'image/png', buffer: picture })
  await expect(tile(page, 'Jade').locator('img')).toHaveCount(1)
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await expect(tile(page, 'Jade').locator('img')).toHaveCount(0)
})

test('[STYLE-017] styles a pack says do not go together are named, and Generate stays', async ({ page }) => {
  await tide(page)
  await tile(page, 'Coral').getByRole('button', { name: 'Coral', exact: true }).click()
  const said = panel(page).getByRole('list', { name: 'Styles that do not go together' })
  await expect(said).toHaveCount(0)
  await tile(page, 'Slate').getByRole('button', { name: 'Slate', exact: true }).click()
  await expect(said).toContainText('Coral and Slate do not go together')
  await expect(page.getByRole('button', { name: 'Generate', exact: true }).last()).toBeEnabled()
  await tile(page, 'Slate').getByRole('button', { name: 'Slate', exact: true }).click()
  await expect(said).toHaveCount(0)
  await panel(page).getByRole('button', { name: 'Remove all styles' }).click()
})

test('[STYLE-018] the arrow keys go over the tiles, from the search too; without repeats among chosen styles', async ({ page }) => {
  await tide(page)
  const at = (name: string) => expect(tile(page, name).getByRole('button', { name, exact: true })).toBeFocused()
  await page.getByLabel('Find a style').press('ArrowDown')
  await at('Coral')
  await page.keyboard.press('ArrowRight')
  await at('Slate')
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('End')
  await at('Jade')
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('Home')
  await at('Coral')
  await page.keyboard.press('Enter')
  await expect(tile(page, 'Coral').getByRole('button', { name: 'Coral', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('Enter')

  await packs(page).getByRole('button', { name: 'More for Tide', exact: true }).last().click()
  await page.getByRole('menu').getByText('Random of chosen styles…').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('radio', { name: 'Without repeats' }).click()
  await dialog.getByLabel('Jade').check()
  await dialog.getByLabel('Ivory').check()
  await dialog.getByRole('button', { name: 'Add to the prompt' }).click()
  await expect(page.getByLabel('Prompt', { exact: true })).toHaveValue(/\{sgd:tide@tide:(Jade,Ivory|Ivory,Jade)\}/)
  await page.getByLabel('Prompt', { exact: true }).fill('')
})

test('[STYLE-019] in the smallest window nothing of the line over the tiles is cut off', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 700 })
  await tide(page)
  const middle = (await page.locator('main').boundingBox())!
  for (const part of [page.getByRole('button', { name: 'Make previews for the pack…' }), page.getByRole('radiogroup', { name: 'Size of the tiles' }).or(page.getByRole('group', { name: 'Size of the tiles' }))]) {
    const box = (await part.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(middle.x)
    expect(box.x + box.width).toBeLessThanOrEqual(middle.x + middle.width)
  }
})

test('[GEN-008] the panel begins with the prompt and the negative prompt, the styles after them', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  const prompt = (await page.getByLabel('Prompt', { exact: true }).boundingBox())!.y
  const negative = (await page.getByLabel('Negative prompt', { exact: true }).boundingBox())!.y
  const chosen = (await panel(page).getByRole('heading', { name: /^Styles and LoRAs/ }).boundingBox())!.y
  expect(prompt).toBeLessThan(negative)
  expect(negative).toBeLessThan(chosen)
})

test('[GEN-026] an own style changed while it is chosen: its new words stand in the place of the old, one Undo takes them back', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  await packs(page).getByRole('button', { name: 'New style…' }).click()
  const dialog = page.getByRole('dialog', { name: 'New style' })
  await dialog.getByLabel('Name', { exact: true }).fill('Jetty')
  await dialog.getByLabel('Category', { exact: true }).fill('Seaside')
  await dialog.getByLabel('Prompt', { exact: true }).fill('a wooden jetty, calm sea')
  await dialog.getByLabel('Negative prompt', { exact: true }).fill('people')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toHaveCount(0)
  await packs(page).getByRole('combobox', { name: 'Style pack' }).click()
  await page.getByRole('option', { name: /^All packs/ }).click()
  await packs(page).getByRole('button', { name: /^All categories \d+$/ }).click()
  const prompt = panel(page).getByLabel('Prompt', { exact: true })
  const negative = panel(page).getByLabel('Negative prompt', { exact: true })
  await negative.fill('blurry')
  for (const name of ['Jetty', 'Griffin']) await tile(page, name).getByRole('button', { name, exact: true }).click()
  await expect(prompt).toHaveValue('a wooden jetty, calm sea, griffin, feathers')
  await menu(page, 'Jetty', 'Change the style…')
  const change = page.getByRole('dialog', { name: 'Change the style Jetty' })
  await change.getByLabel('Prompt', { exact: true }).fill('a stone jetty, storm')
  await change.getByLabel('Negative prompt', { exact: true }).fill('boats')
  await change.getByRole('button', { name: 'Save' }).click()
  await expect(prompt).toHaveValue('a stone jetty, storm, griffin, feathers')
  await expect(negative).toHaveValue('blurry, boats')
  await expect(panel(page).locator('[data-chip]')).toHaveText([/^Jetty/, /^Griffin/])
  await prompt.press('Control+z')
  await expect(prompt).toHaveValue('a wooden jetty, calm sea, griffin, feathers')
  await expect(negative).toHaveValue('blurry, people')
  await prompt.press('Control+Shift+z')
  await expect(prompt).toHaveValue('a stone jetty, storm, griffin, feathers')
  await menu(page, 'Jetty', 'Delete the style')
  await expect(tile(page, 'Jetty')).toHaveCount(0)
})
