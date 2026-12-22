import { expect, test } from '@playwright/test'

import { goTo, makeSheet, open } from './helpers'

test('the library finds pictures by their words, and a picture picked there is found among the picked', async ({ page, request }) => {
  await makeSheet(request, 'a library lighthouse at dusk', 2)
  await makeSheet(request, 'a library fox in the snow', 3)
  await open(page)
  await goTo(page, 'Library')
  const search = page.getByRole('search', { name: 'Search the library' })
  const tiles = page.locator('[data-found]')

  await search.getByRole('textbox', { name: 'Prompt' }).fill('library fox')
  await expect(page.getByText('3 pictures, the newest first.')).toBeVisible()
  await expect(tiles).toHaveCount(3)
  await search.getByRole('textbox', { name: 'Prompt' }).fill('library lighthouse')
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

test('the filters are one kind of button: in use it turns blue with an ×; dates come from the app’s own calendar', async ({ page, request }) => {
  await makeSheet(request, 'a filtered teapot', 2)
  await open(page)
  await goTo(page, 'Library')
  const search = page.getByRole('search', { name: 'Search the library' })
  const tiles = page.locator('[data-found]')
  // No date field of the system.
  await expect(search.locator('input[type="date"]')).toHaveCount(0)

  // A checkpoint chosen from its list: the button says it, turns to `chosen`, and gets an ×.
  const checkpoint = search.getByRole('button', { name: /^Checkpoint: / })
  await expect(checkpoint).toHaveAccessibleName('Checkpoint: Any')
  await checkpoint.click()
  const list = page.getByRole('listbox', { name: 'Checkpoint' })
  await expect(list.getByRole('option', { name: /^Any/ })).toHaveAttribute('aria-selected', 'true')
  const name = (await list.getByRole('option').nth(1).locator('span').first().textContent())!.trim()
  await list.getByRole('option').nth(1).click()
  await expect(checkpoint).toHaveAccessibleName(`Checkpoint: ${name}`)
  const chosen = await page.evaluate(
    "(() => { const probe = document.createElement('div'); probe.style.color = 'hsl(' + getComputedStyle(document.documentElement).getPropertyValue('--chosen').trim() + ')'; document.body.append(probe); const colour = getComputedStyle(probe).color; probe.remove(); return colour })()",
  )
  await expect(checkpoint).toHaveCSS('border-top-color', chosen as string)
  await search.getByRole('button', { name: 'Clear the filter Checkpoint' }).click()
  await expect(checkpoint).toHaveAccessibleName('Checkpoint: Any')
  await expect(search.getByRole('button', { name: 'Clear the filter Checkpoint' })).toHaveCount(0)

  // Dates: a first click the start, a second the end, in either order; quick ranges at the foot.
  const made = search.getByRole('button', { name: /^Made: / })
  await made.click()
  const today = new Date()
  const longName = (date: Date) => date.toLocaleDateString('en', { day: 'numeric', month: 'long', year: 'numeric' })
  await page.getByRole('button', { name: 'Today', exact: true }).click()
  await expect(made).not.toHaveAccessibleName('Made: Any')
  await expect(page.getByRole('button', { name: longName(today), exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(tiles.first()).toBeVisible()
  // Yesterday to tomorrow (the end given first): today's pictures are inside the range.
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1)
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1)
  await page.getByRole('button', { name: 'All time', exact: true }).click()
  await expect(made).toHaveAccessibleName('Made: Any')
  const show = async (date: Date) => {
    // The month of the day may be another one than shown.
    for (let step = 0; step < 2 && !(await page.getByRole('button', { name: longName(date), exact: true }).count()); step++) {
      await page.getByRole('button', { name: date > today ? 'The month after' : 'The month before' }).click()
    }
  }
  await show(tomorrow)
  await page.getByRole('button', { name: longName(tomorrow), exact: true }).click()
  await show(yesterday)
  await page.getByRole('button', { name: longName(yesterday), exact: true }).click()
  await expect(page.getByRole('button', { name: longName(yesterday), exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('button', { name: longName(tomorrow), exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(tiles.first()).toBeVisible()
  await page.keyboard.press('Escape')
  await search.getByRole('button', { name: 'Clear the filter Made' }).click()
  await expect(made).toHaveAccessibleName('Made: Any')

  // A range in the past only: nothing of today.
  await made.click()
  const lastYear = new Date(today.getFullYear() - 1, today.getMonth(), 1)
  for (let step = 0; step < 12; step++) await page.getByRole('button', { name: 'The month before' }).click()
  await page.getByRole('button', { name: longName(lastYear), exact: true }).click()
  await page.getByRole('button', { name: longName(new Date(lastYear.getFullYear(), lastYear.getMonth(), 2)), exact: true }).click()
  await page.keyboard.press('Escape')
  await expect(page.getByText('No saved picture matches.')).toBeVisible()
})
