import { expect, test } from '@playwright/test'

import { choose, current, goTo, makeSheet, onResults, open, results, settled, sheets } from './helpers'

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
  await expect(rail(page).locator('[data-group="path"] button')).toHaveText(['Generate', 'Fix'])
  await expect(rail(page).locator('[data-group="beside"] button')).toHaveText(['X/Y/Z plot', 'Letter', 'Video', 'Audio', '3D'])
  const kept = await rail(page).locator('[data-group="side"] button').allTextContents()
  expect(kept[0]).toBe('Library')
  expect(kept[kept.length - 1]).toBe('Add-ons')
  await expect(rail(page).getByRole('button').last()).toHaveText('Settings')
  // Language and theme are no longer in any bar: they are in Settings › Appearance.
  await expect(page.getByRole('button', { name: 'Language', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Theme', exact: true })).toHaveCount(0)

  await goTo(page, 'Generate')
  await expect(page.locator('header h1')).toHaveText('Generate')
  // What the station is for is the tooltip of its name; the line beside it says where one is.
  await expect(page.locator('header h1')).toHaveAttribute('title', 'Prompt, styles and settings; the results beside them')
  // A place of what is kept, pressed again, leads back to Pick.
  await goTo(page, 'Library')
  await rail(page).getByRole('button', { name: 'Library', exact: true }).click()
  await onResults(page)
  // Settings opens on Appearance.
  await goTo(page, 'Settings')
  await expect(page.getByRole('navigation', { name: 'Settings' }).locator('[aria-current]')).toHaveText('Appearance')
  await expect(page.getByRole('radiogroup', { name: 'Language' })).toBeVisible()
  await expect(page.getByRole('radiogroup', { name: 'Theme' })).toBeVisible()
})

test('a low window folds what is kept into one item; the place on the page stands in its name', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await open(page)
  await expect(rail(page).locator('[data-group="side"]')).toHaveCount(0)
  const fold = rail(page).getByRole('button', { name: 'More', exact: true })
  await fold.click()
  const menu = page.getByRole('menu', { name: 'More' })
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

test('Fix: the tools in groups by task at the left, signs alone in a narrow window, the tool named in the bar', async ({ page, request }) => {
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
  await expect(palette(page)).toContainText('Fixing')
  await expect(palette(page)).toContainText('Transform')
  await expect(palette(page)).toContainText('Animation')
  await expect(palette(page).getByRole('button')).toHaveText(['Anatomy', 'Text', 'Inpaint', 'Retouch', 'Outpaint', 'img2img', 'Change', 'Relight', 'Colorize', 'Adjust', 'Crop', 'Pixel art', 'Motion', 'Puppet warp', 'LivePortrait'])
  await expect(palette(page).getByRole('button', { name: 'Anatomy', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await palette(page).getByRole('button', { name: 'Relight', exact: true }).click()
  await expect(page.locator('header')).toContainText('Fix')
  await expect(page.locator('header')).toContainText('Relight')

  // Below 1240 px the names go into tips; every tool is still there by its name.
  await page.setViewportSize({ width: 1200, height: 900 })
  await expect(palette(page)).not.toContainText('Fixing')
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
  await results(page)
  const tray = page.locator('footer')
  const drafts = tray.getByRole('group', { name: 'draft' })
  await expect(drafts).toContainText(/draft\s*\d+/)
  // The pictures shown and those behind +N (when the group is longer than its room) add up to the count.
  const shown = await drafts.getByRole('button', { name: /^Seed / }).count()
  const more = drafts.getByRole('button', { name: /^All \d+ pictures of draft$/ })
  const rest = (await more.count()) ? Number((await more.textContent())!.slice(1)) : 0
  await expect(drafts.locator('span.tabular-nums')).toHaveText(String(shown + rest))
  // The three things to make are one menu; Finish stays the one main button.
  await expect(tray.getByRole('button', { name: 'Make a collage…' })).toHaveCount(0)
  await tray.getByRole('button', { name: 'With these' }).click()
  const menu = page.getByRole('menu', { name: 'With these' })
  await expect(menu.getByRole('menuitem')).toHaveText([/^Download all \(\d+\)$/, 'Export all…', 'Make a comic page…', 'Make a collage…', 'Post a draft to Civitai…'])
  await menu.getByRole('menuitem', { name: 'Make a collage…' }).click()
  await expect(menu).toHaveCount(0)
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)

  // Statistics, Settings, Civitai and Add-ons have nothing to do with the pictures in work.
  for (const name of ['Statistics', 'Settings', 'Catalog', 'Add-ons']) {
    await goTo(page, name)
    await expect(tray).toHaveCount(0)
  }
  await goTo(page, 'Library')
  await expect(tray).toBeVisible()
})

test('one of each control: no list or slider of the browser anywhere, one disabled look, one empty state', async ({ page }) => {
  await open(page)
  // Every station that shows: the page's own lists and sliders only.
  for (const name of ['Generate', 'X/Y/Z plot', 'Letter', 'Video', 'Audio', '3D', 'Library', 'Settings']) {
    await goTo(page, name)
    await expect(page.locator('select, input[type="range"]'), name).toHaveCount(0)
  }

  // Disabled is the fill of `disabled`, with its text, whatever the kind of button, and says why on hover.
  await goTo(page, 'Generate')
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
  await expect(empty).toContainText('The pictures you pick in the results come here.')
  await empty.getByRole('button', { name: 'Go to Results' }).click()
  await onResults(page)
})

test('Compose: a card without a picture is a neutral tile with its words; chosen, a blue edge and its number', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  await page.getByRole('navigation', { name: 'Style packs' }).getByRole('button', { name: /^All categories \d+$/ }).click()
  // Categories are not in capitals, with a round dot.
  const heading = page.locator('main h3').filter({ hasText: /^Creature/ })
  await expect(heading).toBeVisible()
  await expect(page.locator('main h3').filter({ hasText: /^CREATURE/ })).toHaveCount(0)

  const dragon = page.locator('main [data-cell]').filter({ has: page.getByRole('button', { name: 'Dragon', exact: true }) })
  const button = dragon.getByRole('button', { name: 'Dragon', exact: true })
  await expect(dragon).toContainText('dragon, scales, wings')
  await expect(page.locator('main')).not.toContainText('no picture yet')
  // No category fill: the ground is the raised surface, whatever the category.
  const raised = await page.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--raised').trim()")
  await expect(button).toHaveCSS('background-color', await page.evaluate(`(() => { const probe = document.createElement('div'); probe.style.background = 'hsl(${raised})'; document.body.append(probe); const colour = getComputedStyle(probe).backgroundColor; probe.remove(); return colour })()`))

  await button.click()
  await expect(button).toHaveAttribute('aria-pressed', 'true')
  // Alone it has a check; with a second one chosen, both have their places.
  const number = dragon.locator('span', { hasText: /^1$/ }).first()
  await expect(number).toHaveCount(0)
  const second = page.locator('main').getByRole('button', { name: 'Griffin', exact: true })
  await second.click()
  await expect(number).toBeVisible()
  const tileBox = (await dragon.boundingBox())!
  const numberBox = (await number.boundingBox())!
  expect(numberBox.x).toBeGreaterThan(tileBox.x + tileBox.width / 2)
  await second.click()
  await button.click()
  await expect(button).toHaveAttribute('aria-pressed', 'false')
})

test('Pick: the request floats as one card; a tile shows its actions on glass with their keys, rejected at 35 %', async ({ page, request }) => {
  await makeSheet(request, 'two lanterns', 2)
  await open(page)
  await results(page)
  const tile = page.locator('.tile-box').first()
  const picture = tile.locator('[data-tile]')
  await expect(picture).toHaveCSS('border-radius', '12px')
  // The actions show while the tile is pointed at, each with its key.
  const large = tile.getByRole('button', { name: /: view large$/ })
  await expect(large).toBeHidden()
  await tile.hover()
  await expect(large).toBeVisible()
  await expect(large.locator('kbd')).toHaveText('V')
  await expect(tile.getByRole('button', { name: /: more like this$/ }).locator('kbd')).toHaveText('M')
  // The tile sizes: one segmented switch.
  const sizes = page.getByRole('group', { name: 'Size of the tiles' }).first()
  await sizes.getByRole('button', { name: 'L', exact: true }).click()
  await expect(sizes.getByRole('button', { name: 'L', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await sizes.getByRole('button', { name: 'M', exact: true }).click()

  await tile.hover()
  await tile.getByRole('button', { name: /: reject$/ }).click()
  await expect(picture.locator('img')).toHaveCSS('opacity', '0.35')
  await tile.getByRole('button', { name: 'Undo rejection' }).click()
  await expect(picture.locator('img')).toHaveCSS('opacity', '1')
})

test('the large view: one bar floating under the picture, its state the first button, each action with its key', async ({ page, request }) => {
  await makeSheet(request, 'three bells', 3)
  await open(page)
  await results(page)
  await page.locator('.tile-box').first().locator('[data-tile]').dblclick()
  const large = page.getByRole('dialog', { name: 'Picture, large' })
  await expect(large).toBeVisible()
  // No panels at the sides any more, whatever the room.
  await expect(large.locator('aside')).toHaveCount(0)
  const pick = large.getByRole('button', { name: /^Pick/ })
  await expect(pick).toHaveAttribute('aria-pressed', 'false')
  await expect(pick.locator('kbd')).toHaveText('P')
  await expect(large.getByRole('button', { name: /^Reject/ }).locator('kbd')).toHaveText('X')
  await expect(large.getByRole('button', { name: 'More like this' }).locator('kbd')).toHaveText('M')
  await expect(large.getByRole('button', { name: 'Keep beside' }).locator('kbd')).toHaveText('C')
  await expect(large.getByRole('button', { name: /^Close/ }).locator('kbd')).toHaveText('Esc')
  // The state is the first of the actions, filled when picked.
  await pick.click()
  await expect(large.getByRole('button', { name: /^Picked/ })).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('p')
  await expect(large.getByRole('button', { name: /^Pick/ })).toHaveAttribute('aria-pressed', 'false')

  // The bar floats centred under the picture, narrower than the window.
  const bar = pick.locator('xpath=ancestor::div[contains(@class, "rounded-panel")][1]')
  const box = (await bar.boundingBox())!
  const viewport = page.viewportSize()!
  expect(box.width).toBeLessThan(viewport.width - 100)
  expect(Math.abs(box.x + box.width / 2 - viewport.width / 2)).toBeLessThan(4)

  // The arrows at the sides step through the sheet; the first has none before it.
  await expect(large.getByRole('button', { name: 'The picture before' })).toBeDisabled()
  await expect(large).toContainText('1 / 3')
  await large.getByRole('button', { name: 'The picture after' }).click()
  await expect(large).toContainText('2 / 3')
  await large.getByRole('button', { name: 'The picture before' }).click()
  await expect(large).toContainText('1 / 3')
  // The rest of what can be done is under ···, with its hints.
  await large.getByRole('button', { name: 'More', exact: true }).click()
  await expect(large.getByRole('menuitem', { name: 'Save as a recipe' })).toHaveAttribute('title', /recipe/)
  await page.keyboard.press('Escape')

  // Two side by side, both picked: the kept one says so in a chip, the other only in its Pick
  // button; no second chip beside the button.
  await page.keyboard.press('p')
  await page.keyboard.press('c')
  await page.keyboard.press('ArrowRight')
  await expect(large).toContainText('2 / 3')
  await page.keyboard.press('p')
  await expect(large.getByRole('button', { name: /^Picked/ })).toHaveAttribute('aria-pressed', 'true')
  await expect(large.locator('[data-state-chip]')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await expect(large).toHaveCount(0)
})

test('Compose: a card without a picture offers to make it; one pack shown offers to make all of its pictures', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  const tile = page.locator('[data-cell]').filter({ hasNot: page.locator('img') }).first()
  await expect(tile).toBeVisible()
  const title = (await tile.locator('button[aria-pressed]').first().getAttribute('aria-label'))!
  const make = tile.getByRole('button', { name: 'Make its preview' })
  // Hidden until the pointer is on the tile; a click does not choose the card.
  await expect(make).toHaveCSS('opacity', '0')
  await tile.hover()
  await expect(make).toHaveCSS('opacity', '1')
  await make.click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('heading', { name: `Make previews for ${title}` })).toBeVisible()
  await expect(tile.locator('button[aria-pressed]').first()).toHaveAttribute('aria-pressed', 'false')
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  // A card with a picture has no such button.
  const pictured = page.locator('[data-cell]').filter({ has: page.locator('img') }).first()
  if (await pictured.count()) await expect(pictured.getByRole('button', { name: 'Make its preview' })).toHaveCount(0)

  // All packs: no pack-wide button; one pack: the button, opening the dialog for that pack.
  const packWide = page.getByRole('button', { name: 'Make previews for the pack…' })
  await expect(packWide).toHaveCount(0)
  await choose(page, page.getByRole('combobox', { name: 'Style pack' }), /^Adventure/)
  await expect(packWide).toBeVisible()
  await packWide.click()
  await expect(dialog.getByRole('heading', { name: /^Make previews for .*adventure/i })).toBeVisible()
  await dialog.getByRole('button', { name: /^Make \d+ previews?$/ }).click()
  // While the run goes, a card to come says so at its foot, under its name, not over it.
  const waiting = page.locator('[data-cell] [data-waiting]').first()
  await expect(waiting).toBeVisible()
  const cell = (await waiting.locator('xpath=ancestor::*[@data-cell][1]').boundingBox())!
  const chip = (await waiting.boundingBox())!
  expect(chip.y).toBeGreaterThan(cell.y + cell.height / 2)
  await page.getByRole('button', { name: 'Stop', exact: true }).click()
  await expect(page.locator('[data-waiting]')).toHaveCount(0)
  // A search shows its own button in its place.
  await page.getByPlaceholder('Find a style by its name, its description or its tags').fill('a')
  await expect(packWide).toHaveCount(0)
})

test('Recipes: a recipe shows up to four pictures made from it, picked first; a click opens them large', async ({ page, request }) => {
  const { settings } = await (await request.get('/nyxdiffusion/options')).json()
  const saved = await request.post('/nyxdiffusion/recipes/save', {
    data: { name: 'Four bells', note: '', request: { ...settings, prompt: 'four bells', cards: [], refs: [] }, finish: null, axes: null },
  })
  const { recipe } = await saved.json()
  await open(page)
  await goTo(page, 'Recipes')
  const card = page.locator('article').filter({ has: page.locator('input[value="Four bells"]') })
  await expect(card.getByRole('group', { name: 'Pictures made from it' })).toHaveCount(0)

  // Used, the form carries the recipe, and the sheet made from it says so.
  await card.getByRole('button', { name: 'Use', exact: true }).click()
  const sent = page.waitForRequest((asked) => asked.url().endsWith('/nyxdiffusion/sheet') && asked.method() === 'POST')
  await page.getByRole('button', { name: /^Generate / }).click()
  expect((await sent).postDataJSON().request.recipe).toBe(recipe.id)
  await settled(request)
  // A second sheet from it, by the server: six pictures, four shown.
  expect((await request.post('/nyxdiffusion/sheet', { data: { request: { ...settings, prompt: 'four bells', count: 3, cards: [], refs: [], recipe: recipe.id } } })).ok()).toBe(true)
  await settled(request)
  const made = (await sheets(request)).slice(0, 2).flatMap((sheet) => sheet.pictures)
  const oldest = made[made.length - 1]
  expect((await request.post('/nyxdiffusion/mark', { data: { id: oldest.id, picked: true } })).ok()).toBe(true)
  // A rejected one is never shown.
  expect((await request.post('/nyxdiffusion/mark', { data: { id: made[0].id, rejected: true } })).ok()).toBe(true)
  // An id that is no recipe's is not kept.
  expect((await request.post('/nyxdiffusion/sheet', { data: { request: { ...settings, prompt: 'x', count: 1, cards: [], refs: [], recipe: '../etc' } } })).ok()).toBe(true)
  await settled(request)
  const listed = (await (await request.get('/nyxdiffusion/recipes')).json()).recipes.find((one: { id: string }) => one.id === recipe.id)
  expect(listed.pictures).toHaveLength(Math.min(4, made.length - 1))
  expect(listed.pictures[0]).toBe(oldest.id)
  expect(listed.pictures).not.toContain(made[0].id)

  await goTo(page, 'Recipes')
  const strip = card.getByRole('group', { name: 'Pictures made from it' })
  await expect(strip.getByRole('button')).toHaveCount(listed.pictures.length)
  await strip.getByRole('button').nth(1).click()
  const large = page.getByRole('dialog', { name: 'Picture, large' })
  await expect(large).toContainText(`2 / ${listed.pictures.length}`)
  await page.keyboard.press('Escape')
  await request.post('/nyxdiffusion/recipes/delete', { data: { id: recipe.id } })
})

test('Settings › Appearance › Interface animation: like the system, reduced or off, kept in the browser', async ({ page }) => {
  await open(page)
  await goTo(page, 'Settings')
  const motion = page.getByRole('radiogroup', { name: 'Interface animation' })
  await expect(motion.getByRole('radio', { name: 'Like the system' })).toHaveAttribute('aria-checked', 'true')
  await expect(page.locator('html')).toHaveAttribute('data-motion', 'system')
  // In milliseconds, however the built style sheet writes it (200ms or .2s).
  const token =
    "(() => { const value = getComputedStyle(document.documentElement).getPropertyValue('--duration-base').trim(); return value.endsWith('ms') ? parseFloat(value) : parseFloat(value) * 1000 })()"
  expect(await page.evaluate(token)).toBe(200)
  await motion.getByRole('radio', { name: 'Reduced' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-motion', 'less')
  expect(await page.evaluate(token)).toBe(120)
  await motion.getByRole('radio', { name: 'Off' }).click()
  expect(await page.evaluate(token)).toBe(0)
  // Nothing moves: a button's own transition is taken off too.
  await expect(motion.getByRole('radio', { name: 'Off' })).toHaveCSS('transition-duration', '0s')
  // Kept after the page is opened again.
  await open(page)
  await expect(page.locator('html')).toHaveAttribute('data-motion', 'none')
  // The page opens again where it was: Settings (pressed again, it would lead back to Pick).
  await expect(current(page)).toHaveText('Settings')
  await page.getByRole('radiogroup', { name: 'Interface animation' }).getByRole('radio', { name: 'Like the system' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-motion', 'system')
})

test('Fix: a small picture fits the canvas up to four times its size, sharp, its own size in the bar, in every tool', async ({ page, request }) => {
  const { settings } = await (await request.get('/nyxdiffusion/options')).json()
  // The smallest picture the engine makes: 256 × 256.
  expect((await request.post('/nyxdiffusion/sheet', { data: { request: { ...settings, prompt: 'a tiny sprite', count: 1, width: 256, height: 256, seed: 424242, cards: [], refs: [] } } })).ok()).toBe(true)
  await settled(request)
  const picture = (await sheets(request))[0].pictures[0]
  expect((await request.post('/nyxdiffusion/mark', { data: { id: picture.id, picked: true } })).ok()).toBe(true)
  await page.setViewportSize({ width: 1600, height: 1000 })
  await open(page)
  // This picture, from its place in the tray (other tests leave pictures of their own there).
  // Its own seed, which no other picture of the tests has.
  await page.locator('footer').getByRole('button', { name: /^Seed 424242,/ }).first().hover()
  await page.locator('[data-tray-panel]').getByRole('button', { name: 'Fix', exact: true }).click()
  await expect(current(page)).toHaveText('Fix')
  await palette(page).getByRole('button', { name: 'Anatomy', exact: true }).click()
  // The zoom of the canvas bar.
  const level = page.getByRole('combobox', { name: 'Zoom level' })
  const percent = async () => Number(((await level.textContent()) ?? '').replace('%', ''))
  // Anatomy: the bar says the picture's own size; fitted, it is made larger, never past 400%.
  const zoom = page.getByRole('group', { name: 'Zoom' })
  await expect(zoom).toContainText('256 × 256')
  const fitted = await percent()
  expect(fitted).toBeGreaterThan(200)
  expect(fitted).toBeLessThanOrEqual(400)
  await expect(page.locator('img[style*="pixelated"]').first()).toBeVisible()
  await zoom.getByRole('button', { name: 'Zoom in' }).click()
  await expect(zoom).not.toContainText(`${fitted}%`)
  await zoom.getByRole('button', { name: 'Fit' }).click()
  await expect(zoom).toContainText(`${fitted}%`)
  for (let step = 0; step < 4; step++) await zoom.getByRole('button', { name: 'Zoom out' }).click()
  // Under twice its size it is drawn smooth again.
  await expect(page.locator('img[style*="pixelated"]')).toHaveCount(0)
  await zoom.getByRole('button', { name: 'Fit' }).click()

  // Every other tool fits it the same way and says its size.
  for (const tool of ['Text', 'Inpaint', 'Retouch', 'Outpaint', 'img2img', 'Change', 'Relight', 'Colorize', 'Adjust', 'Crop', 'Motion', 'Puppet warp']) {
    await palette(page).getByRole('button', { name: tool, exact: true }).click()
    await expect(page.locator('header').first()).toContainText(tool)
    await expect(page.getByText('256 × 256', { exact: true }).first(), tool).toBeVisible()
    if (tool !== 'Crop') await expect(page.locator('[style*="pixelated"]').first(), tool).toBeAttached()
  }
})

test('a finished picture opened in Fix or Letter has its own size in the top bar, not the size of its draft', async ({ page, request }) => {
  const { settings } = await (await request.get('/nyxdiffusion/options')).json()
  expect((await request.post('/nyxdiffusion/sheet', { data: { request: { ...settings, prompt: 'a lantern on a pier', count: 1, width: 512, height: 512, seed: 515151, cards: [], refs: [] } } })).ok()).toBe(true)
  await settled(request)
  const draft = (await sheets(request))[0].pictures[0]
  // Only this one in work: Finish finishes all of the tray, and other tests leave theirs there.
  const { tray: others } = await (await request.get('/nyxdiffusion/library')).json()
  for (const other of others as { id: string }[]) await request.post('/nyxdiffusion/mark', { data: { id: other.id, picked: false } })
  expect((await request.post('/nyxdiffusion/mark', { data: { id: draft.id, picked: true } })).ok()).toBe(true)
  await open(page)
  await results(page)
  const tray = page.locator('footer')
  await expect(tray).toContainText('Tray1')
  const thumb = () => tray.getByRole('button', { name: /^Seed 515151,/ }).first()
  await thumb().hover()
  await page.locator('[data-tray-panel]').getByRole('button', { name: 'Fix', exact: true }).click()
  const bar = page.locator('header').first()
  // The draft itself: its own size.
  await expect(bar).toContainText('seed 515151 · 512 × 512')
  await page.locator('header').getByRole('button', { name: 'Close', exact: true }).click()

  // Finished, larger: the bar says the finished size in every tool.
  await page.getByRole('button', { name: /^Hires fix \d+$/ }).click()
  await expect(page.locator('main [data-made="finished"]').first()).toBeVisible({ timeout: 30_000 })
  // Done, it left the tray; taken into work again, it is there as finished.
  await expect(tray).toContainText('Tray0')
  await page.getByRole('button', { name: 'Seed 515151: press to pick' }).first().click()
  await expect(tray.getByRole('group', { name: 'hires fix' }).getByRole('button', { name: /^Seed 515151,/ })).toHaveCount(1)
  const finished = await page.evaluate("(async () => { const image = new Image(); image.src = document.querySelector('footer [aria-label=\"hires fix\"] img').src.replace('/thumb', '/full'); await image.decode(); return image.naturalWidth + ' × ' + image.naturalHeight })()")
  expect(finished).not.toBe('512 × 512')
  for (const station of ['Fix', 'Letter']) {
    await thumb().hover()
    await page.locator('[data-tray-panel]').getByRole('button', { name: station, exact: true }).click()
    await expect(bar).toContainText(`seed 515151 · ${finished}`)
    await page.locator('header').getByRole('button', { name: 'Close', exact: true }).click()
  }
})

test('opened before the engine is ready, the page says so and opens by itself once it is', async ({ page }) => {
  let asked = 0
  await page.route('**/nyxdiffusion/options', (route) => (++asked <= 2 ? route.fulfill({ status: 503, json: { error: 'The engine is not running.' } }) : route.continue()))
  await page.goto('/nyxdiffusion/ui')
  await expect(page.getByRole('alert')).toContainText('The engine is not running. This page opens by itself once it is ready.')
  await expect(page.getByRole('navigation', { name: 'Stations' }).getByRole('button', { name: 'Generate' })).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
  expect(asked).toBe(3)
})

test('Video, Audio and 3D: nothing of the form shows under the button that stays at its foot', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 560 })
  await open(page)
  for (const name of ['Video', 'Audio', '3D']) {
    await goTo(page, name)
    const foot = page.locator('.sticky').filter({ has: page.getByRole('button', { name: /^(Generate|Create)/ }) })
    await expect(foot).toBeVisible()
    const gap = await foot.evaluate((bar) => {
      let box = bar.parentElement!
      while (!/auto|scroll/.test(bar.ownerDocument.defaultView!.getComputedStyle(box).overflowY)) box = box.parentElement!
      return { gap: Math.abs(box.getBoundingClientRect().bottom - bar.getBoundingClientRect().bottom), long: box.scrollHeight > box.clientHeight }
    })
    expect(gap.long).toBe(true)
    expect(gap.gap).toBeLessThanOrEqual(1)
  }
})

test('a notice leaves by itself in 5 seconds, one with Undo too, not while pointed at; an error stays', async ({ page }) => {
  await page.clock.install()
  await open(page)
  await page.getByRole('textbox', { name: 'Prompt', exact: true }).fill('a quiet harbour')
  const saved = page.getByRole('status').filter({ hasText: 'Saved the recipe' })
  const save = async (name: string) => {
    await goTo(page, 'Recipes')
    await page.getByLabel('Name', { exact: true }).fill(name)
    await page.getByRole('button', { name: 'Save as a recipe', exact: true }).click()
    await expect(saved).toBeVisible()
  }
  await save('Notice one')
  await page.clock.runFor(3000)
  await expect(saved).toBeVisible()
  await saved.hover()
  await page.clock.runFor(30000)
  await expect(saved).toBeVisible()
  await page.mouse.move(2, 2)
  await page.clock.runFor(5500)
  await expect(saved).toHaveCount(0)
  // One that can be undone too: a star taken off under Favourites.
  await goTo(page, 'Generate')
  await page.getByRole('button', { name: /^LoRAs \d/ }).first().click()
  await page.getByRole('button', { name: 'Star pony_look' }).click()
  await page.getByRole('button', { name: 'Favourites only', exact: true }).click()
  await page.getByRole('button', { name: 'Remove pony_look from favourites' }).click()
  const undo = page.getByRole('status').getByRole('button', { name: 'Undo' })
  await expect(undo).toBeVisible()
  await page.mouse.move(2, 2)
  await page.clock.runFor(3000)
  await expect(undo).toBeVisible()
  await page.clock.runFor(3000)
  await expect(undo).toHaveCount(0)
  // An error waits to be read.
  await goTo(page, 'Recipes')
  await page.route('**/nyxdiffusion/recipes/save', (route) => route.fulfill({ status: 500, json: { error: 'The disk is full.' } }))
  await page.getByLabel('Name', { exact: true }).fill('Notice two')
  await page.getByRole('button', { name: 'Save as a recipe', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('The disk is full.')
  await page.clock.runFor(60000)
  await expect(page.getByRole('alert')).toContainText('The disk is full.')
})
