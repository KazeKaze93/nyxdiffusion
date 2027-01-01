import { expect, test, type APIRequestContext, type Page, type Route } from '@playwright/test'

import { titlesOf } from '../src/lib/subtitles'
import { goTo, makeSheet, notice, open, results, settled, sheets, splitFrame, tab } from './helpers'

/* Small things of the page read through by hand: a number typed instead of dragged, a window closed by
 * the way, a press made twice, a list that did not come, a word left in English. */

const panel = (page: Page) => page.locator('aside').last()
const footer = (page: Page) => page.locator('footer')
const CARD = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABgAAAAgCAIAAACHPC9vAAAAQUlEQVR4nGM8YaPBQA3ARBVTGEYNGpqBzYIppLHlBDE6b/hY0MRFTKMGEQSjYUQYjIbRiA4jxtEKkiAYfLFGNYMAVq8FmcVXzlIAAAAASUVORK5CYII=', 'base64')
const says = (page: Page, language: string) => page.addInitScript((language) => localStorage.setItem('nyxdiffusion.language', language), language)
/** Answers of an address come late, and how many there were is counted. */
async function slowly(page: Page, address: string, method = 'POST') {
  const seen = { count: 0 }
  await page.route(address, async (route: Route) => {
    if (route.request().method() !== method) return route.fallback()
    seen.count += 1
    await new Promise((done) => setTimeout(done, 700))
    await route.continue().catch(() => undefined)
  })
  return seen
}
const twice = (button: import('@playwright/test').Locator) => button.evaluate((element: HTMLElement) => { element.click(); setTimeout(() => element.click(), 30) })

/** So many pictures in work and nothing else in the tray. */
async function picked(request: APIRequestContext, count = 1) {
  await settled(request)
  for (const { id } of (await (await request.get('/nyxdiffusion/library')).json()).tray) await request.post('/nyxdiffusion/mark', { data: { id, picked: false } })
  await makeSheet(request, 'a boat at the pier', count)
  const ids = (await sheets(request))[0].pictures.map((picture) => picture.id)
  for (const id of ids) expect((await request.post('/nyxdiffusion/mark', { data: { id, picked: true } })).ok()).toBe(true)
  return ids
}
async function letter(page: Page) {
  await open(page)
  await footer(page).getByRole('button', { name: /^Seed/ }).first().hover()
  await page.locator('[data-tray-panel]').getByRole('button', { name: 'Letter', exact: true }).click()
}
async function fix(page: Page, id: string, tool: string) {
  await page.addInitScript((kept) => {
    if (sessionStorage.getItem('begun')) return
    sessionStorage.setItem('begun', '1')
    sessionStorage.setItem('nyxdiffusion.begun', '1'); localStorage.setItem('nyxdiffusion.station', JSON.stringify(kept))
  }, { station: 'fix', fixing: id })
  await open(page)
  await page.getByRole('group', { name: 'Tool of the Fix station' }).getByRole('button', { name: tool, exact: true }).click()
}

test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

test('[LETTER-006] the paper of a comic page takes a typed number, and its colour when the picker is closed', async ({ page, request }) => {
  await picked(request)
  await letter(page)
  await page.getByRole('button', { name: 'Comic page', exact: true }).click()
  const paper = page.locator('#cl-page-body')
  if (!(await paper.isVisible())) await page.getByRole('button', { name: 'Page', exact: true }).last().click()
  const gutter = paper.locator('div.space-y-1\\.5').filter({ has: page.getByRole('slider', { name: 'Gutter' }) })
  await gutter.getByTitle('Type a value').click()
  await gutter.getByRole('textbox', { name: 'Gutter' }).fill('64')
  await gutter.getByRole('textbox', { name: 'Gutter' }).press('Enter')
  await expect(page.getByRole('slider', { name: 'Gutter' })).toHaveAttribute('aria-valuenow', '64')
  const asked = page.waitForRequest((sent) => sent.url().includes('/letter/page') && sent.method() === 'POST' && (sent.postData() ?? '').includes('#336699'))
  await page.getByLabel('Page background colour').evaluate((element: HTMLInputElement) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(element, '#336699')
    for (const kind of ['input', 'change']) element.dispatchEvent(new Event(kind, { bubbles: true }))
  })
  expect((await asked).postData()).toContain('64')
  await expect(page.getByLabel('Page background colour')).toHaveValue('#336699')
})

test('[LETTER-007] an object whose name was looked at and left goes on being named by its text', async ({ page, request }) => {
  await picked(request)
  await letter(page)
  await expect(page.getByText(/^Bubbles found/)).toBeVisible()
  await page.getByRole('button', { name: '+ Caption' }).or(page.getByRole('button', { name: 'Caption', exact: true })).first().click()
  const rows = page.getByRole('list', { name: 'Objects' }).getByRole('listitem')
  await expect(rows.last()).toBeVisible()
  const text = panel(page).getByRole('textbox', { name: 'Text', exact: true })
  await text.fill('At dawn')
  await text.press('Enter')
  await expect(rows.filter({ has: page.getByTitle(/^Double-click to rename/) }).last()).toHaveAccessibleName('At dawn')
  await rows.last().getByTitle(/^Double-click to rename/).dblclick()
  await page.getByRole('textbox', { name: 'Name', exact: true }).press('Enter')
  if (!(await text.isVisible())) await rows.last().getByTitle(/^Double-click to rename/).click()
  await text.fill('At dusk')
  await text.press('Enter')
  await expect(rows.last()).toHaveAccessibleName('At dusk')
})

test('[LETTER-008] the strip of a comic that did not come is asked for again', async ({ page, request }) => {
  await picked(request)
  let lost = true
  await page.route('**/nyxdiffusion/letter/page/saved', (route) => (lost ? route.fulfill({ status: 500, json: { error: 'The disk is busy.' } }) : route.continue()))
  await letter(page)
  await page.getByRole('button', { name: 'Comic page', exact: true }).click()
  const strip = page.getByRole('region', { name: 'Pages of the comic' })
  const again = strip.getByRole('button', { name: 'Try again' })
  await expect(again).toBeVisible()
  lost = false
  await again.click()
  await expect(strip.getByRole('button', { name: /^Comic: / })).toBeVisible()
})

test('[STYLE-028] Escape does not throw away a style being written', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  await tab(page, 'Styles').click()
  await page.getByRole('navigation', { name: 'Style packs' }).getByRole('button', { name: 'New style…' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0) // nothing written: it closes as any window
  await page.getByRole('navigation', { name: 'Style packs' }).getByRole('button', { name: 'New style…' }).click()
  await dialog.getByRole('textbox').first().fill('Fog on the pier')
  await page.keyboard.press('Escape')
  await expect(dialog.getByRole('textbox').first()).toHaveValue('Fog on the pier')
})

test('[ADJUST-001] a number typed with a comma is that number, and a word is no zero; a late answer stays off another picture', async ({ page, request }) => {
  const ids = await picked(request, 2)
  await fix(page, ids[0], 'Adjust')
  const slider = page.getByRole('slider', { name: 'Temperature', exact: true })
  const row = slider.locator('..')
  const type = async (what: string) => {
    await row.getByRole('button').last().click()
    await row.getByRole('textbox').fill(what)
    await row.getByRole('textbox').press('Enter')
  }
  await type('1,5')
  const now = Number(await slider.getAttribute('aria-valuenow'))
  expect(now).toBeGreaterThanOrEqual(1)
  expect(now).toBeLessThanOrEqual(2) // to its nearest step, and not 15
  await type('bright')
  await expect(slider).toHaveAttribute('aria-valuenow', String(now))

  // Auto levels asked for on the first picture, answered while the second one is open.
  let go: () => void = () => undefined
  const gone = new Promise<void>((done) => { go = done })
  await page.route('**/nyxdiffusion/adjust/auto-levels', async (route) => { await gone; await route.continue().catch(() => undefined) })
  const auto = page.getByRole('button', { name: /^Auto/ }).first()
  const asked = page.waitForRequest('**/nyxdiffusion/adjust/auto-levels')
  await auto.click()
  await asked
  await footer(page).getByRole('button', { name: /^Seed/ }).filter({ has: page.locator(`img[src*="${ids[1]}"]`) }).hover()
  await page.locator('[data-tray-panel]').getByRole('button', { name: 'Fix', exact: true }).click()
  await expect(slider).toHaveAttribute('aria-valuenow', '0')
  const steps: string[] = []
  page.on('request', (sent) => { if (sent.url().endsWith('/adjust/preview')) steps.push(sent.postData() ?? '') })
  const came = page.waitForResponse('**/nyxdiffusion/adjust/auto-levels')
  go()
  await came
  await page.waitForTimeout(700)
  expect(steps.filter((body) => body.includes('levels'))).toEqual([])
})

test('[MODEL-029] a download that cannot be asked for again stays in the list with its button', async ({ page }) => {
  const job = { id: 'd1', state: 'failed', error: 'The connection was lost.', version: 12, model: 1, name: 'Look', file: 'look.safetensors', kind: 'loras', folder: 'loras', size: 1000, done: 250, path: '' }
  await page.route('**/nyxdiffusion/civitai/**', (route) => {
    const url = route.request().url()
    if (url.includes('/downloads')) return route.fulfill({ json: { jobs: [job] } })
    if (url.endsWith('/download')) return route.fulfill({ status: 502, json: { error: 'Civitai does not answer.' } })
    if (url.includes('/search')) return route.fulfill({ json: { items: [], next: null } })
    if (url.includes('/enums')) return route.fulfill({ json: { types: ['LORA'], bases: ['Illustrious'] } })
    return route.fulfill({ json: { set: false, from: '', end: '', models: [], kind: 'loras' } })
  })
  await open(page)
  await goTo(page, 'Catalog')
  await page.getByRole('tab', { name: 'Downloads' }).click()
  const again = page.getByRole('button', { name: 'Try again' })
  await expect(again).toBeVisible()
  const sent = page.waitForResponse('**/civitai/download')
  await again.click()
  await sent
  await expect(page.getByText('Civitai does not answer.').first()).toBeVisible()
  await expect(again).toBeVisible()
})

test('[MODEL-030] another order of the search does not tie it to the base model of that day', async ({ page }) => {
  await page.route('**/nyxdiffusion/civitai/search?*', (route) => route.fulfill({ json: { items: [], next: null } }))
  await open(page)
  await page.evaluate(() => localStorage.removeItem('nyxdiffusion.civitai'))
  await goTo(page, 'Catalog')
  await expect(page.getByRole('combobox', { name: 'Sort' })).toBeVisible()
  await page.getByRole('combobox', { name: 'Sort' }).click()
  await page.getByRole('option', { name: 'Most Downloaded' }).click()
  const kept = () => page.evaluate(() => JSON.parse(localStorage.getItem('nyxdiffusion.civitai') ?? '{}') as { sort?: string; bases?: string[]; basesChosen?: boolean })
  await expect.poll(async () => (await kept()).sort).toBe('Most Downloaded')
  // The checkpoint is of another family the next time: its own base models are asked for.
  await page.evaluate(() => {
    const now = JSON.parse(localStorage.getItem('nyxdiffusion.civitai')!) as Record<string, unknown>
    localStorage.setItem('nyxdiffusion.civitai', JSON.stringify({ ...now, bases: ['Flux.1 D'] }))
  })
  const asked = page.waitForRequest((sent) => sent.url().includes('/civitai/search?'))
  await open(page) // the Catalog opens again by itself
  const query = new URL((await asked).url()).searchParams
  expect(query.get('sort')).toBe('Most Downloaded')
  expect(query.get('baseModels') ?? '').not.toContain('Flux')
})

test('[MODEL-031] a page of Hugging Face that did not come is asked for again', async ({ page }) => {
  await page.route('**/nyxdiffusion/civitai/search?*', (route) => route.fulfill({ json: { items: [], next: null } }))
  await page.route('**/nyxdiffusion/hf/search?*', (route) => route.fulfill({ json: { models: [{ id: 'maker/fits', downloads: 1, likes: 1, pipeline: 'text-to-image', tags: [], gated: false, updated: '' }], next: null } }))
  let lost = true
  await page.route('**/nyxdiffusion/hf/model?*', (route) => (!lost ? route.fulfill({ json: { id: 'maker/fits', rev: 'a'.repeat(40), gated: false, pipeline: 'text-to-image', tags: [], license: 'mit', downloads: 9, likes: 1, token: false, memory: 1, files: [] } }) : route.fulfill({ status: 502, json: { error: 'Hugging Face does not answer.' } })))
  await open(page)
  await goTo(page, 'Catalog')
  await page.getByRole('tab', { name: 'Hugging Face' }).click()
  await page.getByRole('option', { name: 'fits' }).click()
  const model = page.getByRole('complementary', { name: 'The model on Hugging Face' })
  await expect(model).toContainText('Hugging Face does not answer.')
  lost = false
  await model.getByRole('button', { name: 'Try again' }).click()
  await expect(model).toContainText('No model files in it')
})

test('[UI-071] of several files dropped, the one put to use leaves the window and the others stay; one refused stays too', async ({ page }) => {
  await open(page)
  await page.evaluate(async () => {
    const data = new DataTransfer()
    for (const colour of ['red', 'blue']) {
      const canvas = new OffscreenCanvas(64, 64)
      const pen = canvas.getContext('2d')!
      pen.fillStyle = colour
      pen.fillRect(0, 0, 64, 64)
      data.items.add(new File([await canvas.convertToBlob({ type: 'image/png' })], `${colour}.png`, { type: 'image/png' }))
    }
    for (const type of ['dragover', 'drop']) document.querySelector('main')!.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data }))
  })
  const reading = page.getByRole('dialog', { name: 'File details' })
  await expect(reading).toContainText('red.png')
  await reading.getByRole('button', { name: 'Put it in the tray' }).click()
  await expect(reading).toContainText('blue.png')
  await expect(reading).not.toContainText('red.png')
  const refuse = (route: Route) => route.fulfill({ status: 400, json: { error: 'The disk is full.' } })
  await page.route('**/nyxdiffusion/library/add*', refuse)
  await page.route('**/nyxdiffusion/import*', refuse)
  await reading.getByRole('button', { name: 'Put it in the tray' }).click()
  await expect(page.getByText(/The disk is full\./).first()).toBeVisible()
  await expect(reading).toContainText('blue.png')
  await page.unrouteAll()
  await reading.getByRole('button', { name: 'Add it to the library' }).click()
  await expect(reading).toHaveCount(0)
})

test('[GEN-056] HyperTile stays on beside a LoRA in a region in every language', async ({ page }) => {
  await says(page, 'eo')
  await open(page)
  await goTo(page, 'Verki')
  await tab(page, 'Styles').click()
  await splitFrame(page)
  await page.getByRole('textbox', { name: /^Prompt of region 1,/ }).fill('a girl')
  await page.locator('aside').getByRole('button', { name: /^Generation settings: / }).click()
  const form = page.getByRole('region', { name: 'Generation settings' })
  const head = form.getByRole('button', { name: /^Sampling options/ })
  if ((await head.getAttribute('aria-expanded')) !== 'true') await head.click()
  const row = form.getByRole('switch', { name: 'HyperTile', exact: true })
  await row.click()
  await expect(row).toBeChecked()
  await page.keyboard.press('Escape')
  await page.locator('aside').getByText(/^Columns · /).click()
  await page.getByRole('textbox', { name: /^Prompt of region 1,/ }).fill('a girl, <lora:detail_slider:0.6>')
  const grip = page.getByRole('separator', { name: 'Between region 1 and region 2' })
  const box = (await grip.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x - 60, box.y + box.height / 2, { steps: 5 })
  await page.mouse.up()
  await page.waitForTimeout(200)
  await expect(page.getByRole('status').filter({ hasText: 'HyperTile is off' })).toHaveCount(0)
  await page.locator('aside').getByRole('button', { name: /^Generation settings: / }).click()
  await expect(form.getByRole('switch', { name: 'HyperTile', exact: true })).toBeChecked()
  await form.getByRole('switch', { name: 'HyperTile', exact: true }).click()
  await page.keyboard.press('Escape')
})

test('[CN-012] a pose set by hand is kept from Escape and a click beside; a press alone is no step of Undo', async ({ page, request }) => {
  expect((await request.post('/nyxdiffusion/references/add?name=posed.png', { data: CARD })).ok()).toBe(true)
  await open(page)
  await goTo(page, 'Generate')
  await tab(page, 'Styles').click()
  await page.getByRole('button', { name: /^Reference images/ }).click()
  await page.getByRole('button', { name: 'posed: press to use it' }).click()
  await page.getByRole('button', { name: 'Set the pose by hand' }).click()
  const dialog = page.getByRole('dialog', { name: 'Set the pose by hand' })
  await expect(dialog).toContainText('The test engine cannot read poses.')
  await dialog.getByRole('button', { name: 'Add a figure' }).click()
  const joints = dialog.locator('circle[data-joint]')
  await expect(joints).toHaveCount(18)
  await joints.first().click()
  await page.keyboard.press('Escape')
  await page.mouse.click(4, 4)
  await expect(joints).toHaveCount(18)
  await dialog.getByRole('button', { name: 'Undo' }).click()
  await expect(joints).toHaveCount(0)
  await page.keyboard.press('Escape') // nothing of one's own any more
  await expect(dialog).toHaveCount(0)
})

test('[UI-072] two presses are one QR code, one recipe and one layout', async ({ page }) => {
  const codes = await slowly(page, '**/nyxdiffusion/references/qr')
  const recipes = await slowly(page, '**/nyxdiffusion/recipes/save')
  await open(page)
  await goTo(page, 'Generate')
  await tab(page, 'Styles').click()
  await page.getByLabel('Prompt', { exact: true }).fill('a lighthouse')
  await page.getByRole('navigation', { name: 'Style packs' }).getByRole('button', { name: /^Reference images/ }).click()
  await page.getByRole('button', { name: 'A QR code', exact: true }).click()
  await page.getByLabel('What the code says: a link or a few words').fill('https://example.com/twice')
  await twice(page.getByRole('button', { name: 'Make the QR code' }))
  await expect(page.getByLabel('What the code says: a link or a few words')).toHaveCount(0)
  expect(codes.count).toBe(1)
  await goTo(page, 'Recipes')
  await twice(page.getByRole('button', { name: 'Save as a recipe' }))
  await expect.poll(() => recipes.count).toBe(1)
  await page.waitForTimeout(900)
  expect(recipes.count).toBe(1)
  const layouts = await slowly(page, '**/nyxdiffusion/setups/save')
  await goTo(page, 'Settings')
  await page.getByRole('navigation', { name: /Settings/ }).getByRole('button', { name: /^Layouts/ }).first().click()
  await page.getByRole('button', { name: 'Save as a new layout' }).click()
  await page.getByPlaceholder('e.g. My layout').fill('Twice')
  await twice(page.getByRole('button', { name: 'Save the layout' }))
  await page.waitForTimeout(1200)
  expect(layouts.count).toBe(1)
  // Nothing is left behind for the tests of the layouts.
  await page.unroute('**/nyxdiffusion/setups/save')
  const { setups } = await (await page.request.get('/nyxdiffusion/setups')).json()
  for (const one of setups.filter((entry: { name: string }) => entry.name === 'Twice'))
    expect((await page.request.post('/nyxdiffusion/setups/delete', { data: { id: one.id } })).ok()).toBe(true)
})

test('[UI-073] the library that did not come into the picker is asked for again', async ({ page, request }) => {
  await picked(request)
  let lost = true
  await page.route('**/nyxdiffusion/library/search*', (route) => (lost ? route.fulfill({ status: 500, json: { error: 'The disk is busy.' } }) : route.continue()))
  await open(page)
  await goTo(page, 'Generate')
  await panel(page).getByRole('button', { name: 'Add a ControlNet' }).click()
  const from = page.locator('[data-picture-sources]')
  await from.getByRole('radio', { name: 'Library', exact: true }).click()
  await expect(from.getByRole('alert')).toContainText('The disk is busy.')
  lost = false
  await from.getByRole('button', { name: 'Try again' }).click()
  await expect(from.getByRole('button', { name: /^Seed / }).first()).toBeVisible()
})

test('[UI-074] a piece of a collage has the shape of the picture, not of the settings it was made with', async ({ page, request }) => {
  await picked(request)
  await page.route('**/nyxdiffusion/library', async (route) => {
    const answer = await (await route.fetch()).json()
    for (const one of answer.tray) Object.assign(one, { width: 600, height: 300 })
    await route.fulfill({ json: answer })
  })
  await open(page)
  await footer(page).getByRole('button', { name: 'With these' }).click()
  await page.getByRole('menuitem', { name: 'Make a collage…' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText(/600\s*×\s*300/)
})

test('[FIX-011] words written in Text while its picture is on its way are not written over by it', async ({ page, request }) => {
  const [id] = await picked(request)
  await page.addInitScript(`sessionStorage.setItem('nyxdiffusion.begun', '1'); localStorage.setItem('nyxdiffusion.station', JSON.stringify({ station: 'fix', fixing: '${id}' }))`)
  let come = () => {}
  const held = new Promise<void>((go) => (come = go))
  const asked = page.waitForRequest(/\/text\/session\?/)
  await page.route(/\/text\/session\?/, async (route) => {
    await held
    await route.continue()
  })
  await open(page)
  await page.getByRole('button', { name: 'Text', exact: true }).first().click()
  await asked
  await page.locator('aside').getByRole('button', { name: 'Model pass' }).click()
  const words = page.locator('aside textarea[aria-autocomplete="list"]').first()
  await words.fill('a sign over the door')
  const came = page.waitForResponse(/\/text\/session\?/)
  come()
  await came
  await expect(page.getByText(/^(No text found by itself|Possible text areas)/).first()).toBeVisible()
  await expect(words).toHaveValue('a sign over the door')
})

test('[EDIT-010] a collage whose pieces could not be cut out says so', async ({ page, request }) => {
  await picked(request)
  await page.route('**/nyxdiffusion/options', async (route) => {
    const answer = await (await route.fetch()).json()
    answer.repaint = { ...answer.repaint, mask: { sam: '', finds: [], ...answer.repaint?.mask, cutout: 'BiRefNet' } }
    await route.fulfill({ json: answer })
  })
  // The engine went away between the preview and the making.
  await page.route('**/nyxdiffusion/collage', async (route) => route.fulfill({ json: { ...(await (await route.fetch()).json()), cut: false } }))
  await open(page)
  await footer(page).getByRole('button', { name: 'With these' }).click()
  await page.getByRole('menuitem', { name: 'Make a collage…' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: /^Lay seed/ }).first().click()
  await expect(dialog.getByRole('switch', { name: 'Background taken away' })).toBeChecked()
  await dialog.getByRole('button', { name: 'Make it and redraw' }).click()
  await expect(page.getByText('The pieces are in the collage with their backgrounds: they could not be cut out.')).toBeVisible()
})

test('[GEN-057] the weight of a LoRA goes into its note once, when the slider is let go; an emptied field shows what is used', async ({ page }) => {
  let notes = 0
  await page.route('**/nyxdiffusion/models/note', (route) => { notes += 1; return route.continue() })
  await open(page)
  await goTo(page, 'Generate')
  const words = panel(page).getByLabel('Prompt', { exact: true })
  await words.fill('a pier, <lora:detail_slider:0.6>')
  await words.blur()
  await panel(page).getByRole('button', { name: /^detail_slider 0\.60/ }).click()
  const popover = page.getByRole('dialog', { name: 'detail_slider: its weight and trigger words' })
  const keep = popover.getByRole('switch').or(popover.getByRole('checkbox', { name: /^Keep/ })).last()
  await keep.click()
  await page.waitForTimeout(300)
  notes = 0
  const box = (await popover.getByRole('slider').boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  for (let step = 1; step <= 8; step += 1) await page.mouse.move(box.x + box.width / 2 + step * 8, box.y + box.height / 2)
  await page.waitForTimeout(200)
  expect(notes).toBe(0)
  await page.mouse.up()
  await expect.poll(() => notes).toBe(1)
  await keep.click()
  await page.keyboard.press('Escape')
  await words.fill('a pier, <lora:detail_slider:0@0,1@0.5>')
  await words.blur()
  await panel(page).getByRole('button', { name: /^detail_slider over the steps/ }).click()
  const written = popover.getByRole('textbox').first()
  await written.fill('')
  await written.blur()
  await expect(written).toHaveValue('0@0,1@0.5')
  // The tests after this one find the LoRA as it was.
  await page.request.post('/nyxdiffusion/models/note', { data: { kind: 'loras', file: 'detail_slider.safetensors', weight: null, triggers: null } })
})

test('[UI-075] no English word is left inside a sentence of another language', async ({ page, request }) => {
  await picked(request, 2)
  await says(page, 'ru')
  await page.goto('/')
  await footer(page).getByRole('button', { name: 'С выбранными' }).click()
  await page.getByRole('menuitem', { name: /комикс/i }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('checkbox').first().click()
  await expect(dialog).not.toContainText('1 picture')
  await expect(dialog.getByRole('checkbox').first()).not.toHaveAccessibleName(/panel/)
  await page.keyboard.press('Escape')
  // What was taken from a picture is named in the language too.
  await page.getByRole('navigation').first().getByRole('button', { name: 'Библиотека', exact: true }).click()
  await page.locator('[data-found]').first().hover()
  await page.locator('[data-found]').first().getByRole('button', { name: 'Настройки', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Взять', exact: true }).first().click()
  await expect(page.getByText(/^Взято из .*: [а-яё ]+\.$/).first()).toBeVisible()
})

test('[GEN-058] a picture made without what was asked for says so: the checkpoint that is gone, the reference deleted', async ({ page, request }) => {
  await settled(request)
  let state = 'running'
  const job = () => ({ id: 'j1', kind: 'repaint', state, done: state === 'done' ? 1 : 0, total: 1, label: 'Repaint', created: 1, notes: { gone: 'old_one.safetensors', lost: true } })
  await page.route('**/nyxdiffusion/jobs', (route) => route.fulfill({ json: { jobs: [job()] } }))
  await page.route('**/nyxdiffusion/library', async (route) => route.fulfill({ json: { ...(await (await route.fetch()).json()), jobs: [job()] } }))
  await open(page)
  await page.waitForTimeout(1200)
  state = 'done'
  await expect(notice(page)).toContainText('The checkpoint old_one.safetensors is not here: the one that is loaded was used. A reference picture was deleted before this was made')
})

test('[COLOUR-011] a picture cut out that came back with a background says why, and what takes it away', async ({ page, request }) => {
  await settled(request)
  let state = 'running'
  const job = () => ({ id: 'j1', kind: 'instruct', state, done: state === 'done' ? 4 : 0, total: 4, label: 'Change', created: 1, notes: { opaque: 3 } })
  await page.route('**/nyxdiffusion/jobs', (route) => route.fulfill({ json: { jobs: [job()] } }))
  await page.route('**/nyxdiffusion/library', async (route) => route.fulfill({ json: { ...(await (await route.fetch()).json()), jobs: [job()] } }))
  await open(page)
  await page.waitForTimeout(1200)
  state = 'done'
  await expect(notice(page)).toContainText('so the picture has a background again: 3 of 4. Save without background takes it away.')
})

test('[MODEL-127] a job says which of several checkpoints of one name was used, or that the one here is another file', async ({ page, request }) => {
  await settled(request)
  let state = 'running'
  const job = () => ({ id: 'j1', kind: 'finish', state, done: state === 'done' ? 1 : 0, total: 1, label: 'Hires fix', created: 1, notes: { alike: ['nyx', 'a\\nyx.safetensors'], other: ['dream', 'dream.safetensors'] } })
  await page.route('**/nyxdiffusion/jobs', (route) => route.fulfill({ json: { jobs: [job()] } }))
  await page.route('**/nyxdiffusion/library', async (route) => route.fulfill({ json: { ...(await (await route.fetch()).json()), jobs: [job()] } }))
  await open(page)
  await page.waitForTimeout(1200)
  state = 'done'
  await expect(notice(page)).toContainText('Several checkpoints here are called nyx: a\\nyx.safetensors was used. The checkpoint dream.safetensors here is another file than the one the picture was made with.')
})

test('[MODEL-127] File details names how many files here have the name of its checkpoint', async ({ page }) => {
  let model: Record<string, unknown> = { here: true, name: 'nyx', alike: 2 }
  await page.route('**/nyxdiffusion/picture/read*', async (route) => {
    const json = await (await route.fetch()).json()
    return route.fulfill({ json: { ...json, format: 'a1111', settings: { ...json.settings, model: 'nyx' }, host: { ...json.host, model }, take: { ...json.take, model: 'a\\nyx.safetensors' } } })
  })
  await open(page)
  await goTo(page, 'Generate')
  const drop = () => page.evaluate(async () => {
    const data = new DataTransfer()
    const canvas = new OffscreenCanvas(64, 64)
    canvas.getContext('2d')!.fillRect(0, 0, 64, 64)
    data.items.add(new File([await canvas.convertToBlob({ type: 'image/png' })], 'one.png', { type: 'image/png' }))
    for (const type of ['dragover', 'drop']) document.querySelector('main')!.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data }))
  })
  const reading = page.getByRole('dialog', { name: 'File details' })
  await drop()
  await expect(reading).toContainText('2 files here have this name: a\\nyx.safetensors is taken')
  await page.keyboard.press('Escape')
  await expect(reading).toHaveCount(0)
  model = { here: true, name: 'nyx', other: true }
  await drop()
  await expect(reading).toContainText('the file of this name here is another one')
})

test('[PLOT-016] the picture being made is counted past one that failed', async ({ page, request }) => {
  await settled(request)
  const job = { id: 'j1', kind: 'sheet', state: 'running', done: 1, total: 4, progress: 0.5, label: '', created: 1, pictures: [], notes: { failed: 1 } }
  await page.route('**/nyxdiffusion/jobs', (route) => route.fulfill({ json: { jobs: [job] } }))
  await page.route('**/nyxdiffusion/library', async (route) => route.fulfill({ json: { ...(await (await route.fetch()).json()), jobs: [job] } }))
  await open(page)
  const queue = page.getByRole('button', { name: /^Queue: / })
  await expect(queue).toHaveAccessibleName(/\b3 of 4\b/)
  await queue.click()
  await expect(page.getByRole('dialog', { name: 'Queue' }).getByRole('list', { name: 'Being made' })).toContainText('3 of 4')
})

test('[UI-076] an edit that came back shows itself in the large view of its own picture only', async ({ page, request }) => {
  const ids = await picked(request, 2)
  await open(page)
  await results(page)
  let changes = 1
  await page.route('**/nyxdiffusion/edits/editors', (route) => route.fulfill({ json: { local: true, editors: [{ id: 'krita', name: 'Krita' }], chosen: 'krita', folder: '' } }))
  await page.route('**/nyxdiffusion/edits/open', (route) => route.fulfill({ json: { file: 'x.png', editor: 'Krita', draft: ids[0] } }))
  await page.route('**/nyxdiffusion/edits/state?*', (route) => route.fulfill({ json: { changes, newest: ids[0] } }))
  const large = page.locator('[aria-label="Picture, large"]')
  await page.locator(`main [data-tile] img[src*="${ids[0]}"]`).first().dblclick()
  await page.getByRole('button', { name: 'More', exact: true }).last().click()
  await page.getByRole('button', { name: 'Edit in Krita' }).click()
  await page.waitForTimeout(500)
  await page.keyboard.press('ArrowRight')
  await expect(large.locator(`img[src*="${ids[1]}"]`).first()).toBeVisible()
  changes = 2
  await expect(page.getByText('An edit came back as a new version.').first()).toBeVisible({ timeout: 10_000 })
  await page.waitForTimeout(400)
  await expect(large.locator(`img[src*="${ids[1]}"]`).first()).toBeVisible()
})

test('[LIB-004] settings that cannot be read from a picture of the library are said to be', async ({ page, request }) => {
  await picked(request)
  await open(page)
  await goTo(page, 'Library')
  const found = page.locator('[data-found]').first()
  await expect(found).toBeVisible()
  await page.route('**/nyxdiffusion/image/**full**', (route) => route.fulfill({ status: 404, json: { error: 'gone' } }))
  await found.hover()
  await found.getByRole('button', { name: 'Settings', exact: true }).click()
  await expect(page.getByText('The picture could not be read.').first()).toBeVisible()
  await expect(page.getByRole('dialog', { name: 'File details' })).toHaveCount(0)
})

test('[VIDEO-031] two presses put one sound on a film; without a video model a failure is still said', async ({ page, request }) => {
  await page.addInitScript(() => localStorage.removeItem('nyxdiffusion.video.form'))
  const rate = 8000
  const wav = Buffer.alloc(44 + rate * 2)
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + rate * 2, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(rate * 2, 40)
  for (let at = 0; at < rate; at += 1) wav.writeInt16LE(Math.round(9000 * Math.sin(at / 3)), 44 + at * 2)
  expect((await request.post('/nyxdiffusion/sounds/import?name=tone.wav', { data: wav })).ok()).toBe(true)
  await open(page)
  const made = await request.get('/nyxdiffusion/videos')
  if (!(await made.json()).sheets.length) {
    await goTo(page, 'Video')
    const form = page.getByRole('complementary', { name: 'Video to make' })
    await form.getByLabel('Prompt', { exact: true }).fill('circles drift')
    const making = page.waitForResponse((answer) => answer.url().endsWith('/nyxdiffusion/video') && answer.request().method() === 'POST')
    await form.getByRole('button', { name: /^Generate \d+ videos?$/ }).click()
    await making
    await settled(request)
  }
  await goTo(page, 'Video')
  let asked = 0
  await page.route('**/nyxdiffusion/video/sound', async (route) => { asked += 1; await new Promise((done) => setTimeout(done, 500)); await route.fulfill({ status: 400, json: { error: 'The sound cannot be put there.' } }) })
  await page.locator('[data-film]').first().click()
  const player = page.getByRole('complementary', { name: 'Chosen video' })
  await twice(player.getByRole('button', { name: 'Use this sound' }))
  await page.waitForTimeout(900)
  expect(asked).toBe(1)

  await page.route('**/nyxdiffusion/options', async (route) => {
    const answer = await (await route.fetch()).json()
    await route.fulfill({ json: { ...answer, video: { ...answer.video, models: [] } } })
  })
  await page.reload()
  await goTo(page, 'Video')
  await expect(page.getByText(/^There is no video model here\./)).toBeVisible()
  await page.locator('[data-film]').first().click()
  await player.getByRole('button', { name: 'Use this sound' }).click()
  await expect(page.getByRole('complementary', { name: 'Video to make' }).getByRole('alert')).toHaveText('The sound cannot be put there.')
})

test('[VIDEO-032] subtitles lie where the clips will be when a crossfade is shortened to fit', async ({ page }) => {
  // By the clips as they will be joined: the second starts at 1.5, not at 0.
  const clip = { from: 0, speed: 1 }
  expect(titlesOf([{ ...clip, id: 'a', to: 2, fade: 0 }, { ...clip, id: 'b', to: 1, fade: 0.5 }], new Map([['b', [{ from: 0, to: 1, text: 'Hello' }]]])).map((title) => title.from)).toEqual([1.5])
  await page.route('**/nyxdiffusion/audio/words', (route) => route.fulfill({ json: { text: '', language: 'English', lines: [{ from: 0, to: 0.2, text: 'Hello' }] } }))
  await open(page)
  const { sheets: films } = await (await page.request.get('/nyxdiffusion/videos')).json()
  const id = films[0].pictures[0].finished || films[0].pictures[0].id
  await page.evaluate((id) => {
    const clip = { id, from: 0, to: 0.2, speed: 0.25 }
    localStorage.setItem('nyxdiffusion.video.edit', JSON.stringify({ clips: [{ ...clip, fade: 0 }, { ...clip, fade: 2 }], music: null, sound: true, titles: [], shape: 'film', fit: 'crop' }))
  }, id)
  await page.reload()
  await goTo(page, 'Video')
  await page.getByRole('button', { name: 'Edit video' }).click()
  const editor = page.getByRole('main', { name: 'Video editor' })
  await expect(editor.locator('[data-clip]')).toHaveCount(2)
  await editor.getByRole('button', { name: 'Subtitles from speech' }).click()
  await expect(editor.getByRole('region', { name: 'Titles' }).getByRole('listitem')).toHaveCount(2)
  const saving = page.waitForEvent('download')
  await editor.getByRole('button', { name: 'Save as .srt' }).click()
  const srt = Buffer.concat(await (await (await saving).createReadStream()).toArray()).toString()
  // Two clips of 0.8 s and a crossfade of half a clip at most: the second begins at 0.4.
  expect(srt).toContain('2\n00:00:00,400 -->')
  await page.evaluate(() => localStorage.removeItem('nyxdiffusion.video.edit'))
})

test('[VIDEO-033] the eyes painted on an enlarged picture are repainted where they are', async ({ page, request }) => {
  const [id] = await picked(request)
  const { settings, finish: before } = await (await request.get('/nyxdiffusion/options')).json()
  expect((await request.post('/nyxdiffusion/finish', { data: { ids: [id], how: { ...(settings.finish ?? {}), scale: 2, enlarge_only: true, detail: false } } })).ok()).toBe(true)
  // Hires fix keeps the settings it was last pressed with: back to those before, for the files after this one.
  await request.post('/nyxdiffusion/finish/settings', { data: { how: before } })
  await settled(request)
  expect((await request.post('/nyxdiffusion/mark', { data: { id, picked: true } })).ok()).toBe(true)
  const { tray } = await (await request.get('/nyxdiffusion/library')).json()
  const final = (tray as { id: string; final: string }[]).find((one) => one.id === id)!.final
  expect(final).not.toBe('')
  const large = await (await request.get(`/nyxdiffusion/image/${final}/full`)).body()
  const width = large.readUInt32BE(16)
  await page.addInitScript(() => localStorage.setItem('nyxdiffusion.motion', JSON.stringify({ move: 'zoom', seconds: 2, fps: 24, size: 720, strength: 0, blink: true })))
  await fix(page, id, 'Motion')
  const canvas = page.getByRole('application', { name: 'Paint where the picture moves' })
  await expect(canvas).toBeVisible()
  const box = (await canvas.boundingBox())!
  await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.35)
  await page.mouse.down()
  for (let k = 1; k <= 8; k += 1) await page.mouse.move(box.x + box.width * (0.4 + 0.025 * k), box.y + box.height * 0.35)
  await page.mouse.up()
  const repaint = page.waitForRequest((asking) => asking.url().endsWith('/nyxdiffusion/fix/repaint'))
  await page.route('**/nyxdiffusion/fix/repaint', (route) => route.fulfill({ status: 400, json: { error: 'Not in this test.' } }))
  await page.getByRole('button', { name: 'Make the closed eyes', exact: true }).click()
  const { strokes } = (await repaint).postDataJSON() as { strokes: { points: number[][] }[] }
  expect(strokes[0].points[0][0] / width).toBeGreaterThan(0.38)
  expect(strokes[0].points[0][0] / width).toBeLessThan(0.42)
})

/** The picture of the tray called by its id, in the Fix station. */
async function next(page: Page, id: string) {
  await footer(page).getByRole('button', { name: /^Seed/ }).filter({ has: page.locator(`img[src*="${id}"]`) }).hover()
  await page.locator('[data-tray-panel]').getByRole('button', { name: 'Fix', exact: true }).click()
}
/** Answers of an address wait until they are let go. */
async function held(page: Page, address: string, answer?: object) {
  let go: () => void = () => undefined
  const gone = new Promise<void>((done) => { go = done })
  await page.route(address, async (route) => {
    await gone
    await (answer ? route.fulfill({ json: answer }) : route.continue()).catch(() => undefined)
  })
  return () => go()
}

test('[ADJUST-002] a figure found late, and a grey point read late, stay off another picture', async ({ page, request }) => {
  const ids = await picked(request, 2)
  await page.route('**/nyxdiffusion/options', async (route) => {
    const answer = await route.fetch()
    const options = await answer.json()
    await route.fulfill({ json: { ...options, repaint: { ...options.repaint, mask: { ...options.repaint?.mask, cutout: 'birefnet' } } } })
  })
  await fix(page, ids[0], 'Adjust')
  const slider = page.getByRole('slider', { name: 'Temperature', exact: true })
  await expect(slider).toHaveAttribute('aria-valuenow', '0')
  const mask = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 64
    const context = canvas.getContext('2d')!
    context.fillStyle = 'white'
    context.fillRect(0, 0, 32, 64)
    return canvas.toDataURL('image/png').split(',')[1]
  })
  const letMask = await held(page, '**/nyxdiffusion/fix/mask', { mask })
  const letGrey = await held(page, '**/nyxdiffusion/adjust/neutral', { temperature: 40, tint: 10 })
  await page.getByRole('button', { name: 'Figure', exact: true }).click()
  await page.getByRole('button', { name: /grey/i }).first().click()
  const shown = (await page.locator('div.touch-none.cursor-crosshair').first().boundingBox())!
  const asked = page.waitForRequest('**/nyxdiffusion/adjust/neutral')
  await page.mouse.click(shown.x + shown.width / 2, shown.y + shown.height / 2)
  await asked
  await next(page, ids[1])
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled()
  letMask()
  letGrey()
  await page.waitForTimeout(900)
  await expect(slider).toHaveAttribute('aria-valuenow', '0')
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled()
})

test('[ADJUST-003] what is moved while Keep works stays, over what was kept', async ({ page, request }) => {
  const ids = await picked(request, 1)
  await fix(page, ids[0], 'Adjust')
  const slider = page.getByRole('slider', { name: 'Temperature', exact: true })
  const row = slider.locator('..')
  const type = async (what: string) => {
    await row.getByRole('button').last().click()
    await row.getByRole('textbox').fill(what)
    await row.getByRole('textbox').press('Enter')
  }
  await type('10')
  await expect(slider).toHaveAttribute('aria-valuenow', '10')
  const letGo = await held(page, '**/nyxdiffusion/adjust/keep')
  const asked = page.waitForRequest('**/nyxdiffusion/adjust/keep')
  await page.locator('header').getByRole('button', { name: /^Keep/ }).first().click()
  await asked
  await type('30')
  const came = page.waitForResponse('**/nyxdiffusion/adjust/keep')
  letGo()
  expect((await came).ok()).toBe(true)
  await expect(notice(page)).toContainText('Kept.')
  await expect(slider).toHaveAttribute('aria-valuenow', '30')
  // Undo goes to what was kept.
  await page.locator('header').getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(slider).toHaveAttribute('aria-valuenow', '10')
})

test('[GEN-063] Write it out adds to the prompt as it is by then, and is told the negative prompt', async ({ page }) => {
  await page.route('**/nyxdiffusion/options', async (route) => {
    const answer = await route.fetch()
    await route.fulfill({ json: { ...(await answer.json()), tipo: ['TIPO-200M'] } })
  })
  let asked: { words: string; negative: string } | null = null
  let go: () => void = () => undefined
  const gone = new Promise<void>((done) => { go = done })
  await page.route('**/nyxdiffusion/words/write-out', async (route) => {
    asked = route.request().postDataJSON()
    await gone
    await route.fulfill({ json: { text: 'a cat, whiskers', added: 'whiskers', model: 'TIPO-200M', seed: 1 } })
  })
  await open(page)
  await goTo(page, 'Generate')
  const words = page.getByLabel('Prompt', { exact: true }).first()
  await words.fill('a cat')
  await page.getByLabel('Negative prompt', { exact: true }).first().fill('rain')
  await page.getByRole('button', { name: 'Write it out' }).click()
  await expect.poll(() => asked).toMatchObject({ words: 'a cat', negative: 'rain' })
  await words.fill('a cat on a roof')
  go()
  await expect(words).toHaveValue('a cat on a roof, whiskers')
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await expect(words).toHaveValue('a cat on a roof')
})
