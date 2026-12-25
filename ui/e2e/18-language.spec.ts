import fs from 'node:fs'
import { expect, test } from '@playwright/test'

import { oldNames, termFaults } from '../scripts/terms.mjs'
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

test('[I18N-001] one name for one thing: another name for a term is a fault, in every built-in translation', () => {
  const terms = [{ term: 'Layout', in: '\\blayouts?\\b', old: ['Arrangement'], 'zh-CN': { say: '布局', never: '版式' }, except: ['The layout of the picture'] }]
  expect(termFaults(terms, 'zh-CN', { Layouts: '布局', 'The layout of the picture': '构图', Save: '保存', 'My layout': '' })).toEqual([])
  expect(termFaults(terms, 'zh-CN', { Layout: '版式' })).toHaveLength(1)
  expect(termFaults(terms, 'zh-CN', { Layout: '布局（版式）' })).toHaveLength(1)
  expect(termFaults(terms, 'ru', { Layout: 'Макет' })).toEqual([])
  expect(oldNames(terms, ['Layout', 'The layout of the picture'])).toEqual([])
  expect(oldNames(terms, ['Arrangement', 'The layout of the picture'])).toHaveLength(1)
  expect(oldNames(terms, ['Layout'])).toHaveLength(1)
  const real = JSON.parse(fs.readFileSync('scripts/terms.json', 'utf8'))
  for (const code of ['ru', 'zh-CN'])
    expect(termFaults(real, code, JSON.parse(fs.readFileSync(`../nyxdiffusion/locales/${code}.json`, 'utf8')).strings)).toEqual([])
})
