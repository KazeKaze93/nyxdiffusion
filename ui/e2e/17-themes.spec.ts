import { expect, test, type Page } from '@playwright/test'

import { accentTokens, contrast, hslOf, type Hsl } from '../src/lib/accent'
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
  expect(await variable(page, '--primary')).toBe('25 100% 55%')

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

test('a theme of one’s own changes the focus, what is chosen and the main action, each apart', async ({ page }) => {
  const theme = { id: 'berry', from: '', sounds: [], name: 'Berry', base: 'dark', tokens: { primary: '300 80% 60%', chosen: '120 60% 50%', ring: '60 90% 60%' } }
  await page.route('**/nyxdiffusion/themes', (route) => route.fulfill({ json: { themes: [theme], folder: 'D:/Data/themes' } }))
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await open(page)
  await goTo(page, 'Settings')
  await page.getByRole('radiogroup', { name: 'Theme' }).getByRole('radio', { name: /^Berry/ }).click()
  await expect(page.getByRole('switch', { checked: true }).first()).toHaveCSS('background-color', 'rgb(51, 204, 51)')
  await page.keyboard.press('Tab')
  expect(await page.evaluate('getComputedStyle(document.activeElement).outlineColor')).toBe('rgb(245, 245, 61)')
  await goTo(page, 'Generate')
  await page.locator('aside').last().getByLabel('Prompt', { exact: true }).fill('a harbour')
  await expect(page.locator('aside').last().getByRole('button', { name: /^Generate/ }).last()).toHaveCSS('background-color', 'rgb(235, 71, 235)')
})

test('an accent out of any colour can be read on both bases, and keeps its hue', () => {
  const read = (value: string): Hsl => {
    const [h, s, l] = value.split(' ').map(parseFloat)
    return { h, s, l }
  }
  const ground = { dark: read('224 12% 14%'), light: read('220 18% 94%') }
  for (const hex of ['#ff0000', '#00ff00', '#0000ff', '#ffff00', '#ff00ff', '#8a2be2', '#000000', '#ffffff', '#808080', '#123456', '#fefe01', '#10a0a0']) {
    for (const base of ['dark', 'light'] as const) {
      const made = accentTokens(hex, base)!
      const [chosen, words, on, soft] = ['chosen', 'chosen-text', 'chosen-foreground', 'chosen-soft'].map((name) => read(made[name]))
      const where = `${hex} on ${base}`
      expect(contrast(chosen, ground[base]), `${where}: seen`).toBeGreaterThanOrEqual(3)
      expect(contrast(words, ground[base]), `${where}: words`).toBeGreaterThanOrEqual(4.5)
      expect(contrast(words, soft), `${where}: words on the soft fill`).toBeGreaterThanOrEqual(4.5)
      expect(contrast(chosen, on), `${where}: the tick`).toBeGreaterThanOrEqual(4.5)
      expect(chosen.h, where).toBe(Math.round(hslOf(hex)!.h) % 360)
    }
  }
  for (const wrong of ['', 'red', '#fff', '#gggggg', '#1234567']) expect(accentTokens(wrong, 'dark'), wrong).toBeNull()
})

test('[STYLE-043] the hint in an empty field can be read on every ground a field stands on, in both themes', async ({ page }) => {
  const read = (value: string): Hsl => {
    const [h, s, l] = value.split(' ').map(parseFloat)
    return { h, s, l }
  }
  for (const theme of ['dark', 'light']) {
    await page.addInitScript((one) => localStorage.setItem('nyxdiffusion.theme', one), theme)
    await open(page)
    expect(await dark(page)).toBe(theme === 'dark')
    const hint = read(await variable(page, '--placeholder'))
    for (const ground of ['card', 'sunken', 'background', 'raised', 'popover'])
      expect(contrast(hint, read(await variable(page, `--${ground}`))), `${theme}: on ${ground}`).toBeGreaterThanOrEqual(4.5)
    // Never taken for what was typed.
    expect(contrast(hint, read(await variable(page, '--foreground'))), `${theme}: beside typed words`).toBeGreaterThanOrEqual(2.8)
    // What the fields of a panel really take.
    await goTo(page, 'Generate')
    const drawn = await page.locator('aside textarea').first().evaluate((one) => {
      const home = one.ownerDocument
      const probe = home.body.appendChild(home.createElement('i'))
      probe.style.color = 'hsl(var(--placeholder))'
      const style = home.defaultView!.getComputedStyle
      const own = style(probe).color
      probe.remove()
      return [style(one, '::placeholder').color, own]
    })
    expect(drawn[0], theme).toBe(drawn[1])
  }
})

test('a kept accent goes over a theme; the logo and the main button stay', async ({ page }) => {
  const theme = { id: 'berry', from: '', sounds: [], name: 'Berry', base: 'dark', tokens: { primary: '300 80% 60%', chosen: '120 60% 50%' } }
  await page.route('**/nyxdiffusion/themes', (route) => route.fulfill({ json: { themes: [theme], folder: 'D:/Data/themes' } }))
  await open(page)
  const moon = () => page.locator('.fill-brand').first().evaluate(`(one) => getComputedStyle(one).fill`)
  const logo = await moon()
  await page.evaluate(`localStorage.setItem('nyxdiffusion.accent', '#8a2be2')`)
  await page.reload()
  expect(await variable(page, '--chosen')).toBe(accentTokens('#8a2be2', 'dark')!.chosen)
  expect(await variable(page, '--primary')).toBe('25 100% 55%')

  await goTo(page, 'Settings')
  await page.getByRole('radiogroup', { name: 'Theme' }).getByRole('radio', { name: /^Berry/ }).click()
  expect(await variable(page, '--primary')).toBe('300 80% 60%')
  expect(await variable(page, '--chosen')).toBe(accentTokens('#8a2be2', 'dark')!.chosen)
  await page.evaluate(`localStorage.setItem('nyxdiffusion.accent', 'rubbish')`)
  await page.reload()
  expect(await variable(page, '--chosen'), 'an accent that is no colour is as none').toBe('120 60% 50%')
  expect(await moon(), 'the moon of the logo').toBe(logo)
})

test('[STYLE-001] an accent is picked in Appearance: ready, of one’s own, kept, and given back to the theme', async ({ page }) => {
  await open(page)
  await goTo(page, 'Settings')
  const accents = page.getByRole('group', { name: 'Accent colour' })
  const theme = accents.getByRole('button', { name: 'As in the theme' })
  const before = await variable(page, '--chosen')
  await expect(theme).toHaveAttribute('aria-pressed', 'true')

  await accents.getByRole('button', { name: 'Pink' }).click()
  await expect(accents.getByRole('button', { name: 'Pink' })).toHaveAttribute('aria-pressed', 'true')
  await expect(theme).toHaveAttribute('aria-pressed', 'false')
  const pink = await variable(page, '--chosen')
  expect(pink).not.toBe(before)
  expect(await variable(page, '--primary')).toBe('25 100% 55%')

  // Another theme keeps it, fitted to its base; so does a reload.
  await page.getByRole('radiogroup', { name: 'Theme' }).getByRole('radio', { name: /^Light/ }).click()
  expect(await variable(page, '--chosen')).not.toBe(pink)
  await accents.getByLabel('Another colour').fill('#8a2be2')
  expect(await variable(page, '--chosen')).toBe(accentTokens('#8a2be2', 'light')!.chosen)
  await expect(accents.locator('[aria-pressed="true"]')).toHaveCount(0)
  await page.reload()
  await expect(accents.getByLabel('Another colour')).toHaveValue('#8a2be2')
  expect(await variable(page, '--chosen')).toBe(accentTokens('#8a2be2', 'light')!.chosen)

  await theme.click()
  await page.getByRole('radiogroup', { name: 'Theme' }).getByRole('radio', { name: /^Dark/ }).click()
  expect(await variable(page, '--chosen')).toBe(before)
  await page.reload()
  await expect(theme).toHaveAttribute('aria-pressed', 'true')
  expect(await variable(page, '--chosen')).toBe(before)
})
