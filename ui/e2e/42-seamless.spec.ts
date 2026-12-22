import { expect, test, type Page } from '@playwright/test'

import { goTo, open, settled } from './helpers'

// ROADMAP 369: a seamless tile and a 360° panorama asked for in the request form, said in the
// summary of the settings and kept in the picture's params.
test.describe.configure({ mode: 'serial' })

const panel = (page: Page) => page.locator('aside:not([aria-label="The chosen model"])').first()
const form = (page: Page) => page.getByRole('dialog', { name: 'Prompt and settings' })
const settingsButton = (page: Page) => panel(page).getByRole('button', { name: /^Generation settings: / })
const makeButton = (page: Page) => page.getByRole('button', { name: /^Generate / })

test('Seamless tile: off, a tile, a panorama; kept with the picture', async ({ page, request }) => {
  await open(page)
  await goTo(page, 'Generate')
  const off = panel(page).getByRole('button', { name: 'Remove regions' })
  if (await off.count()) await off.click()
  await panel(page).getByLabel('Prompt', { exact: true }).fill('a valley under snowy peaks')
  await settingsButton(page).click()
  const field = form(page).locator('[data-field="seamless"]')
  await expect(field.getByRole('radio', { name: 'Off' })).toHaveAttribute('aria-checked', 'true')
  await field.getByRole('radio', { name: '360° panorama' }).click()
  await expect(field.getByRole('radio', { name: '360° panorama' })).toHaveAttribute('aria-checked', 'true')
  await expect(settingsButton(page)).toHaveAccessibleName(/360° panorama/)
  await settingsButton(page).click()
  await makeButton(page).click()
  // The sheet's picture keeps what it was made with.
  await expect
    .poll(async () => {
      await settled(request)
      const library = await (await request.get('/nyxdiffusion/library')).json()
      return library.sheets.flatMap((sheet: { pictures: { params: { prompt?: string; seamless?: unknown } }[] }) => sheet.pictures)
        .filter((one: { params: { prompt?: string } }) => (one.params.prompt ?? '').includes('a valley under snowy peaks'))
        .map((one: { params: { seamless?: unknown } }) => one.params.seamless)
    }, { timeout: 30000 })
    .toContain('across')

  // A tile, then off again: the summary says so.
  await goTo(page, 'Generate')
  await settingsButton(page).click()
  await field.getByRole('radio', { name: 'Tile' }).click()
  await expect(settingsButton(page)).toHaveAccessibleName(/seamless/)
  await field.getByRole('radio', { name: 'Off' }).click()
  await expect(settingsButton(page)).not.toHaveAccessibleName(/seamless|360°/)
})
