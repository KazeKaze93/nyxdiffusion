import { expect, test } from '@playwright/test'

import { current, makeSheet, open, sheets, station } from './helpers'

const field = { name: 'Station, tool, action or setting' }

test('[UI-031] quick find goes to a station, a setting and a tool from the keyboard', async ({ page }) => {
  await open(page)
  await page.keyboard.press('Control+KeyK')
  const box = page.getByRole('dialog', { name: 'Quick find' })
  await expect(box.getByRole('combobox', field)).toBeFocused()

  // Settings answer too; the name itself comes before a line that only mentions the word.
  await box.getByRole('combobox', field).fill('libr')
  await expect(box.getByRole('option').first()).toContainText('Library')
  await expect(box.getByRole('option').first()).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Enter')
  await expect(box).toBeHidden()
  await expect(current(page)).toHaveText('Library')

  // A setting is brought into sight in its own section, also from another section of Settings.
  await page.keyboard.press('Control+KeyK')
  await box.getByRole('combobox', field).fill('interface animation')
  await page.keyboard.press('Enter')
  await expect(page.locator('[data-setting="motion"]')).toHaveClass(/nx-found/)
  await expect(page.locator('[data-setting="motion"]')).toBeInViewport()
  await page.keyboard.press('Control+KeyK')
  await box.getByRole('combobox', field).fill('storage')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Storage', exact: true })).toHaveAttribute('aria-current', 'page')

  // What was found last stands first before anything is typed.
  await page.keyboard.press('Control+KeyK')
  const lately = box.getByRole('group', { name: 'Used lately' }).getByRole('option')
  await expect(lately).toHaveCount(3)
  await expect(lately.first()).toContainText('Storage')
  await page.keyboard.press('Escape')
  await expect(box).toBeHidden()
})

test('[UI-032] quick find: the wrong layout, arrows, nothing found, what cannot be opened', async ({ page }) => {
  await page.route('**/nyxdiffusion/library', (route) => route.fulfill({ json: { sheets: [], tray: [] } }))
  await open(page)
  await station(page, 'Generate').click()
  await page.getByRole('button', { name: 'Quick find' }).click()
  const box = page.getByRole('dialog', { name: 'Quick find' })
  const input = box.getByRole('combobox', field)

  // "library" typed with the Russian layout on.
  await input.fill('дшикфкн')
  await expect(box.getByRole('option').first()).toContainText('Library')

  // An ending that differs is no hindrance.
  await input.fill('themes')
  await expect(box.getByRole('group', { name: 'Actions' }).getByRole('option')).toContainText('light theme')

  await input.fill('zzqq')
  await expect(box.getByRole('option')).toHaveCount(0)
  await expect(box.getByText('Nothing found.')).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(box).toBeVisible()

  await input.fill('theme')
  const chosen = box.locator('[aria-selected=true]')
  const first = await chosen.textContent()
  await page.keyboard.press('ArrowDown')
  await expect(chosen).toHaveCount(1)
  expect(await chosen.textContent()).not.toBe(first)
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('ArrowUp')
  await expect(box.getByRole('option').last()).toHaveAttribute('aria-selected', 'true')
  await expect(box.getByRole('option').last()).toBeInViewport()

  // Fix without a picture says why, and the page stays where it was.
  await input.fill('anatomy')
  const tool = box.getByRole('group', { name: 'Fix tools' }).getByRole('option').first()
  await expect(tool).toHaveAttribute('aria-disabled', 'true')
  await expect(tool).toContainText('Pick a picture first')
  await tool.click({ force: true })
  await page.keyboard.press('Enter')
  await expect(box).toBeVisible()
  await page.keyboard.press('Control+KeyK')
  await expect(box).toBeHidden()
  await expect(current(page)).toHaveText('Generate')
})

test('[UI-033] quick find does not open over another window', async ({ page }) => {
  await open(page)
  await page.keyboard.press('Control+KeyK')
  const box = page.getByRole('dialog', { name: 'Quick find' })
  await box.getByRole('combobox', field).fill('comic page')
  await expect(box.getByRole('option').first()).toContainText('Make a comic page')
  await page.keyboard.press('Escape')
  await page.evaluate(() => {
    const other = document.createElement('div')
    other.setAttribute('role', 'dialog')
    other.dataset.state = 'open'
    document.body.append(other)
  })
  await page.keyboard.press('Control+KeyK')
  await expect(box).toHaveCount(0)
})

test('[UI-034] quick find opens a tool of Fix on the picked picture and changes the theme', async ({ page, request }) => {
  await makeSheet(request, 'a lighthouse', 1)
  const [sheet] = await sheets(request)
  await request.post('/nyxdiffusion/mark', { data: { id: sheet.pictures[0].id, picked: true } })
  await open(page)
  await page.keyboard.press('Control+KeyK')
  const input = page.getByRole('dialog', { name: 'Quick find' }).getByRole('combobox', field)
  await input.fill('outpaint')
  await page.keyboard.press('Enter')
  await expect(current(page)).toHaveText('Fix')
  await expect(page.getByRole('group', { name: 'Tool of the Fix station' }).locator('[aria-pressed=true]')).toHaveText('Outpaint')

  const html = page.locator('html')
  const dark = await html.evaluate((node) => getComputedStyle(node).colorScheme)
  await page.keyboard.press('Control+KeyK')
  await input.fill('switch theme')
  await page.keyboard.press('Enter')
  await expect.poll(() => html.evaluate((node) => getComputedStyle(node).colorScheme)).not.toBe(dark)
})
