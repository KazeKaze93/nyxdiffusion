import { expect, test } from '@playwright/test'

import { goTo, makeSheet, open } from './helpers'

test('the library finds pictures by their words, and a picture picked there is found among the picked', async ({ page, request }) => {
  await makeSheet(request, 'a library lighthouse at dusk', 2)
  await makeSheet(request, 'a library fox in the snow', 3)
  await open(page)
  await goTo(page, 'Library')
  const search = page.getByRole('search', { name: 'Search the library' })
  const tiles = page.locator('[data-found]')

  await search.getByRole('textbox', { name: 'Words' }).fill('library fox')
  await expect(page.getByText('3 pictures, the newest first.')).toBeVisible()
  await expect(tiles).toHaveCount(3)
  await search.getByRole('textbox', { name: 'Words' }).fill('library lighthouse')
  await expect(tiles).toHaveCount(2)

  // Picked from the library: it is picked on its sheet too, and the Picked filter finds it.
  const first = tiles.first()
  await first.hover()
  await first.getByRole('button', { name: 'Pick' }).click()
  await expect(first.getByRole('button', { name: 'Fix' })).toBeVisible()
  await search.getByRole('radio', { name: 'Picked' }).click()
  await expect(tiles).toHaveCount(1)
  const { pictures } = await (await request.post('/nyxdiffusion/library/search', { data: { words: 'library lighthouse', mark: 'picked' } })).json()
  expect(pictures).toHaveLength(1)

  await search.getByRole('button', { name: 'Show all' }).click()
  await expect(page.getByText(/pictures, the newest first\./)).toBeVisible()
  expect(await tiles.count()).toBeGreaterThanOrEqual(5)
})
