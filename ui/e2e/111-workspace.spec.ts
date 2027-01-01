import { expect, test, type Page } from '@playwright/test'

import { styleTags } from '../src/lib/styleTags'
import { current, goTo, makeSheet, notice, open, results, sheets } from './helpers'

// The working place of Generate: what a large tile of a style says, the card of a checkpoint.

const main = (page: Page) => page.locator('main')
const packs = (page: Page) => page.getByRole('navigation', { name: 'Style packs' })
const DOT = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const LONG = 'a_very_long_name_of_a_checkpoint_that_says_everything_about_itself_v12_final'

test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

test('[STYLE-040] the tags of a style with the weights they are written with', () => {
  const said = (prompt: string) => styleTags(prompt).tags.map((tag) => (tag.weight === 1 ? tag.text : `${tag.text}@${tag.weight}`))
  expect(said('(abaya:1.4), (loose robe, sash:1.3), flowing garment')).toEqual(['abaya@1.4', 'loose robe@1.3', 'sash@1.3', 'flowing garment'])
  expect(said('((masterpiece)), [blurry], <lora:ink:0.8>, a cat')).toEqual(['masterpiece@1.21', 'blurry@0.91', 'ink@0.8', 'a cat'])
  expect(said('((a:1.2), b:1.5)')).toEqual(['a@1.8', 'b@1.5'])
  // Escaped brackets and a random part are the tag's own; a colon that is no weight too.
  expect(said('(saber \\(fate\\):1.2), 3:4 frame, {red, blue|green} hair')).toEqual(['saber (fate)@1.2', '3:4 frame', '{red, blue|green} hair'])
  // What is broken loses no word and never throws.
  expect(said('(open, never closed:1.2, x), y), <lora:cut, z')).toEqual(['open@1.1', 'never closed:1.2@1.1', 'x@1.1', 'y)', '<lora:cut', 'z'])
  expect(said('')).toEqual([])
  expect(said(' , ,\n, BREAK')).toEqual([])
  expect(styleTags('a, b, c', 2)).toEqual({ tags: [{ text: 'a', weight: 1 }, { text: 'b', weight: 1 }], count: 3 })
})

const tile = (page: Page, name: string) => main(page).locator('[data-cell]').filter({ has: page.getByRole('button', { name, exact: true }) })
const size = (page: Page, name: string) => page.getByRole('group', { name: 'Size of the tiles' }).getByRole('button', { name, exact: true }).click()

test('[STYLE-042] a large tile is no wider than the list in the smallest window', async ({ page }) => {
  await page.setViewportSize({ width: 960, height: 520 })
  await open(page)
  await goTo(page, 'Generate')
  await size(page, 'L')
  const list = (await main(page).locator('h3').first().boundingBox())!
  const wide = (await tile(page, 'Knight').boundingBox())!
  expect(wide.x + wide.width).toBeLessThanOrEqual(list.x + list.width + 1)
})

test('[STYLE-041] a large tile says the tags, their weights and the negative; M does not; nothing empty is shown', async ({ page }) => {
  await page.route('**/nyxdiffusion/cards/picture?*', (route) => route.fulfill({ contentType: 'image/png', body: DOT }))
  await page.route('**/nyxdiffusion/cards/find?*', async (route) => {
    const answer = await (await route.fetch()).json()
    for (const card of answer.cards) {
      if (card.name === 'CREATURE_Unicorn') Object.assign(card, { picture: 'made', prompt: '(unicorn:1.25), horn', negative: '(wings:1.3)' })
      if (card.name === 'CREATURE_Dragon') Object.assign(card, { prompt: '(dragon:1.4), scales', description: 'A winged lizard.', negative: 'fur' })
      if (card.name === 'PLACE_Meadow') card.prompt = Array.from({ length: 60 }, (_, n) => `wide meadow ${n}`).join(', ')
      if (card.name === 'PLACE_Cave') Object.assign(card, { prompt: '', negative: 'x'.repeat(400) })
    }
    await route.fulfill({ json: answer })
  })
  await open(page)
  await goTo(page, 'Generate')
  await size(page, 'M')
  await expect(tile(page, 'Dragon')).toContainText('A winged lizard.')
  await expect(main(page).locator('[data-tags], [data-negative]')).toHaveCount(0)
  await size(page, 'L')
  await expect(tile(page, 'Dragon')).toContainText('A winged lizard.')
  await expect(tile(page, 'Dragon').locator('[data-tags]')).toHaveText('dragon:1.4, scales')
  await expect(tile(page, 'Dragon').locator('[data-negative]')).toHaveText('Negative: fur')
  // With a picture: under it, not over it.
  await expect(tile(page, 'Unicorn').locator('[data-tags]')).toHaveText('unicorn:1.25, horn')
  await expect(tile(page, 'Unicorn').locator('[data-negative]')).toHaveText('Negative: wings:1.3')
  const picture = (await tile(page, 'Unicorn').locator('img').boundingBox())!
  expect(Math.abs(picture.height / picture.width - 4 / 3)).toBeLessThan(0.03)
  expect((await tile(page, 'Unicorn').locator('[data-tags]').boundingBox())!.y).toBeGreaterThanOrEqual(picture.y + picture.height)
  // No description: its tags stand once. No negative: no line for it.
  await expect(tile(page, 'Griffin')).toHaveText(/^Griffingriffin, feathers$/)
  // Only a negative, and one word as long as a line: inside its tile.
  await expect(tile(page, 'Cave').locator('[data-tags]')).toHaveCount(0)
  const cave = (await tile(page, 'Cave').boundingBox())!
  const words = (await tile(page, 'Cave').locator('[data-negative]').boundingBox())!
  expect(words.x + words.width).toBeLessThanOrEqual(cave.x + cave.width)
  expect(words.y + words.height).toBeLessThanOrEqual(cave.y + cave.height)
  // Sixty tags do not make a tile a column of text.
  expect((await tile(page, 'Meadow').boundingBox())!.height).toBeLessThan(150)
  // Pressing it chooses it; the size is kept.
  await tile(page, 'Dragon').getByRole('button', { name: 'Dragon', exact: true }).click()
  await expect(tile(page, 'Dragon').getByRole('button', { name: 'Dragon', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await page.reload()
  await goTo(page, 'Generate')
  await expect(tile(page, 'Dragon').locator('[data-tags]')).toBeVisible()
})

/** The checkpoints with some changed, and `copies` more of the first. */
async function checkpoints(page: Page, changes: Record<string, Record<string, unknown>>, copies = 0) {
  await page.route('**/nyxdiffusion/models/checkpoints/picture*', (route) => route.fulfill({ contentType: 'image/png', body: DOT }))
  await page.route('**/nyxdiffusion/models?kind=checkpoints*', async (route) => {
    const answer = await route.fetch()
    const body = (await answer.json()) as { models: Record<string, unknown>[] }
    body.models = body.models.map((entry) => ({ ...entry, ...changes[entry.name as string] }))
    for (let n = 0; n < copies; n++) body.models.push({ ...body.models[0], name: `copy_${n}`, file: `copy_${n}.safetensors` })
    await route.fulfill({ response: answer, json: body })
  })
}
const card = (page: Page, name: string) => page.locator(`[data-model-file="${name}.safetensors"]`)
const shelf = async (page: Page) => {
  await open(page)
  await goTo(page, 'Generate')
  await packs(page).getByRole('button', { name: /^Checkpoints/ }).click()
}

for (const picture of [true, false])
  test(`[MODEL-040] a checkpoint ${picture ? 'with' : 'without'} a preview says its whole name, family, size, whether it is loaded and how many pictures it made`, async ({ page }) => {
    await page.route('**/nyxdiffusion/options', async (route) => {
      const answer = await route.fetch()
      await route.fulfill({ response: answer, json: { ...(await answer.json()), model: 'fake-a.safetensors' } })
    })
    await checkpoints(page, {
      'fake-a': { picture, name: LONG, base: 'SDXL', line: 'NoobAI', size: 6.5 * 1024 ** 3, use: { used: 21, picked: 3, last: 1 } },
      'fake-b': { picture, base: '', use: { used: 0, picked: 0, last: 0 } },
    })
    await shelf(page)
    const a = card(page, 'fake-a')
    await expect(a).toContainText('SDXL · NoobAI · 6.5 GB')
    await expect(a).toContainText('21 pictures made · picked 3')
    await expect(a.locator('[data-loaded]')).toHaveText('loaded')
    await expect(card(page, 'fake-b')).toContainText('base unknown')
    await expect(card(page, 'fake-b')).toContainText('no pictures yet')
    await expect(card(page, 'fake-b').locator('[data-loaded]')).toHaveCount(0)
    // Nothing of it is cut, the longest name either, also beside the open details.
    const cut = () => a.evaluate((element) => [...element.querySelectorAll('span')].filter((one) => one.clientHeight && (one.scrollWidth > one.clientWidth + 1 || one.scrollHeight > one.clientHeight + 2)).map((one) => one.textContent))
    expect(await cut()).toEqual([])
    await a.click()
    await expect(page.getByRole('complementary', { name: 'The chosen model' })).toBeVisible()
    expect(await cut()).toEqual([])
  })

test('[MODEL-041] the recommended settings of a checkpoint are one press away, with Undo, and looking changes nothing', async ({ page, request }) => {
  const note = (defaults: object | null) => request.post('/nyxdiffusion/models/note', { data: { kind: 'checkpoints', file: 'fake-b.safetensors', defaults } })
  await note({ steps: 33, cfg: 6.5 })
  try {
    await shelf(page)
    const form = page.locator('aside').last()
    const before = await form.innerText()
    await card(page, 'fake-b').click()
    const detail = page.getByRole('complementary', { name: 'The chosen model' })
    const settings = detail.getByRole('region', { name: 'Recommended settings' })
    await expect(settings).toContainText('33 steps · CFG 6.5')
    await expect(settings).toContainText('Kept by you for this checkpoint')
    expect(await form.innerText()).toBe(before)
    // From the card itself, by the keyboard too: the card is not chosen by it.
    await detail.getByRole('button', { name: 'Close the details' }).click()
    await page.getByRole('button', { name: 'Use fake-b with its recommended settings' }).press('Enter')
    await expect(detail).toHaveCount(0)
    await expect(notice(page)).toContainText('33 steps, CFG 6.5')
    await expect(card(page, 'fake-b')).toContainText('in use')
    // Once more: they are there already, and that is said.
    await page.getByRole('button', { name: 'Use fake-b with its recommended settings' }).click()
    await expect(notice(page)).toContainText('These settings are in the form already.')
    // Changed by hand, they come back at a press, for the checkpoint in use too, and go at Undo.
    await card(page, 'fake-a').click()
    await expect(settings).toContainText('The usual settings')
    await settings.getByRole('button', { name: 'Use it with these settings' }).click()
    await expect(card(page, 'fake-a')).toContainText('in use')
    await expect(notice(page)).toContainText(/steps/)
    await expect(settings.getByRole('button', { name: 'Put them into the form' })).toBeVisible()
    await notice(page).getByRole('button', { name: 'Undo' }).click()
    await expect(card(page, 'fake-b')).toContainText('in use')
  } finally {
    await note(null)
  }
})

test('[MODEL-042] dozens of checkpoints stay compact', async ({ page }) => {
  await checkpoints(page, {}, 60)
  await shelf(page)
  await expect(card(page, 'copy_59')).toBeAttached()
  expect((await card(page, 'copy_3').boundingBox())!.height).toBeLessThan(84)
})

const pinned = (page: Page) => page.getByRole('region', { name: 'Pinned batch' })
const PIN = 'Pin beside the new ones'

test('[GEN-090] a pinned batch stays in sight and whole while new ones come, over a restart and past the limit; unpinned, it goes as any other', async ({ page, request }) => {
  test.setTimeout(170_000)
  await request.post('/nyxdiffusion/library/pin', { data: { sheet: '' } })
  // The limit is a rule one chooses: a new library keeps every draft.
  await request.post('/nyxdiffusion/storage/keep', { data: { batches: 12 } })
  await makeSheet(request, 'the first weight', 2)
  await open(page)
  await results(page)
  const first = (await sheets(request))[0]
  const block = page.locator(`[data-sheet="${first.id}"]`)
  await block.getByRole('button', { name: PIN }).click()
  await expect(pinned(page).locator(`[data-sheet="${first.id}"]`)).toBeVisible()
  // One place on the page, not two.
  await expect(block).toHaveCount(1)
  // Cleared results leave it.
  await makeSheet(request, 'the second weight', 1)
  await page.reload()
  await results(page)
  await expect(page.locator('[data-sheet]')).not.toHaveCount(1)
  await page.getByRole('button', { name: 'Clear results' }).click()
  await expect(block).toBeVisible()
  await expect(page.locator('[data-sheet]')).toHaveCount(1)
  // Thirteen more batches: twelve are kept, and the pinned one beside them with all its drafts.
  for (let n = 0; n < 13; n++) await makeSheet(request, `weight ${n}`, 1)
  await page.reload()
  await results(page)
  await expect(pinned(page).locator('[data-tile]')).toHaveCount(2)
  // Pictures added from outside and plots are kept beside the twelve: another file may have left some.
  const all = (await sheets(request)).filter((one) => !one.taken && !('trial' in one))
  expect(all).toHaveLength(13)
  expect(all.at(-1)).toMatchObject({ id: first.id, deletable: 0 })
  for (const picture of first.pictures) expect((await request.get(`/nyxdiffusion/image/${picture.id}/full`)).status()).toBe(200)
  await expect(page.getByRole('button', { name: /^Batch history · 12\/12/ })).toBeVisible()
  // It is in sight, whichever way the list is scrolled.
  await page.locator('[data-sheet]').last().scrollIntoViewIfNeeded()
  await expect(pinned(page).locator('[data-tile]').first()).toBeInViewport()
  // Picking in it works as anywhere.
  await pinned(page).locator('[data-tile]').first().click()
  await expect(pinned(page).locator('[data-tile]').first()).toHaveAttribute('aria-pressed', 'true')
  await pinned(page).locator('[data-tile]').first().click()
  // Unpinned: it leaves Results, that is said, and Undo pins it again.
  await pinned(page).getByRole('button', { name: 'Unpin' }).click()
  await expect(pinned(page)).toHaveCount(0)
  await expect(notice(page)).toContainText('has left Results')
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await expect(pinned(page)).toBeVisible()
  await pinned(page).getByRole('button', { name: 'Unpin' }).click()
  await expect(pinned(page)).toHaveCount(0)
  await makeSheet(request, 'one more', 1)
  // The one picked above and taken off again stays (SAFE-053), the other goes.
  const still = await Promise.all(first.pictures.map(async ({ id }) => (await request.get(`/nyxdiffusion/image/${id}/full`)).status()))
  expect(still.sort()).toEqual([200, 404])
  await request.post('/nyxdiffusion/storage/keep', { data: { batches: 0 } })
})

test('[GEN-091] another batch pinned takes the place of the first; one taken off the screen is unpinned, and Undo brings both back', async ({ page, request }) => {
  await makeSheet(request, 'batch one', 1)
  await makeSheet(request, 'batch two', 1)
  const [two, one] = await sheets(request)
  expect((await request.post('/nyxdiffusion/library/pin', { data: { sheet: one.id } })).status()).toBe(200)
  expect((await request.post('/nyxdiffusion/library/pin', { data: { sheet: 'no-such' } })).status()).toBe(404)
  expect((await request.post('/nyxdiffusion/library/pin', { data: {} })).status()).toBe(400)
  await open(page)
  await results(page)
  await expect(pinned(page).locator(`[data-sheet="${one.id}"]`)).toBeVisible()
  // From the keyboard, on the line of the other one.
  await page.locator(`[data-sheet="${two.id}"]`).getByRole('button', { name: PIN }).press('Enter')
  await expect(pinned(page).locator(`[data-sheet="${two.id}"]`)).toBeVisible()
  await expect(page.locator(`[data-sheet="${one.id}"]`)).toHaveCount(1)
  await expect(pinned(page)).toHaveCount(1)
  await pinned(page).getByRole('button', { name: /^Batch: / }).click()
  await page.getByRole('menuitem', { name: 'Take off this screen' }).click()
  await expect(page.locator(`[data-sheet="${two.id}"]`)).toHaveCount(0)
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await expect(pinned(page).locator(`[data-sheet="${two.id}"]`)).toBeVisible()
  // The number of kept batches changed in Settings leaves the pin.
  await request.post('/nyxdiffusion/storage/keep', { data: { batches: 50 } })
  await request.post('/nyxdiffusion/storage/keep', { data: { batches: 12 } })
  expect((await (await request.get('/nyxdiffusion/library')).json()).pinned).toBe(two.id)
  await request.post('/nyxdiffusion/library/pin', { data: { sheet: '' } })
})

test('[GEN-092] the pinned batch beside the others where there is room, over them in the smallest window; its edge is pulled and kept', async ({ page, request }) => {
  await makeSheet(request, 'wide or narrow', 1)
  await makeSheet(request, 'the newest', 1)
  const [newest, one] = await sheets(request)
  await request.post('/nyxdiffusion/library/pin', { data: { sheet: one.id } })
  await open(page)
  await results(page)
  const list = page.locator(`[data-sheet="${newest.id}"]`)
  const beside = async () => {
    const [a, b] = [(await pinned(page).boundingBox())!, (await list.boundingBox())!]
    return b.x >= a.x + a.width - 1 ? 'beside' : b.y >= a.y + a.height - 1 ? 'over' : 'overlap'
  }
  await expect(list).toBeVisible()
  expect(await beside()).toBe('beside')
  const edge = page.getByRole('separator', { name: 'Width of the pinned batch' })
  const wide = (await pinned(page).boundingBox())!.width
  await edge.press('ArrowRight')
  await expect.poll(async () => (await pinned(page).boundingBox())!.width).toBe(wide + 16)
  await page.reload()
  await results(page)
  await expect.poll(async () => (await pinned(page).boundingBox())!.width).toBe(wide + 16)
  await page.setViewportSize({ width: 960, height: 520 })
  await expect.poll(beside).toBe('over')
  await expect(list).toBeInViewport()
  await expect(edge).toBeHidden()
  await request.post('/nyxdiffusion/library/pin', { data: { sheet: '' } })
})

const list = (page: Page) => page.getByRole('navigation', { name: 'Style packs' })
const prompt = (page: Page) => page.locator('#compose-prompt')
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const FOLD_LIST = 'Fold the list away'
const FOLD_PROMPT = 'Fold the prompt and settings away'
const SHOW_LIST = 'Show the list'
const SHOW_PROMPT = 'Show the prompt and settings'

test('[UI-110] the list and the prompt fold away each by itself, apart for styles and for results, and stay so after a restart', async ({ page }) => {
  await open(page)
  // With pictures made before, Generate opens on the results.
  await page.getByRole('radio', { name: /^Styles/ }).click()
  const middle = async () => (await page.locator('[data-middle]').boundingBox())!.width
  await expect(list(page)).toBeVisible() // read after the page: until then the middle has its place too
  const wide = await middle()
  await button(page, FOLD_LIST).click()
  await expect(list(page)).toBeHidden()
  await expect(prompt(page)).toBeVisible()
  expect(await middle()).toBeGreaterThan(wide + 100)
  // The results have both, until they are folded there.
  await results(page)
  await expect(list(page)).toBeVisible()
  await button(page, FOLD_PROMPT).click()
  await expect(prompt(page)).toBeHidden()
  await expect(list(page)).toBeVisible()
  await page.reload()
  await results(page)
  await expect(prompt(page)).toBeHidden()
  await expect(list(page)).toBeVisible()
  await page.getByRole('radio', { name: /^Styles/ }).click()
  await expect(prompt(page)).toBeVisible()
  await expect(list(page)).toBeHidden()
  await button(page, SHOW_LIST).click()
  await expect(list(page)).toBeVisible()
  expect(await middle()).toBe(wide)
  // What is kept and cannot be read folds nothing.
  for (const bad of ['{broken', '7', '{"styles":3,"results":{"left":"yes"}}']) {
    await page.evaluate((value) => localStorage.setItem('nyxdiffusion.sidePanels', value), bad)
    await page.reload()
    await expect(list(page)).toBeVisible()
    await expect(prompt(page)).toBeVisible()
  }
})

test('[UI-111] what was typed and scrolled stays in a folded panel; the keyboard keeps its place, and Tab only moves on', async ({ page }) => {
  await page.setViewportSize({ width: 960, height: 520 })
  await open(page)
  await prompt(page).fill('a lighthouse')
  await prompt(page).press('Tab')
  await expect(prompt(page)).toBeVisible()
  await expect(prompt(page)).not.toBeFocused()
  const scrolled = () => list(page).evaluate((nav) => nav.scrollTop)
  await list(page).evaluate((nav) => nav.scrollTo(0, 30))
  await expect.poll(scrolled).toBe(30)
  // The button is at hand however far the list is scrolled.
  await expect(button(page, FOLD_LIST)).toBeInViewport({ ratio: 1 })
  await button(page, FOLD_LIST).press('Enter')
  await expect(button(page, SHOW_LIST)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(button(page, FOLD_LIST)).toBeFocused()
  expect(await scrolled()).toBe(30)
  await button(page, FOLD_PROMPT).press('Space')
  await expect(button(page, SHOW_PROMPT)).toBeFocused()
  await expect(prompt(page)).toBeHidden()
  await button(page, SHOW_PROMPT).press('Space')
  await expect(prompt(page)).toHaveValue('a lighthouse')
  // Both away, the smallest window still holds everything without a scroll to the side.
  await button(page, FOLD_LIST).click()
  await button(page, FOLD_PROMPT).click()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

test('[UI-112] with the prompt folded away one still generates; without a prompt the button says why, and "Write a prompt" brings the field back', async ({ page, request }) => {
  // Nothing made yet, whatever the tests before this one made.
  const empty = '**/nyxdiffusion/library'
  await page.route(empty, async (route) => {
    const answer = await route.fetch()
    await route.fulfill({ response: answer, json: { ...(await answer.json()), sheets: [], tray: [], pinned: '' } })
  })
  await open(page)
  await results(page)
  await button(page, FOLD_PROMPT).click()
  const strip = page.locator('[data-folded="right"]')
  const make = strip.getByRole('button', { name: /^Generate/ })
  await expect(make).toHaveAttribute('aria-disabled', 'true')
  await expect(make).toHaveAttribute('title', /Write a prompt/)
  await page.getByRole('button', { name: 'Write a prompt', exact: true }).click()
  await expect(prompt(page)).toBeFocused()
  await page.keyboard.type('a quiet harbour')
  await button(page, FOLD_PROMPT).click()
  const before = (await sheets(request))[0]?.id
  await page.unroute(empty)
  await make.click()
  await expect.poll(async () => (await sheets(request))[0]?.id, { timeout: 20_000 }).not.toBe(before)
  await expect(page.locator('[data-sheet]').first()).toContainText('a quiet harbour')
})

const section = async (page: Page, name: string) => {
  if ((await current(page).textContent()) !== 'Settings') await goTo(page, 'Settings')
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name, exact: true }).click()
}
const drawn = (page: Page) =>
  page.getByRole('complementary', { name: 'Preview' }).locator('[data-preview]').evaluateAll((all) =>
    Object.fromEntries(all.map((one) => { const box = one.getBoundingClientRect(); return [one.getAttribute('data-preview'), { width: box.width, height: box.height, top: box.top }] })) as Record<string, { width: number; height: number; top: number }>)

test('[UI-113] the preview of a panel is a small copy to one scale: each block as high as it is on the page', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1000 })
  await open(page)
  // The page's own heights, read off the page.
  const words = await page.locator('#compose-prompt, #compose-negative').evaluateAll((all) => all.map((one) => { let block = one as HTMLElement; while (!block.parentElement!.matches('.scroll-thin')) block = block.parentElement!; return block.getBoundingClientRect().height }))
  await page.getByRole('button', { name: /^Generation settings/ }).click()
  const fields = await page.locator('[data-field]').evaluateAll((all) => Object.fromEntries(all.map((one) => [one.getAttribute('data-field')!, one.getBoundingClientRect().height]))) as Record<string, number>
  await page.keyboard.press('Escape')
  await section(page, 'Generation fields')
  let copy = await drawn(page)
  let compared = 0
  for (const [id, height] of Object.entries(fields)) {
    if (!height || !copy[id]) continue
    expect(Math.abs(copy[id].height / 0.6 - height), `${id}: ${copy[id].height / 0.6} drawn, ${height} on the page`).toBeLessThanOrEqual(6)
    compared += 1
  }
  expect(compared).toBeGreaterThan(8)
  // Two numbers in a row, a list of its own over the whole width.
  expect(copy.width.top).toBe(copy.height.top)
  expect(copy.model.width).toBeGreaterThan(copy.width.width * 1.8)
  await section(page, 'Right panel of Generate')
  copy = await drawn(page)
  expect(Math.abs(copy.words.height / 0.6 - words[0])).toBeLessThanOrEqual(6)
  expect(Math.abs(copy.negative.height / 0.6 - words[1])).toBeLessThanOrEqual(6)
  expect(copy.words.height).toBeGreaterThan(copy.guides.height * 4)
  // Nothing in it is pressed or takes the focus.
  await expect(page.getByRole('complementary', { name: 'Preview' }).locator('button, input, textarea, select, a, [tabindex]')).toHaveCount(0)
  // A block hidden leaves its place, and the panel is that much lower.
  const last = copy.prompt.top
  await page.locator('[data-part="negative"]').getByRole('switch').click()
  await expect.poll(async () => (await drawn(page)).negative).toBeUndefined()
  expect((await drawn(page)).prompt.top).toBeLessThan(last - copy.negative.height)
  await page.locator('[data-part="negative"]').getByRole('switch').click()
  await expect.poll(async () => !!(await drawn(page)).negative).toBe(true)
  await section(page, 'Anatomy panel')
  copy = await drawn(page)
  expect(copy.tool.height).toBeGreaterThan(copy.guide.height * 4)
})
