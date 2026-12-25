import { expect, test, type Page } from '@playwright/test'

import { goTo, notice, open } from './helpers'

// Remark 38: presets of cards as in Style Grid, on Compose beside the favourites.
test.describe.configure({ mode: 'serial' })

const nav = (page: Page) => page.getByRole('navigation', { name: 'Style packs' })
const tile = (page: Page, name: string) => page.locator('main [data-cell]').filter({ has: page.getByRole('button', { name, exact: true }) })
/** The remove button of a chosen card: it is in the request. */
const inRequest = (page: Page, name: string) => page.locator('aside').getByRole('button', { name: new RegExp(`^Remove ${name}, number`) })
const none = (page: Page) => page.locator('aside').getByRole('button', { name: 'Choose styles' }).filter({ hasText: /^Styles\s*0$/ })
const list = (page: Page) => page.getByRole('list', { name: 'Presets' })
const preset = (page: Page, name: string) => list(page).locator(`[data-preset="${name}"]`)

test('a preset: saved from the chosen cards, put back in one click, Undo, renamed, deleted and back', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  await nav(page).getByRole('button', { name: /^Presets \d+$/ }).click()
  await expect(page.getByText('No presets yet.', { exact: false })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Save the chosen styles as a preset…' })).toBeDisabled()

  // Two cards chosen, saved as a preset with a note.
  await nav(page).getByRole('button', { name: /^All categories \d+$/ }).click()
  await page.getByRole('button', { name: 'Dragon', exact: true }).click()
  await page.getByRole('button', { name: 'Griffin', exact: true }).click()
  await expect(inRequest(page, 'Dragon')).toBeVisible()
  await nav(page).getByRole('button', { name: /^Presets 0$/ }).click()
  await page.getByRole('button', { name: 'Save the chosen styles as a preset…' }).click()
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
  await page.getByRole('button', { name: 'Save the chosen styles as a preset…' }).click()
  await form.getByLabel("The preset's name").fill('beasts')
  await expect(form).toContainText('There is a preset called Beasts already')
  await expect(form.getByRole('button', { name: 'Replace' })).toBeVisible()
  await form.getByRole('button', { name: 'Cancel' }).click()

  // Taken out of the request, put back by the preset in one click; Undo takes them out again.
  await page.getByRole('button', { name: 'Remove all styles' }).click()
  await expect(none(page)).toBeVisible()
  await preset(page, 'Beasts').getByRole('button', { name: 'Use it' }).click()
  await expect(inRequest(page, 'Dragon')).toBeVisible()
  await expect(inRequest(page, 'Griffin')).toBeVisible()
  await expect(notice(page)).toContainText('Added 2 styles of Beasts.')
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await expect(none(page)).toBeVisible()
  // A card already in the request is not put in twice.
  await nav(page).getByRole('button', { name: /^All categories \d+$/ }).click()
  await page.getByRole('button', { name: 'Dragon', exact: true }).click()
  await nav(page).getByRole('button', { name: /^Presets 1$/ }).click()
  await preset(page, 'Beasts').getByRole('button', { name: 'Use it' }).click()
  await expect(notice(page)).toContainText('Added 1 style of Beasts.')
  await expect(inRequest(page, 'Dragon')).toHaveCount(1)
  await expect(inRequest(page, 'Griffin')).toHaveCount(1)
  await preset(page, 'Beasts').getByRole('button', { name: 'Use it' }).click()
  await expect(notice(page)).toContainText('The styles of Beasts are chosen already.')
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
