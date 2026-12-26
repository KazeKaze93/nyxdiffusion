import { expect, test, type Page } from '@playwright/test'

import { goTo, notice, open } from './helpers'

// Remark 38: presets of cards as in Style Grid, on Compose beside the favourites.
test.describe.configure({ mode: 'serial' })

const nav = (page: Page) => page.getByRole('navigation', { name: 'Style packs' })
const tile = (page: Page, name: string) => page.locator('main [data-cell]').filter({ has: page.getByRole('button', { name, exact: true }) })
/** The remove button of a chosen card: it is in the request. */
const inRequest = (page: Page, name: string) => page.locator('aside').getByRole('button', { name: `Remove ${name}`, exact: true })
const none = (page: Page) => page.locator('aside').getByRole('heading', { name: /^Styles and LoRAs\s*0$/ })
const list = (page: Page) => page.getByRole('list', { name: 'Presets' })
const preset = (page: Page, name: string) => list(page).locator(`[data-preset="${name}"]`)
/** The tile itself: a press puts its styles in, or takes them out. */
const use = (page: Page, name: string) => preset(page, name).getByRole('button', { name, exact: true })

test('a preset: saved from the chosen cards, put back in one click, Undo, renamed, deleted and back', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  await nav(page).getByRole('button', { name: /^Presets \d+$/ }).click()
  await expect(page.getByText('No presets yet.', { exact: false })).toBeVisible()
  await expect(page.getByRole('button', { name: 'New preset' })).toBeDisabled()

  // Two cards chosen, saved as a preset with a note.
  await nav(page).getByRole('button', { name: /^All categories \d+$/ }).click()
  await page.getByRole('button', { name: 'Dragon', exact: true }).click()
  await page.getByRole('button', { name: 'Griffin', exact: true }).click()
  await expect(inRequest(page, 'Dragon')).toBeVisible()
  await nav(page).getByRole('button', { name: /^Presets 0$/ }).click()
  await page.getByRole('button', { name: 'New preset' }).click()
  const form = page.getByRole('form', { name: 'New preset' })
  await expect(form).toContainText('Keeps the 2 chosen styles.')
  await form.getByLabel("The preset's name").fill('Beasts')
  await form.getByLabel('A note').fill('two flying ones')
  await form.getByRole('button', { name: 'Save' }).click()
  await expect(nav(page).getByRole('button', { name: /^Presets 1$/ })).toBeVisible()
  await expect(preset(page, 'Beasts')).toContainText('two flying ones')
  await expect(preset(page, 'Beasts')).toContainText('Dragon')
  await expect(preset(page, 'Beasts')).toContainText('Griffin')

  // The same name in other case: said, and saving replaces.
  await page.getByRole('button', { name: 'New preset' }).click()
  await form.getByLabel("The preset's name").fill('beasts')
  await expect(form).toContainText('There is a preset called Beasts already')
  await expect(form.getByRole('button', { name: 'Replace' })).toBeVisible()
  await form.getByRole('button', { name: 'Cancel' }).click()

  // Taken out of the request, put back by the preset in one click; Undo takes them out again.
  await page.getByRole('button', { name: 'Remove all styles' }).click()
  await expect(none(page)).toBeVisible()
  await use(page, 'Beasts').click()
  await expect(inRequest(page, 'Dragon')).toBeVisible()
  await expect(inRequest(page, 'Griffin')).toBeVisible()
  await expect(notice(page)).toContainText('Added 2 styles of Beasts.')
  await expect(use(page, 'Beasts')).toHaveAttribute('aria-pressed', 'true')
  await expect(preset(page, 'Beasts')).toContainText('in the prompt')
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await expect(none(page)).toBeVisible()
  // A card already in the request is not put in twice.
  await nav(page).getByRole('button', { name: /^All categories \d+$/ }).click()
  await page.getByRole('button', { name: 'Dragon', exact: true }).click()
  await nav(page).getByRole('button', { name: /^Presets 1$/ }).click()
  await expect(use(page, 'Beasts')).toHaveAttribute('aria-pressed', 'false')
  await use(page, 'Beasts').click()
  await expect(notice(page)).toContainText('Added 1 style of Beasts.')
  await expect(inRequest(page, 'Dragon')).toHaveCount(1)
  await expect(inRequest(page, 'Griffin')).toHaveCount(1)
  // [UI-055] All of them there: one more press takes them out, and Undo puts them back.
  await use(page, 'Beasts').click()
  await expect(notice(page)).toContainText('Took out the styles of Beasts.')
  await expect(none(page)).toBeVisible()
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await expect(inRequest(page, 'Griffin')).toBeVisible()
  await page.getByRole('button', { name: 'Remove all styles' }).click()

  // Renamed; kept after a reload.
  await preset(page, 'Beasts').getByRole('button', { name: 'More for Beasts' }).click()
  await page.getByRole('menuitem', { name: 'Rename…' }).click()
  await page.getByLabel('New name of Beasts').fill('Monsters')
  await page.getByRole('button', { name: 'Rename', exact: true }).click()
  await expect(preset(page, 'Monsters')).toBeVisible()
  await page.reload()
  await nav(page).getByRole('button', { name: /^Presets 1$/ }).click()
  await expect(preset(page, 'Monsters')).toContainText('two flying ones')

  // Deleted, and back by Undo.
  await preset(page, 'Monsters').getByRole('button', { name: 'More for Monsters' }).click()
  await page.getByRole('menuitem', { name: 'Delete' }).click()
  await expect(preset(page, 'Monsters')).toHaveCount(0)
  await expect(nav(page).getByRole('button', { name: /^Presets 0$/ })).toBeVisible()
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await expect(preset(page, 'Monsters')).toContainText('Griffin')
  await expect(nav(page).getByRole('button', { name: /^Presets 1$/ })).toBeVisible()
})

test("Style Grid's presets.json read in: by pack file and name, a style not here left out, a name taken numbered", async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  await nav(page).getByRole('button', { name: /^Presets \d+$/ }).click()
  const grid = {
    Monsters: { styles: [{ name: 'CREATURE_Unicorn', source_file: 'webui/styles_creatures.csv', weight: 1 }, { name: 'CREATURE_Basilisk', source_file: 'webui/styles_creatures.csv', weight: 1 }], wildcards: [], note: 'from the grid' },
    Nowhere: { styles: [{ name: 'X', source_file: 'styles_gone.csv' }] },
  }
  await page.getByLabel('presets.json of Style Grid').setInputFiles({ name: 'presets.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(grid)) })
  await expect(notice(page)).toContainText('Read in 1 preset. Left out 2 styles that no pack here holds.')
  await expect(preset(page, 'Monsters (2)')).toContainText('Unicorn')
  await expect(preset(page, 'Monsters (2)')).toContainText('from the grid')
  // Not a presets.json: said.
  await page.getByLabel('presets.json of Style Grid').setInputFiles({ name: 'x.json', mimeType: 'application/json', buffer: Buffer.from('not json') })
  await expect(page.getByText('This is not a presets.json of Style Grid.')).toBeVisible()
})

test('[UI-055] presets: found by a style, ordered, changed to the chosen styles; the list at the prompt puts one in without leaving the page', async ({ page, request }) => {
  const card = (name: string) => ({ source: 'styles_creatures.csv', name })
  const cards = ((await (await request.get('/nyxdiffusion/cards/find?q=&offset=0')).json()) as { cards: { source: string; name: string; title: string }[] }).cards
  const of = (title: string) => {
    const found = cards.find((one) => one.title === title)
    return found ? { source: found.source, name: found.name } : card(`CREATURE_${title}`)
  }
  for (const [name, styles] of [['Alone', ['Unicorn']], ['Pair', ['Dragon', 'Griffin']]] as const)
    expect((await request.post('/nyxdiffusion/cards/presets/save', { data: { name, note: '', cards: styles.map(of), replace: true } })).ok()).toBe(true)
  await open(page)
  await goTo(page, 'Generate')
  // At the prompt: the results stay in the middle.
  await page.getByLabel('What the middle shows').getByRole('radio', { name: /^Results/ }).click()
  await page.locator('aside').getByRole('button', { name: 'Presets', exact: true }).click()
  const menu = page.getByRole('dialog', { name: 'Presets' })
  await menu.getByRole('button', { name: 'Pair', exact: true }).click()
  await expect(menu.getByRole('button', { name: 'Pair', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(inRequest(page, 'Dragon')).toBeVisible()
  await expect(page.getByLabel('What the middle shows').getByRole('radio', { name: /^Results/ })).toBeChecked()
  await menu.getByRole('button', { name: 'All presets' }).click()
  await expect(preset(page, 'Pair')).toContainText('in the prompt')

  // Found by a style it holds; the order.
  await page.getByRole('searchbox', { name: 'Find a preset' }).fill('unicorn')
  await expect(preset(page, 'Alone')).toBeVisible()
  await expect(preset(page, 'Pair')).toHaveCount(0)
  await page.getByRole('searchbox', { name: 'Find a preset' }).fill('')
  await page.getByRole('combobox', { name: 'Order' }).click()
  await page.getByRole('option', { name: 'By name' }).click()
  await expect(list(page).locator('[data-preset]').first()).toHaveAttribute('data-preset', 'Alone')

  // One made to hold what is chosen now, and Undo.
  await preset(page, 'Alone').getByRole('button', { name: 'More for Alone' }).click()
  await page.getByRole('menuitem', { name: 'Save the chosen styles into it' }).click()
  await expect(preset(page, 'Alone')).toContainText('Griffin')
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await expect(preset(page, 'Alone')).toContainText('Unicorn')
  await expect(preset(page, 'Alone')).not.toContainText('Griffin')
  await page.getByRole('button', { name: 'Remove all styles' }).click()
  for (const name of ['Alone', 'Pair']) await request.post('/nyxdiffusion/cards/presets/delete', { data: { name } })
})
