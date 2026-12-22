import { expect, test, type Page } from '@playwright/test'

import { goTo, notice, open, zipOf } from './helpers'

// Add-ons (handoff: REPORT_40 §6): a .zip of data is shown before it is added, its pack is on
// Compose while it is on and gone when it is off, and one with a script in it is refused.

const ADDON = {
  'nyxdiffusion-addon.json': JSON.stringify({ id: 'quiet-places', name: 'Quiet places', version: '1.0', author: 'Tester', api: 1 }),
  'cards/quiet.csv': '"name","prompt","negative_prompt","description","category"\r\n"PLACE_Reading_room","reading room, tall shelves","","","PLACE"\r\n',
}

const pick = (page: Page, name: string, files: Record<string, string>) =>
  page.locator('input[type=file][accept^=".zip"]').setInputFiles({ name, mimeType: 'application/zip', buffer: zipOf(files) })
const packs = (page: Page) => page.getByRole('navigation', { name: 'Style packs' })

test('an add-on: shown first, added, on Compose while on, gone when off and deleted', async ({ page }) => {
  await open(page)
  await goTo(page, 'Add-ons')

  // One with a script in it is refused, and says which file.
  await pick(page, 'bad.zip', { ...ADDON, 'cards/run.py': 'print(1)' })
  await expect(page.getByText(/cards\/run\.py/)).toBeVisible()

  await pick(page, 'quiet.zip', ADDON)
  await expect(page.locator('aside')).toContainText('1 pack (1 style)')
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(notice(page)).toContainText('Added “Quiet places”')
  const card = page.getByRole('article', { name: 'Quiet places' })
  await expect(card.getByRole('switch')).toHaveAttribute('data-state', 'checked')

  await goTo(page, 'Generate')
  await expect(packs(page).getByRole('button', { name: /^quiet-places\/quiet \d+$/ })).toBeVisible()

  await goTo(page, 'Add-ons')
  await card.getByRole('switch').click()
  await expect(card.getByRole('switch')).toHaveAttribute('data-state', 'unchecked')
  await goTo(page, 'Generate')
  await expect(packs(page).getByRole('button', { name: /^quiet-places\// })).toHaveCount(0)

  await goTo(page, 'Add-ons')
  await card.getByRole('button', { name: 'Delete', exact: true }).click()
  await card.getByRole('button', { name: 'Delete for good' }).click()
  await expect(page.getByText(/^No add-ons yet/)).toBeVisible()
})
