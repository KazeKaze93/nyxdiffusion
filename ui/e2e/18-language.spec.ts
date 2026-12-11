import { expect, test } from '@playwright/test'

import { goTo, open } from './helpers'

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
  await expect(nav.getByRole('button', { name: 'Pick', exact: true })).toBeVisible()

  await page.getByRole('button', { name: 'Language', exact: true }).click()
  const menu = page.getByRole('menu', { name: 'Language' })
  await expect(menu).toContainText(/A translation of your own is a \.json file of texts in .*locales/)
  await expect(menu.getByRole('menuitemradio', { name: /^English/ })).toHaveAttribute('aria-checked', 'true')
  await expect(menu.getByRole('menuitemradio', { name: /^Русский/ })).toBeVisible()
  await menu.getByRole('menuitemradio', { name: /^Esperanto/ }).click()

  // The page is drawn anew in it: its texts where the file has them, English elsewhere.
  await page.waitForLoadState('load')
  await expect(nav.getByRole('button', { name: 'Elekti', exact: true })).toBeVisible()
  await expect(nav.getByRole('button', { name: 'Compare', exact: true })).toBeVisible()
  expect(await lang(page)).toBe('eo')
  await page.reload()
  await expect(nav.getByRole('button', { name: 'Elekti', exact: true })).toBeVisible()

  // A sentence the server says is in the language too, as it comes in.
  await goTo(page, 'Compose')
  await page.getByRole('button', { name: /^Reference pictures/ }).click()
  await page.getByRole('button', { name: 'walker: press to put into the request' }).click()
  await page.getByRole('button', { name: 'Set the pose by hand' }).click()
  const dialog = page.getByRole('dialog', { name: 'Set the pose by hand' })
  await expect(dialog).toContainText('La falsa gastiganto legas neniun pozon.')
  await page.keyboard.press('Escape')

  await page.getByRole('button', { name: 'Language', exact: true }).click()
  await expect(menu.getByRole('menuitemradio', { name: /^Esperanto/ })).toHaveAttribute('aria-checked', 'true')
  await menu.getByRole('menuitemradio', { name: /^English/ }).click()
  await page.waitForLoadState('load')
  await expect(nav.getByRole('button', { name: 'Pick', exact: true })).toBeVisible()
  expect(await lang(page)).toBe('en')
})
