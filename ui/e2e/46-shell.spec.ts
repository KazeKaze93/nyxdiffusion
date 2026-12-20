import { expect, test } from '@playwright/test'

import { current, goTo, makeSheet, open, settled, sheets } from './helpers'

// The shell of the redesign: the rail of stations at the left, the station's bar on top, and the
// palette of Fix's tools at the left of the picture.
test.describe.configure({ mode: 'serial' })

const rail = (page: import('@playwright/test').Page) => page.getByRole('navigation', { name: 'Stations' })
const palette = (page: import('@playwright/test').Page) => page.getByRole('group', { name: 'Tool of the Fix station' })

test.afterEach(async ({ page }) => {
  await page.request.post('/nyxdiffusion/setup', { data: { setup: null } })
})

test('the rail: the path, the stations beside it, what is kept, Settings last; the bar names the station', async ({ page }) => {
  await open(page)
  await expect(rail(page).locator('[data-group="path"] button')).toHaveText(['Compose', 'Pick', 'Fix'])
  await expect(rail(page).locator('[data-group="beside"] button')).toHaveText(['Compare', 'Letter', 'Video', 'Audio', '3D'])
  const kept = await rail(page).locator('[data-group="side"] button').allTextContents()
  expect(kept[0]).toBe('Library')
  expect(kept[kept.length - 1]).toBe('Add-ons')
  await expect(rail(page).getByRole('button').last()).toHaveText('Settings')
  // Language and theme are no longer in any bar: they are in Settings › Look.
  await expect(page.getByRole('button', { name: 'Language', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Theme', exact: true })).toHaveCount(0)

  await goTo(page, 'Compose')
  await expect(page.locator('header h1')).toHaveText('Compose')
  await expect(page.locator('header')).toContainText('What to make: the request put together from cards')
  // A place of what is kept, pressed again, leads back to Pick.
  await goTo(page, 'Library')
  await rail(page).getByRole('button', { name: 'Library', exact: true }).click()
  await expect(current(page)).toHaveText('Pick')
  // Settings opens on Look.
  await goTo(page, 'Settings')
  await expect(page.getByRole('navigation', { name: 'Settings' }).locator('[aria-current]')).toHaveText('Look')
  await expect(page.getByRole('radiogroup', { name: 'Language' })).toBeVisible()
  await expect(page.getByRole('radiogroup', { name: 'Theme' })).toBeVisible()
})

test('a low window folds what is kept into one item; the place on the page stands in its name', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await open(page)
  await expect(rail(page).locator('[data-group="side"]')).toHaveCount(0)
  const fold = rail(page).getByRole('button', { name: 'Kept', exact: true })
  await fold.click()
  const menu = page.getByRole('menu', { name: 'Kept' })
  expect(await menu.getByRole('menuitem').count()).toBeGreaterThanOrEqual(5)
  await menu.getByRole('menuitem', { name: /^Statistics/ }).click()
  await expect(menu).toHaveCount(0)
  await expect(current(page)).toHaveText('Statistics')
  await expect(page.locator('header h1')).toHaveText('Statistics')
  // Nothing of the rail is cut: its last item is in sight.
  await expect(rail(page).getByRole('button', { name: 'Settings', exact: true })).toBeInViewport()
  // Tall again: every place shows.
  await page.setViewportSize({ width: 1280, height: 1000 })
  await expect(rail(page).locator('[data-group="side"] button').first()).toHaveText('Library')
})

test('Fix: the tools in three groups at the left, signs alone in a narrow window, the tool named in the bar', async ({ page, request }) => {
  const answer = await request.post('/nyxdiffusion/sheet', {
    data: { request: { ...(await (await request.get('/nyxdiffusion/options')).json()).settings, prompt: 'a teapot', count: 1, cards: [], refs: [] } },
  })
  expect(answer.ok()).toBe(true)
  await settled(request)
  const id = (await sheets(request))[0].pictures[0].id
  expect((await request.post('/nyxdiffusion/mark', { data: { id, picked: true } })).ok()).toBe(true)
  // A setup made before the groups, with Adjust ahead of the tools a model mends: Adjust keeps to its group.
  const setup = { kind: 'nyxdiffusion-setup', version: 1, name: '', note: '', known: [], places: { fixTools: { order: ['adjust', 'anatomy', 'text'], hidden: [] } } }
  expect((await request.post('/nyxdiffusion/setup', { data: { setup } })).ok()).toBe(true)
  await open(page)
  await goTo(page, 'Fix')
  await expect(palette(page)).toContainText('Mend with a model')
  await expect(palette(page)).toContainText('Change with a model')
  await expect(palette(page)).toContainText('By hand, no model')
  await expect(palette(page).getByRole('button')).toHaveText(['Anatomy', 'Text', 'Repaint', 'Extend', 'Redraw', 'Change', 'Relight', 'Colour', 'Adjust', 'Frame', 'Motion', 'Warp', 'Pixel art'])
  await expect(palette(page).getByRole('button', { name: 'Anatomy', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await palette(page).getByRole('button', { name: 'Relight', exact: true }).click()
  await expect(page.locator('header')).toContainText('Fix')
  await expect(page.locator('header')).toContainText('Relight')

  // Below 1240 px the names go into tips; every tool is still there by its name.
  await page.setViewportSize({ width: 1200, height: 900 })
  await expect(palette(page)).not.toContainText('Mend with a model')
  const relight = palette(page).getByRole('button', { name: 'Relight', exact: true })
  await expect(relight).toHaveAttribute('aria-pressed', 'true')
  expect((await palette(page).boundingBox())!.width).toBeLessThanOrEqual(52)
  await palette(page).getByRole('button', { name: 'Pixel art', exact: true }).click()
  await expect(page.locator('header')).toContainText('Pixel art')
  expect(await page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')).toBe(true)
})

test('the tray: groups with their counts, one menu of what to make with these, gone where it has no use', async ({ page, request }) => {
  await makeSheet(request, 'three pears', 3)
  const [sheet] = await sheets(request)
  for (const picture of sheet.pictures) await request.post('/nyxdiffusion/mark', { data: { id: picture.id, picked: true } })
  await open(page)
  await goTo(page, 'Pick')
  const tray = page.locator('footer')
  const drafts = tray.getByRole('group', { name: 'draft' })
  await expect(drafts).toContainText(/draft\s*\d+/)
  const count = await drafts.getByRole('button').count()
  await expect(drafts.locator('span.tabular-nums')).toHaveText(String(count))
  // The three things to make are one menu; Finish stays the one main button.
  await expect(tray.getByRole('button', { name: 'Make a collage…' })).toHaveCount(0)
  await tray.getByRole('button', { name: 'With these' }).click()
  const menu = page.getByRole('menu', { name: 'With these' })
  await expect(menu.getByRole('menuitem')).toHaveText(['Make a comic page…', 'Make a collage…', 'Post a draft to Civitai…'])
  await menu.getByRole('menuitem', { name: 'Make a collage…' }).click()
  await expect(menu).toHaveCount(0)
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)

  // Statistics, Settings, Civitai and Add-ons have nothing to do with the pictures in work.
  for (const name of ['Statistics', 'Settings', 'Civitai', 'Add-ons']) {
    await goTo(page, name)
    await expect(tray).toHaveCount(0)
  }
  await goTo(page, 'Library')
  await expect(tray).toBeVisible()
})

test('one of each control: no list or slider of the browser anywhere, one disabled look, one empty state', async ({ page }) => {
  await open(page)
  // Every station that shows: the page's own lists and sliders only.
  for (const name of ['Compose', 'Pick', 'Compare', 'Letter', 'Video', 'Audio', '3D', 'Library', 'Settings']) {
    await goTo(page, name)
    await expect(page.locator('select, input[type="range"]'), name).toHaveCount(0)
  }

  // Disabled is the fill of `disabled`, with its text, whatever the kind of button, and says why on hover.
  await goTo(page, 'Compose')
  const disabled = page.locator('button:disabled').filter({ visible: true })
  const count = await disabled.count()
  expect(count).toBeGreaterThan(0)
  for (let index = 0; index < Math.min(count, 6); index++) {
    await expect(disabled.nth(index)).toHaveCSS('cursor', 'not-allowed')
    await expect(disabled.nth(index)).toHaveCSS('opacity', '1')
  }

  // An empty library: a heading, one sentence and the way to Pick.
  await page.route('**/nyxdiffusion/library/search', (route) => route.fulfill({ json: { total: 0, gone: 0, pictures: [] } }))
  await goTo(page, 'Library')
  const empty = page.getByRole('status').filter({ hasText: 'The library is empty' })
  await expect(empty.getByRole('heading', { name: 'The library is empty' })).toBeVisible()
  await expect(empty).toContainText('The pictures you keep on Pick come here.')
  await empty.getByRole('button', { name: 'Go to Pick' }).click()
  await expect(current(page)).toHaveText('Pick')
})
