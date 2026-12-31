import { readFileSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'

import { goTo, makeSheet, notice, open, results, sheets } from './helpers'

// The remarks after the installed build of 2026-12-25, and what was left of the settings' audit.
const panel = (page: Page) => page.locator('aside').last()
const tip = (page: Page) => page.locator('[role="tooltip"], [data-tip-box]').first()
const packs = (page: Page) => page.getByRole('navigation', { name: 'Style packs' })

async function settings(page: Page, name: string) {
  await page.getByRole('navigation', { name: 'Stations' }).getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name, exact: true }).click()
}

test('[UI-012] the tray is cleared of its drafts or whole, with Undo; the files stay', async ({ page, request }) => {
  await makeSheet(request, 'a tray to clear', 3)
  const [{ pictures }] = await sheets(request)
  for (const one of pictures) await request.post('/nyxdiffusion/mark', { data: { id: one.id, picked: true } })
  await open(page)
  await results(page)
  const items = page.locator('footer, [data-tray]').getByRole('button', { name: 'Clear the tray' }).or(page.getByRole('button', { name: 'Clear the tray' })).first()
  await items.click()
  const menu = page.getByRole('menu')
  await expect(menu).toContainText('No files are deleted now.')
  await menu.getByRole('menuitem').last().click()
  await expect(page.getByRole('button', { name: 'Clear the tray' })).toHaveCount(0)
  const picked = async () => (await sheets(request))[0].pictures.filter((one: { picked?: boolean }) => one.picked).length
  await expect.poll(picked).toBe(0)
  expect((await sheets(request))[0].pictures).toHaveLength(3)
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await expect.poll(picked).toBe(3)
  await expect(page.getByRole('button', { name: 'Clear the tray' })).toBeVisible()
  for (const one of pictures) await request.post('/nyxdiffusion/mark', { data: { id: one.id, picked: false } })
})

test('[GEN-004] a grey Generate says why under itself, and to a reader of the screen', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  await panel(page).getByLabel('Prompt', { exact: true }).fill('')
  const make = page.getByRole('button', { name: /^Generate( \d+)?$/ }).last()
  await expect(make).toBeDisabled()
  await expect(make).toHaveAttribute('aria-describedby', 'why-not')
  await expect(page.locator('#why-not')).toHaveText('Write a prompt or choose a style to generate.')
  await panel(page).getByLabel('Prompt', { exact: true }).fill('a cat')
  await expect(make).toBeEnabled()
  await expect(page.locator('#why-not')).toHaveCount(0)
})

test('[GEN-005] the time a picture took: on its tile, in its batch, in the large view', async ({ page, request }) => {
  await makeSheet(request, 'a timed harbour', 2)
  await open(page)
  await results(page)
  await expect(page.locator('main')).toContainText(/2 pictures · made in \d+ s/)
  const tile = page.locator('main').getByRole('button', { name: /^Seed / }).first()
  await tile.hover()
  await expect(page.locator('main [data-took]').first()).toHaveText(/^\d+ s$/)
  await tile.dblclick()
  await expect(page.getByText(/^\d+ s$/).last()).toBeVisible()
})

test('[STYLE-002] categories go by the alphabet, in the list and among the styles', async ({ page, request }) => {
  await open(page)
  await goTo(page, 'Generate')
  await packs(page).getByRole('button', { name: /^All categories/ }).click()
  const said = await packs(page).getByRole('button', { name: /^More for / }).evaluateAll((all) => all.map((one) => one.getAttribute('aria-label')!.slice(9)))
  const listed = said.filter((one) => one !== 'Favourites')
  expect(listed.length).toBeGreaterThan(3)
  expect(listed).toEqual([...listed].sort((a, b) => a.localeCompare(b)))
  const { groups } = await (await request.get('/nyxdiffusion/cards/find')).json()
  for (const pack of new Set(groups.map((one: { source: string }) => one.source))) {
    const mine = groups.filter((one: { source: string }) => one.source === pack).map((one: { category: string }) => one.category.toLowerCase())
    expect(mine).toEqual([...mine].sort())
  }
})

test('[STYLE-003] the tooltip of a category’s ··· comes each time, also after its menu', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  for (const name of ['Creature', 'Creature', 'Place', 'Creature']) {
    await packs(page).getByRole('button', { name: `More for ${name}` }).hover()
    await expect(page.getByText(`Previews and random styles of ${name}`)).toBeVisible()
    await page.locator('header h1').hover()
    await expect(page.getByText(`Previews and random styles of ${name}`)).toHaveCount(0)
  }
  const dots = packs(page).getByRole('button', { name: 'More for Creature' })
  await dots.click()
  await expect(page.getByRole('menu').getByText('Make previews…')).toBeVisible()
  await page.keyboard.press('Escape')
  await page.locator('header h1').hover()
  await dots.hover()
  await expect(page.getByText('Previews and random styles of Creature')).toBeVisible()
})

test('[STYLE-004] the tooltip of a style stands beside its tile; the combos of a pack can be pressed', async ({ page }) => {
  await page.route('**/nyxdiffusion/cards/find*', async (route) => {
    const answer = await (await route.fetch()).json()
    for (const card of answer.cards) if (card.name === 'CREATURE_Dragon') card.description = 'Big one. Combos: PLACE_Cave (dark; wet); LIGHT_*; NOWHERE_Thing. Conflicts: PLACE_Meadow.'
    await route.fulfill({ json: answer })
  })
  await open(page)
  await goTo(page, 'Generate')
  await packs(page).getByRole('button', { name: /^All categories/ }).click()
  const tile = page.locator('main [data-cell]').filter({ hasText: 'Dragon' }).first()
  await tile.getByRole('button', { name: 'Dragon', exact: true }).hover()
  await expect(tip(page)).toBeVisible()
  const [a, b] = [(await tile.boundingBox())!, (await tip(page).boundingBox())!]
  expect(b.x >= a.x + a.width - 1 || b.x + b.width <= a.x + 1 || b.y >= a.y + a.height - 1 || b.y + b.height <= a.y + 1).toBe(true)

  await tile.click({ button: 'right' })
  const works = page.getByRole('group', { name: 'Works with' })
  // What the pack has: a style and a category; the unknown and the conflict are not offered.
  await expect(works.getByRole('button')).toHaveText([/^Cave/, /^Light ›/])
  await works.getByRole('button', { name: /^Cave/ }).click()
  await expect(works.getByRole('button', { name: /^Cave/ })).toHaveAttribute('aria-pressed', 'true')
  await expect(panel(page).locator('[data-style-chip]')).toContainText(['Cave'])
  await works.getByRole('button', { name: /^Light/ }).click()
  await expect(page.locator('main [data-cell]')).toHaveCount(1)
  await panel(page).getByRole('button', { name: 'Remove all styles' }).click()
})

test('[STYLE-005] chosen styles are put in another order by dragging and by Alt with an arrow', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  await packs(page).getByRole('button', { name: /^All categories/ }).click()
  for (const name of ['Dragon', 'Cave', 'Knight']) await page.locator('main [data-cell]').getByRole('button', { name, exact: true }).click()
  const chips = panel(page).locator('[data-style-chip]')
  await expect(chips).toContainText(['Dragon', 'Cave', 'Knight'])
  // The line says where it will stand; let go where it already is, it stays.
  const [last, first] = [(await chips.nth(2).boundingBox())!, (await chips.nth(0).boundingBox())!]
  await page.mouse.move(last.x + 40, last.y + 10)
  await page.mouse.down()
  await page.mouse.move(first.x + first.width * 0.7, first.y + 10, { steps: 6 })
  await expect(panel(page).locator('[data-insert]')).toBeVisible()
  await page.mouse.move(first.x + 6, first.y + 10, { steps: 3 })
  await expect(panel(page).locator('[data-insert]')).toBeVisible()
  await page.mouse.move(last.x + 40, last.y + 10, { steps: 6 })
  await expect(panel(page).locator('[data-insert]')).toBeHidden()
  await page.mouse.up()
  await expect(chips).toContainText(['Dragon', 'Cave', 'Knight'])
  await page.mouse.move(last.x + 40, last.y + 10)
  await page.mouse.down()
  await page.mouse.move(first.x + 5, first.y + 10, { steps: 6 })
  await page.mouse.up()
  await expect(chips).toContainText(['Knight', 'Dragon', 'Cave'])
  await chips.nth(0).locator('[data-chip-body]').focus()
  await page.keyboard.press('Alt+ArrowRight')
  await expect(chips).toContainText(['Dragon', 'Knight', 'Cave'])
  await panel(page).getByRole('button', { name: 'Remove all styles' }).click()
})

test('[UI-013] the program’s window leaves dragging to the page', () => {
  // With Tauri's own handler of dropped files, HTML5 dragging does nothing in WebView2.
  const { app } = JSON.parse(readFileSync('../app/src-tauri/tauri.conf.json', 'utf8'))
  for (const window of app.windows) expect(window.dragDropEnabled).toBe(false)
})

test('[CN-006] a reference image is deleted where a picture for ControlNet is chosen', async ({ page, request }) => {
  await makeSheet(request, 'a reference to delete', 1)
  await open(page)
  await goTo(page, 'Generate')
  const cards = async () => (await (await request.get('/nyxdiffusion/references')).json()).cards.length as number
  const before = await cards()
  await panel(page).getByRole('button', { name: 'Add a ControlNet' }).click()
  const sources = page.locator('[data-picture-sources]')
  await sources.getByRole('radio', { name: 'Recent', exact: true }).click()
  await sources.getByRole('button', { name: /^Seed / }).first().click()
  await expect.poll(cards).toBe(before + 1)
  await panel(page).getByRole('button', { name: 'Remove ControlNet 1' }).click()
  await panel(page).getByRole('button', { name: 'Add a ControlNet' }).click()
  await sources.getByRole('radio', { name: 'Reference images', exact: true }).click()
  await sources.getByRole('button', { name: /^Delete / }).first().click()
  expect(await cards()).toBe(before + 1)
  await sources.getByRole('button', { name: 'Delete permanently' }).click()
  await expect.poll(cards).toBe(before)
})

test('[STORAGE-004] fewer drafts kept is asked about, more is not; sizes and the cache', async ({ page }) => {
  let kept = 50
  const sent: number[] = []
  await page.route('**/nyxdiffusion/storage', async (route) => {
    const answer = await (await route.fetch()).json()
    answer.keep = kept
    for (const one of answer.choices) Object.assign(one, one.batches === 12 ? { drafts: 7, bytes: 7 * 1024 * 1024 } : { drafts: 0, bytes: 0 })
    await route.fulfill({ json: answer })
  })
  await page.route('**/nyxdiffusion/storage/keep', async (route) => {
    kept = route.request().postDataJSON().batches
    sent.push(kept)
    await route.fulfill({ json: { keep: kept } })
  })
  await open(page)
  await settings(page, 'Storage')
  await expect(page.locator('[data-storage]').first()).toBeVisible()
  await expect(page.locator('main')).not.toContainText('NaN')
  await page.getByText('The 12 newest batches').click()
  const asks = page.getByRole('alertdialog', { name: 'Delete older drafts?' })
  await expect(asks).toContainText('will permanently delete 7 drafts (7 MB) from the disk')
  await asks.getByRole('button', { name: 'Cancel' }).click()
  expect(sent).toEqual([])
  await page.getByText('Every batch', { exact: true }).click()
  await expect(asks).toHaveCount(0)
  await expect.poll(() => sent).toEqual([0])
  await page.getByText('The 12 newest batches').click()
  await asks.getByRole('button', { name: 'Delete older drafts' }).click()
  await expect.poll(() => sent).toEqual([0, 12])
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})

test('[UI-014] what the engine runs on is said, and the engine answers it', async ({ page }) => {
  await open(page)
  await settings(page, 'Diagnostics')
  await expect(page.locator('main')).toContainText('Fake Card 16')
  await expect(page.locator('main')).toContainText('2.9.0+cu130')
  await expect(page.locator('main')).not.toContainText('Internal Server Error')
})

test('[UI-015] the head of the optional models stays while they scroll; search and tabs narrow them', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 600 })
  await open(page)
  await settings(page, 'Optional models')
  const find = page.getByRole('searchbox', { name: 'Find a model or a tool' })
  await expect(find).toBeVisible()
  await page.locator('main').hover()
  await page.mouse.wheel(0, 3000)
  await expect.poll(async () => (await find.boundingBox())!.y).toBeLessThan(120)
  await expect(find).toBeInViewport()
  await find.fill('LaMa')
  await expect(page.locator('main')).toContainText('Remove objects cleanly')
  await expect(page.locator('main')).not.toContainText('Colour a black-and-white photo')
  await find.fill('zzzz')
  await expect(page.locator('main')).not.toContainText('Remove objects cleanly')
})

test('[UI-016] a layout of one’s own: what was changed is said, saved under a name and put back', async ({ page }) => {
  await open(page)
  await settings(page, 'Layouts')
  const restore = page.getByRole('button', { name: 'Restore the standard layout' })
  if (await restore.isEnabled()) await restore.click()
  await expect(page.locator('main')).toContainText('In use: Standard')
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Stations', exact: true }).click()
  await page.getByRole('switch', { name: 'Show Statistics' }).click()
  // Two of them: another file may have left a layout without the Statistics alone.
  await page.getByRole('switch', { name: 'Show Recipes' }).click()
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Layouts', exact: true }).click()
  await expect(page.locator('main')).toContainText('In use: Standard · changed')
  await page.getByRole('button', { name: 'Save as a new layout' }).click()
  await page.getByLabel('Name', { exact: true }).first().fill('My own desk')
  await page.getByRole('button', { name: 'Save the layout' }).click()
  await expect(page.locator('main')).toContainText('In use: My own desk')
  await expect(page.locator('main')).not.toContainText('· changed')
  await restore.click()
  await expect(page.locator('main')).toContainText('In use: Standard')
  await expect(page.locator('li[data-setup="My own desk"]')).toBeVisible()
})
