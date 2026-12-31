import { expect, test, type Page } from '@playwright/test'

import { goTo, makeSheet, open, results, settled, sheets } from './helpers'

/* What the keyboard and a screen reader meet: the tag list, the large view, the lists of filters, the language. */

const large = (page: Page) => page.getByRole('dialog', { name: 'Picture, large' })
const inside = (page: Page) => page.evaluate(() => !!document.activeElement?.closest('[aria-label="Picture, large"]'))

test('[UI-133] with tags offered, Ctrl+Enter generates at the first press and Shift+Tab goes back', async ({ page, request }) => {
  await open(page)
  await goTo(page, 'Generate')
  const words = page.locator('textarea').first()
  const offered = page.getByRole('listbox', { name: 'Tags to put in' })
  await words.fill('')
  await words.pressSequentially('a cat, red_')
  await expect(offered).toBeVisible()
  // Which one is meant is told to who cannot see it.
  expect(await words.getAttribute('aria-controls')).toBe(await offered.getAttribute('id'))
  const first = await words.getAttribute('aria-activedescendant')
  await expect(page.locator(`[id="${first}"]`)).toHaveAttribute('aria-selected', 'true')
  await words.press('ArrowDown')
  await expect(words).not.toHaveAttribute('aria-activedescendant', first!)
  const asked = page.waitForRequest((one) => one.url().endsWith('/nyxdiffusion/sheet'))
  await words.press('Control+Enter')
  expect((await asked).postDataJSON().request.prompt).toBe('a cat, red_')
  await settled(request)
  await expect(offered).toHaveCount(0)
  await words.press('End')
  await words.pressSequentially('h')
  await expect(offered).toBeVisible()
  await words.press('Shift+Tab')
  await expect(words).toHaveValue('a cat, red_h')
  await expect(words).not.toBeFocused()
  // Without another key held it takes the tag, as before.
  await words.focus()
  await words.press('End')
  await words.press('Control+Space')
  await expect(offered).toBeVisible()
  await words.press('Tab')
  await expect(words).toHaveValue(/red hair|red_hair/)
})

test('[UI-134] the large view has the keyboard while it is open, and gives it back', async ({ page, request }) => {
  await makeSheet(request, 'a harbour at noon', 2)
  await open(page)
  await results(page)
  const id = (await sheets(request))[0].pictures[0].id
  const tile = page.locator(`button:has(img[src*="${id}"])`).first()
  await tile.focus()
  await page.keyboard.press('v')
  await expect(large(page)).toBeVisible()
  await expect.poll(() => inside(page)).toBe(true)
  for (let step = 0; step < 30; step += 1) {
    await page.keyboard.press('Tab')
    expect(await inside(page), `Tab ${step + 1}`).toBe(true)
  }
  await page.keyboard.press('Shift+Tab')
  expect(await inside(page)).toBe(true)
  await page.keyboard.press('Escape')
  await expect(large(page)).toHaveCount(0)
  await expect(tile).toBeFocused()
})

test('[UI-135] a picture shown at halfway: saving and copying it says why there is nothing yet', async ({ page, request }) => {
  await makeSheet(request, 'a harbour at night', 1)
  await page.route('**/nyxdiffusion/library', async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    const answer = await route.fetch()
    const library = await answer.json()
    for (const one of library.sheets[0].pictures) one.early = true
    await route.fulfill({ response: answer, json: library })
  })
  await open(page)
  await results(page)
  const id = (await sheets(request))[0].pictures[0].id
  await page.locator(`button:has(img[src*="${id}"])`).first().focus()
  await page.keyboard.press('v')
  await expect(large(page)).toBeVisible()
  const said = page.getByRole('status').filter({ hasText: 'still shown at halfway' })
  await expect(large(page).getByRole('button', { name: 'Download' })).toHaveAttribute('aria-disabled', 'true')
  for (const key of ['Control+s', 'Control+c']) {
    await page.keyboard.press(key)
    await expect(said.last()).toBeVisible()
  }
})

test('[I18N-008] a translation that cannot be read: the page is English and says so of itself', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('nyxdiffusion.language', 'ru'))
  for (const status of [404, 200]) {
    await page.route('**/nyxdiffusion/locale?**', (route) => route.fulfill({ status, body: 'not json' }))
    await open(page)
    await expect(page.getByRole('navigation', { name: 'Stations' })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.lang)).toBe('en')
    expect(await page.evaluate(() => localStorage.getItem('nyxdiffusion.language'))).toBe('ru')
  }
})
