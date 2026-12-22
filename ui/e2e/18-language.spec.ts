import { expect, test } from '@playwright/test'

import { goTo, open, tab } from './helpers'

const CARD = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABgAAAAgCAIAAACHPC9vAAAAQUlEQVR4nGM8YaPBQA3ARBVTGEYNGpqBzYIppLHlBDE6b/hY0MRFTKMGEQSjYUQYjIbRiA4jxtEKkiAYfLFGNYMAVq8FmcVXzlIAAAAASUVORK5CYII=',
  'base64',
)

const lang = (page: import('@playwright/test').Page) => page.evaluate(`document.documentElement.lang`) as Promise<string>

test('the language: English at first, a translation of one’s own with English where it has no text, kept after a reload', async ({ page, request }) => {
  expect((await request.post('/nyxdiffusion/references/add?name=walker.png', { data: CARD })).ok()).toBe(true)
  await open(page)
  expect(await lang(page)).toBe('en')
  const nav = page.getByRole('navigation', { name: 'Stations' })
  await expect(nav.getByRole('button', { name: 'Generate', exact: true })).toBeVisible()

  // The language is chosen in Settings › Appearance, which Settings opens on.
  await goTo(page, 'Settings')
  const menu = page.getByRole('radiogroup', { name: 'Language' })
  await expect(page.getByRole('button', { name: 'About: Language' })).toHaveAttribute('title', /A custom translation is a \.json file in .*locales/)
  await expect(menu.getByRole('radio', { name: /^English/ })).toHaveAttribute('aria-checked', 'true')
  await expect(menu.getByRole('radio', { name: /^Русский/ })).toBeVisible()
  await menu.getByRole('radio', { name: /^Esperanto/ }).click()

  // The page is drawn anew in it: its texts where the file has them, English elsewhere.
  await page.waitForLoadState('load')
  await expect(nav.getByRole('button', { name: 'Verki', exact: true })).toBeVisible()
  await expect(nav.getByRole('button', { name: 'X/Y/Z plot', exact: true })).toBeVisible()
  expect(await lang(page)).toBe('eo')
  await page.reload()
  await expect(nav.getByRole('button', { name: 'Verki', exact: true })).toBeVisible()

  // A sentence the server says is in the language too, as it comes in.
  await nav.getByRole('button', { name: 'Verki', exact: true }).click()
  await tab(page, 'Styles').click()
  await page.getByRole('button', { name: /^Reference images/ }).click()
  await page.getByRole('button', { name: 'walker: press to use it' }).click()
  await page.getByRole('button', { name: 'Set the pose by hand' }).click()
  const dialog = page.getByRole('dialog', { name: 'Set the pose by hand' })
  await expect(dialog).toContainText('La falsa gastiganto legas neniun pozon.')
  await page.keyboard.press('Escape')

  await nav.locator('button[title^="Language and theme"]').click()
  await expect(menu.getByRole('radio', { name: /^Esperanto/ })).toHaveAttribute('aria-checked', 'true')
  await menu.getByRole('radio', { name: /^English/ }).click()
  await page.waitForLoadState('load')
  await expect(nav.getByRole('button', { name: 'Generate', exact: true })).toBeVisible()
  expect(await lang(page)).toBe('en')
})
