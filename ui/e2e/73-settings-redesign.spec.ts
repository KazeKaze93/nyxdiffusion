import { readFileSync } from 'node:fs'

import { expect, test, type Page, type Route } from '@playwright/test'

import { choose, current, goTo, notice, open } from './helpers'

// Settings as redesigned: a search through every setting, parts dragged to
// their place, quick choices of the generation fields, layouts of the app (from the logo too), a
// drawing of what the settings make, themes and tag lists taken in as files, fonts in their own
// letters.
test.describe.configure({ mode: 'serial' })

const nav = (page: Page) => page.getByRole('navigation', { name: 'Settings' })
const rail = (page: Page) => page.getByRole('navigation', { name: 'Stations' })
const row = (page: Page, id: string) => page.locator(`li[data-part="${id}"]`)
const section = async (page: Page, name: string) => {
  if ((await current(page).textContent()) !== 'Settings') await goTo(page, 'Settings')
  await nav(page).getByRole('button', { name, exact: true }).click()
}

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' })
  await page.request.post('/nyxdiffusion/setup', { data: { setup: null } })
})

test('the search finds a section, a part of a panel and a setting, and brings it into sight', async ({ page }) => {
  await open(page)
  await goTo(page, 'Settings')
  const find = nav(page).getByRole('searchbox', { name: 'Search settings' })
  const found = nav(page).getByRole('list', { name: 'Found settings' })
  await find.fill('puppet')
  await expect(found.getByRole('button')).toHaveText(['Puppet warpFix tools'])
  await found.getByRole('button').click()
  await expect(row(page, 'warp')).toBeInViewport()
  await expect(row(page, 'warp')).toHaveClass(/nx-found/)
  await expect(row(page, 'warp')).not.toHaveClass(/nx-found/)
  // By a word of another setting's description, and a setting inside a section.
  await find.fill('  START screen ')
  await found.getByRole('button', { name: 'Start screen' }).click()
  await expect(page.locator('[data-setting="start"]')).toHaveClass(/nx-found/)
  await find.fill('zzz')
  await expect(nav(page).getByRole('status')).toHaveText('Nothing found.')
  await find.fill('')
  await expect(nav(page).getByRole('group')).toHaveCount(3)
})

test('a part is dragged to its place inside its group only; the preview follows', async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 900 })
  await open(page)
  await section(page, 'Stations')
  const preview = page.getByRole('complementary', { name: 'Preview' })
  const order = () => preview.locator('[data-preview]').evaluateAll((all) => all.map((one) => one.getAttribute('data-preview')))
  const handle = (id: string) => row(page, id).locator('[draggable]')
  await handle('video').dragTo(row(page, 'compare'), { targetPosition: { x: 60, y: 4 } })
  await expect.poll(async () => (await order()).slice(2, 5)).toEqual(['video', 'compare', 'letter'])
  await expect(rail(page).locator('[data-group="beside"] button').first()).toHaveText('Video')
  // Not into another group, and the path has no handle.
  const before = await order()
  await handle('video').dragTo(row(page, 'recipes'))
  expect(await order()).toEqual(before)
  await expect(handle('compose')).toHaveCount(0)
  // Hidden, it leaves the drawing.
  await row(page, 'compare').getByRole('switch', { name: 'Show X/Y/Z plot' }).click()
  await expect(preview.locator('[data-preview="compare"]')).toHaveCount(0)
})

test('the generation fields by a quick choice; one changed by hand makes it custom', async ({ page }) => {
  await open(page)
  await section(page, 'Generation fields')
  const shown = page.getByRole('combobox', { name: 'Fields shown' })
  await expect(shown).toHaveText('All')
  await choose(page, shown, 'Minimal')
  await expect(row(page, 'sampler').getByRole('switch')).not.toBeChecked()
  await expect(row(page, 'steps').getByRole('switch')).toBeChecked()
  await choose(page, shown, 'Standard')
  await expect(row(page, 'sampler').getByRole('switch')).toBeChecked()
  await expect(row(page, 'vae').getByRole('switch')).not.toBeChecked()
  await row(page, 'steps').getByRole('switch').click()
  await expect(shown).toHaveText('Custom')
})

test('the layouts of the app, from Settings and from the logo; the one before can be had back', async ({ page }) => {
  await open(page)
  await section(page, 'Layouts')
  const built = page.getByRole('list', { name: 'Layouts of the app' })
  await expect(built.getByRole('button')).toHaveCount(5)
  await expect(built.getByRole('button', { name: /^Standard/ })).toHaveAttribute('aria-pressed', 'true')
  await built.getByRole('button', { name: /^Comics/ }).click()
  await expect(rail(page).locator('[data-group="beside"] button')).toHaveText(['Letter'])
  await expect(notice(page)).toContainText('Layout: Comics')
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await expect(built.getByRole('button', { name: /^Standard/ })).toHaveAttribute('aria-pressed', 'true')

  await rail(page).getByRole('button', { name: 'Layouts' }).click()
  const menu = page.getByRole('menu', { name: 'Layouts' })
  await expect(menu.getByRole('menuitemradio', { name: /^Standard/ })).toBeChecked()
  await menu.getByRole('menuitemradio', { name: /^Researcher/ }).click()
  await expect(menu).toHaveCount(0)
  await expect(rail(page).locator('[data-group="beside"] button')).toHaveText(['X/Y/Z plot'])
  await goTo(page, 'Generate')
  await rail(page).getByRole('button', { name: 'Layouts' }).click()
  await menu.getByRole('button', { name: 'Manage layouts' }).click()
  await expect(nav(page).locator('[aria-current]')).toHaveText('Layouts')
})

test('a theme taken in as a file is worn at once; a file that is none is refused', async ({ page }) => {
  await open(page)
  await section(page, 'Appearance')
  const themes = page.getByRole('radiogroup', { name: 'Theme' })
  const file = page.getByLabel('Theme file')
  await file.setInputFiles({ name: 'words.json', mimeType: 'application/json', buffer: Buffer.from('{"a": 1}') })
  await expect(page.getByRole('alert')).toContainText('This file is not a theme')
  const theme = { name: 'Dusk', base: 'dark', tokens: { primary: '#ff0055' } }
  await file.setInputFiles({ name: 'dusk e2e.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(theme)) })
  await expect(themes.getByRole('radio', { name: 'Dusk' }).first()).toBeChecked()
  await expect(page.locator('html')).toHaveAttribute('style', /--primary/)
  // Its picture is in its own colours, whatever the page is in.
  await themes.getByRole('radio', { name: 'Light', exact: true }).click()
  await expect(themes.getByRole('radio', { name: 'Dusk' }).first().locator('.bg-primary').first()).toHaveCSS('background-color', 'rgb(255, 0, 85)')
  await themes.getByRole('radio', { name: 'Dark', exact: true }).click()
  // The start screens are drawn; played again, they start over.
  await expect(page.locator('[data-start]')).toHaveCount(3)
  await expect(page.locator('.nx-start-spark')).toHaveCount(3)
  await page.getByRole('radio', { name: 'No effect' }).click()
  await expect(page.locator('.nx-start-spark')).toHaveCount(0)
  await page.getByRole('radio', { name: 'Spark' }).click()
})

test('a sound of one event off, the others stay on', async ({ page }) => {
  await open(page)
  await section(page, 'Sounds')
  const one = page.getByRole('switch', { name: 'Sound: A picture picked' })
  await expect(one).toBeDisabled()
  await page.getByRole('switch', { name: 'Play sounds' }).click()
  await one.click()
  await page.reload()
  await section(page, 'Sounds')
  await expect(one).not.toBeChecked()
  await expect(page.getByRole('switch', { name: 'Sound: A job done' })).toBeChecked()
  await one.click()
  await page.getByRole('switch', { name: 'Play sounds' }).click()
})

test('tag lists: one added, switched off and on, and what is no list refused', async ({ page }) => {
  await open(page)
  await section(page, 'Tag suggestions')
  const file = page.getByLabel('Tag list file')
  await file.setInputFiles({ name: 'empty.csv', mimeType: 'text/csv', buffer: Buffer.from('\n') })
  await expect(page.getByRole('alert')).toContainText('No tags in this file.')
  await file.setInputFiles({ name: 'e2e mine.csv', mimeType: 'text/csv', buffer: Buffer.from('zz_lantern,0,500,"zz_lamp"\nzz_boat,0,90,\n') })
  const list = page.getByRole('list', { name: 'Tag lists' }).getByRole('listitem', { name: /^e2e mine/ }).last()
  await expect(list).toContainText('2 tags')
  const offered = async () => ((await (await page.request.get('/nyxdiffusion/tags/list')).json()) as { tags: [string][] }).tags.some(([name]) => name === 'zz_boat')
  expect(await offered()).toBe(true)
  await list.getByRole('switch').click()
  await expect(list.getByRole('switch')).not.toBeChecked()
  await expect.poll(offered).toBe(false)
  await list.getByRole('switch').click()
  await expect.poll(offered).toBe(true)
})

test('fonts: the same words in each one’s letters, the words of one’s own, favourites and installed', async ({ page }) => {
  const asked: URLSearchParams[] = []
  const samples: string[] = []
  const font = (id: string, family: string, subsets: string[], fetched = false) => ({ id, family, category: 'display', subsets, weights: [400], styles: ['normal'], variable: false, license: 'OFL-1.1', fetched })
  const all = [font('bangers', 'Bangers', ['latin']), font('comic-neue', 'Comic Neue', ['latin', 'cyrillic', 'latin-ext']), font('roboto-slab', 'Roboto Slab', ['latin'], true)]
  await page.route('**/nyxdiffusion/fonts/catalog?*', (route: Route) => {
    const query = new URL(route.request().url()).searchParams
    asked.push(query)
    const ids = query.get('ids')?.split(',')
    const fonts = all.filter((one) => (!ids || ids.includes(one.id)) && (query.get('fetched') !== '1' || one.fetched) && (!query.get('subset') || one.subsets.includes(query.get('subset')!)))
    return route.fulfill({ json: { fonts, total: fonts.length } })
  })
  // Any font will do as the sample: the page reads its kind from its bytes.
  const own = readFileSync(new URL('../../fonts/bundled/BadScript-Regular.ttf', import.meta.url))
  await page.route('**/nyxdiffusion/fonts/sample?*', async (route: Route) => {
    const query = new URL(route.request().url()).searchParams
    samples.push(`${query.get('id')}:${query.get('subset')}`)
    if (query.get('id') === 'bangers') return route.fulfill({ status: 502, json: { error: 'no' } })
    return route.fulfill({ body: own, contentType: 'font/woff2' })
  })
  await open(page)
  await section(page, 'Fonts')
  const list = page.getByRole('list', { name: 'Fonts' })
  const item = (name: string) => list.getByRole('listitem', { name })
  await expect(item('Comic Neue').locator('[data-sample="shown"]')).toHaveText('Sphinx of black quartz, judge my vow')
  await expect(item('Comic Neue').locator('[data-sample]')).toHaveCSS('font-family', /sample comic-neue/)
  await expect(item('Comic Neue')).toContainText('Latin, Cyrillic, Latin (extended)')
  // One whose cut cannot be had is still named.
  await expect(item('Bangers')).toContainText('Bangers')
  expect(samples).not.toContain('comic-neue:cyrillic')
  await page.getByLabel('Sample text').fill('Привет')
  await expect(item('Comic Neue').locator('[data-sample]')).toHaveText('Привет')
  await expect(item('Comic Neue')).toContainText('Comic Neue')
  await expect.poll(() => samples).toContain('comic-neue:cyrillic')
  expect(samples).not.toContain('roboto-slab:cyrillic')
  await expect(item('Bangers')).toContainText('No Cyrillic')
  await expect(item('Comic Neue')).not.toContainText('No Cyrillic')

  await page.getByRole('button', { name: 'With Cyrillic' }).click()
  await expect(list.getByRole('listitem')).toHaveCount(1)
  await page.getByRole('button', { name: 'With Cyrillic' }).click()
  const tabs = page.getByRole('tablist', { name: 'Fonts shown' })
  await tabs.getByRole('tab', { name: 'Favourites' }).click()
  await expect(page.getByText('Mark a font with the star and it will be here.')).toBeVisible()
  await tabs.getByRole('tab', { name: 'All', exact: true }).click()
  await item('Bangers').getByRole('button', { name: 'Favourite: Bangers' }).click()
  await page.reload()
  await section(page, 'Fonts')
  await tabs.getByRole('tab', { name: 'Favourites' }).click()
  await expect(list.getByRole('listitem')).toHaveCount(1)
  await expect(item('Bangers')).toBeVisible()
  await item('Bangers').getByRole('button', { name: 'Favourite: Bangers' }).click()
  await expect(page.getByText('Mark a font with the star and it will be here.')).toBeVisible()
  await tabs.getByRole('tab', { name: 'Installed' }).click()
  await expect(list.getByRole('listitem')).toHaveCount(1)
  await expect(item('Roboto Slab')).toContainText('Installed')
  expect(asked[asked.length - 1].get('fetched')).toBe('1')
})

test('[LOOK-001] Appearance: what a setting does stands under its name, its choice at the right edge of its card', async ({ page }) => {
  await open(page)
  await section(page, 'Appearance')
  const right = async (setting: string, role: 'switch' | 'radiogroup') => {
    const card = (await page.locator(`[data-setting="${setting}"]`).boundingBox())!
    const choice = (await page.locator(`[data-setting="${setting}"]`).getByRole(role).first().boundingBox())!
    return Math.round(card.x + card.width - choice.x - choice.width)
  }
  expect(await right('language', 'radiogroup')).toBe(await right('session', 'switch'))
  expect(await right('motion', 'radiogroup')).toBe(await right('live', 'switch'))
  await expect(page.locator('[data-setting="session"]').getByText(/open as you left them/)).toBeVisible()
  await page.setViewportSize({ width: 1000, height: 700 })
  expect(await page.locator('main').evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true)
})

test('[UI-027] tag suggestions: how many, after how many letters, spaces and comma, tried in place', async ({ page }) => {
  const tags = Array.from({ length: 12 }, (_, index) => [`long_sleeve_${String.fromCharCode(97 + index)}`, 0, 5000 - index, ''])
  await page.route('**/nyxdiffusion/tags/list', (route) => route.fulfill({ json: { tags, sources: [], folder: '' } }))
  await open(page)
  await section(page, 'Tag suggestions')
  const field = page.getByLabel('Try it here')
  const offered = page.getByRole('listbox', { name: 'Tags to put in' }).getByRole('option')
  await field.pressSequentially('l')
  await expect(offered).toHaveCount(0)
  await field.pressSequentially('o')
  await expect(offered).toHaveCount(8)
  await expect(offered.first()).toHaveText('long sleeve a5k')
  await page.keyboard.press('Enter')
  await expect(field).toHaveValue('long sleeve a, ')

  await choose(page, page.getByRole('combobox', { name: 'Tags in the list' }), '5')
  await choose(page, page.getByRole('combobox', { name: 'Offered after this many letters' }), '1')
  for (const name of ['Spaces in place of underscores', 'Comma after a tag put in', 'Show how often a tag is used']) await page.getByRole('switch', { name }).click()
  await field.fill('')
  await field.pressSequentially('l')
  await expect(offered).toHaveCount(5)
  await expect(offered.first()).toHaveText('long_sleeve_a')
  await page.keyboard.press('Enter')
  await expect(field).toHaveValue('long_sleeve_a ')

  // Kept, and the prompt goes by it.
  await page.reload()
  await goTo(page, 'Generate')
  const prompt = page.locator('aside').getByLabel('Prompt', { exact: true })
  await prompt.fill('')
  await prompt.pressSequentially('l')
  await expect(offered).toHaveCount(5)
})

test('[UI-028] the row pointed at is lit in the preview; the generation fields stand in their groups', async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 900 })
  await open(page)
  await section(page, 'Generation fields')
  await expect(page.locator('main h3')).toHaveText(['Model', 'Image', 'Sampling', 'Advanced', 'Performance', 'Preview'])
  const drawn = page.getByRole('complementary', { name: 'Preview' })
  await row(page, 'steps').hover()
  await expect(drawn.locator('[data-preview="steps"]')).toHaveClass(/bg-chosen-soft/)
  await row(page, 'cfg').hover()
  await expect(drawn.locator('.bg-chosen-soft')).toHaveCount(1)
  await section(page, 'Stations')
  await expect(drawn).toContainText('LayoutSettings')
})
