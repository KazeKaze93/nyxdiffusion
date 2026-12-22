import { expect, test, type Page } from '@playwright/test'

import { goTo, open } from './helpers'

const dark = (page: Page) => page.evaluate(`document.documentElement.classList.contains('dark')`) as Promise<boolean>
const variable = (page: Page, name: string) =>
  page.evaluate(`getComputedStyle(document.documentElement).getPropertyValue('${name}').trim()`) as Promise<string>

test('the theme: dark at first, light, one of your own, and the system’s, kept after a reload', async ({ page }) => {
  await open(page)
  expect(await dark(page)).toBe(true)
  // The theme is chosen in Settings › Appearance, which Settings opens on.
  await goTo(page, 'Settings')
  const menu = page.getByRole('radiogroup', { name: 'Theme' })
  const choose = async (name: string) => {
    await menu.getByRole('radio', { name: new RegExp(`^${name}`) }).click()
  }

  await choose('Light')
  expect(await dark(page)).toBe(false)
  await page.reload()
  expect(await dark(page)).toBe(false)

  // A theme of one's own sets its colours over its base, and says where such a file goes. The
  // page opens again on Settings, where it was.
  await expect(page.getByRole('button', { name: 'About: Theme' })).toHaveAttribute('title', /A theme of your own is a \.json file of colours in .*themes/)
  await expect(page.locator('[data-no-own-theme]')).toHaveCount(0)
  await expect(menu.getByRole('radio', { name: /^Light/ })).toHaveAttribute('aria-checked', 'true')
  await menu.getByRole('radio', { name: /^Sea/ }).click()
  expect(await variable(page, '--primary')).toBe('199 89% 48%')
  expect(await dark(page)).toBe(false)
  await page.reload()
  expect(await variable(page, '--primary')).toBe('199 89% 48%')

  // Back to a built-in one: its colours are its own again.
  await choose('Dark')
  expect(await dark(page)).toBe(true)
  expect(await variable(page, '--primary')).toBe('24 95% 56%')

  // The system's, followed while it changes.
  await page.emulateMedia({ colorScheme: 'light' })
  await choose('Like the system')
  expect(await dark(page)).toBe(false)
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect.poll(() => dark(page)).toBe(true)
})

test('with no theme of its own, Appearance says there is none and where one goes', async ({ page }) => {
  await page.route('**/nyxdiffusion/themes', (route) => route.fulfill({ json: { themes: [], folder: 'D:/Data/themes' } }))
  await open(page)
  await goTo(page, 'Settings')
  await expect(page.locator('[data-no-own-theme]')).toHaveText('No theme of your own yet.')
  await expect(page.getByRole('button', { name: 'About: Theme' })).toHaveAttribute('title', 'A theme of your own is a .json file of colours in D:/Data/themes, or in an add-on’s themes folder. It shows here under the others.')
  await expect(page.getByRole('radiogroup', { name: 'Theme' }).getByRole('radio')).toHaveCount(3)
})
