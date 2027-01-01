import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

import { againFrom } from '../src/lib/versions'
import { heldBack } from '../src/lib/pins'
import { partsOf } from '../src/lib/recipeParts'
import { withClips } from '../src/lib/subtitles'
import { applyTemplate, layoutRects, readingOrder, TEMPLATES } from '../src/stations/letter/pageLayout'
import type { PageDoc } from '../src/stations/letter/types'
import type { EditClip, EditTitle, FilmEdit, SheetRequest, Version } from '../src/types'
import { clearTray, current, goTo, makeSheet, notice, open, results, settled, sheets, splitFrame } from './helpers'

/* What an audit of six whole jobs found: work that was lost, left out or changed without a word. */

test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

const dialog = (page: Page) => page.getByRole('dialog')
async function picked(request: APIRequestContext, prompt: string, count = 1) {
  await clearTray(request)
  await makeSheet(request, prompt, count, { width: 512, height: 768 })
  const ids = (await sheets(request))[0].pictures.map((one) => one.id)
  for (const id of ids) expect((await request.post('/nyxdiffusion/mark', { data: { id, picked: true } })).ok()).toBe(true)
  return ids
}

test('[LIB-055] an export of all found goes in the order of Sort, whatever the groups and the part loaded', async ({ page, request }) => {
  await makeSheet(request, 'a row of lanterns', 4)
  await page.addInitScript("localStorage.removeItem('nyxdiffusion.export')")
  let order: string[] = []
  // The batches of the four alternate: in groups they stand 1 3 2 4.
  await page.route('**/nyxdiffusion/library/search', async (route) => {
    const asked = route.request().postDataJSON()
    const body = await (await route.fetch()).json()
    if (asked.ids) order = body.ids
    else body.pictures = body.pictures.map((one: { sheet: string }, at: number) => ({ ...one, sheet: at % 2 ? 'even' : 'odd' }))
    await route.fulfill({ json: body })
  })
  await open(page)
  await goTo(page, 'Library')
  await page.getByRole('search', { name: 'Search the library' }).getByRole('textbox', { name: 'Prompt' }).fill('row of lanterns')
  await expect(page.locator('[data-found]')).toHaveCount(4)
  await page.getByRole('combobox', { name: 'Groups' }).click()
  await page.getByRole('option', { name: 'By batch' }).click()
  await page.getByRole('button', { name: 'Export all found (4)' }).click()
  await dialog(page).getByRole('radio', { name: 'Remove them' }).click()
  const asked = page.waitForRequest((one) => one.method() === 'POST' && /\/export$|\/export\/(start|run)$/.test(one.url()))
  await dialog(page).getByRole('button', { name: 'Export 4' }).click()
  const { ids } = (await asked).postDataJSON()
  expect(order).toHaveLength(4)
  expect(ids).toEqual(order)
})

test('[LETTER-071] another template of a page keeps the order the pictures are read in, and a view where the panel has the same shape', () => {
  const doc = { size: [1600, 2400], margin: 60, gutter: 24 } as Pick<PageDoc, 'size' | 'margin' | 'gutter'>
  const order = (layout: PageDoc['layout']) => readingOrder(layoutRects({ ...doc, layout }).rects, doc.gutter)
  let pairs = 0
  for (const from of TEMPLATES)
    for (const to of TEMPLATES) {
      const before = order(from.layout)
      const after = order(to.layout)
      if (from === to || before.length !== after.length) continue
      pairs += 1
      const panels = Object.fromEntries(before.map((id, at) => [id, { session: `s${at}`, width: 800, height: 1200, name: `${at}`, zoom: 2, cx: 300, cy: 300 }]))
      const made = applyTemplate({ ...doc, layout: from.layout, panels } as PageDoc, to.layout)
      expect(after.map((id) => made.panels[id]?.name), `${from.id} to ${to.id}`).toEqual(before.map((_, at) => String(at)))
    }
  expect(pairs).toBeGreaterThanOrEqual(60)
  const one = TEMPLATES[0]
  const panels = Object.fromEntries(order(one.layout).map((id) => [id, { session: id, width: 800, height: 1200, name: id, zoom: 2, cx: 300, cy: 300 }]))
  expect(applyTemplate({ ...doc, layout: one.layout, panels } as PageDoc, one.layout).panels).toEqual(panels)
})

const clip = (key: string, more: Partial<EditClip> = {}): EditClip => ({ id: key, key, from: 0, to: 5, speed: 1, fade: 0, ...more })
const title = (text: string, from: number, to: number, more: Partial<EditTitle> = {}): EditTitle => ({ text, from, to, place: 'bottom', size: 'small', ...more })
const times = (titles: EditTitle[]) => titles.filter((one) => !one.out).map((one) => [one.text, one.from, one.to])

test('[VIDEO-214] titles go with their clip: trimmed, sped up, moved; what is cut off comes back with its part', () => {
  const was = { clips: [clip('a'), clip('b')], titles: [title('hello', 1, 2, { said: true }), title('there', 6, 7, { said: true }), title('By hand', 7, 9)] } as unknown as FilmEdit
  const go = (edit: FilmEdit, clips: EditClip[]) => ({ ...edit, clips, titles: withClips(edit, edit.clips, clips) })
  const short = go(was, [clip('a', { from: 2 }), clip('b')])
  expect(times(short.titles)).toEqual([['there', 4, 5], ['By hand', 5, 7]])
  // Back again: all three where they were.
  expect(times(go(short, was.clips).titles)).toEqual(times(was.titles))
  // Speech is as long as it is said, a title as long as it was given.
  expect(times(go(was, [clip('a', { speed: 2 }), clip('b', { speed: 2 })]).titles)).toEqual([['hello', 0.5, 1], ['there', 3, 3.5], ['By hand', 3.5, 5.5]])
  expect(times(go(was, [clip('b'), clip('a')]).titles)).toEqual([['hello', 6, 7], ['there', 1, 2], ['By hand', 2, 4]])
  // A clip taken out: its speech goes with it and comes back with it; a title of the user's own stays.
  const without = go(was, [clip('a')])
  expect(times(without.titles)).toEqual([['hello', 1, 2], ['By hand', 7, 9]])
  expect(times(go(without, was.clips).titles)).toEqual(times(was.titles))
})

test('[VIDEO-215] the film on the page says that the edit was changed after it was made', async ({ page, request }) => {
  const made = await request.post('/nyxdiffusion/video', { data: { prompt: 'slow water', model: 'fake-video.safetensors', count: 1, seed: 161, seconds: 1 } })
  expect(made.ok()).toBe(true)
  await settled(request)
  const { sheets: films } = await (await request.get('/nyxdiffusion/videos')).json()
  const film = films.flatMap((sheet: { pictures: { id: string; finished?: string }[] }) => sheet.pictures)[0]
  const id = film.finished || film.id
  await page.addInitScript((id) => localStorage.setItem('nyxdiffusion.video.edit', JSON.stringify({ clips: [{ id, from: 0, to: 0.2, speed: 1, fade: 0 }], music: null, sound: true, titles: [], shape: 'film', fit: 'crop' })), id)
  await page.route('**/nyxdiffusion/video/edit', (route) => route.fulfill({ json: { film } }))
  await open(page)
  await goTo(page, 'Video')
  await page.getByRole('button', { name: 'Edit video' }).click()
  const editor = page.getByRole('main', { name: 'Video editor' })
  await editor.getByRole('button', { name: 'Make video' }).click()
  const output = editor.getByRole('region', { name: 'Output video' })
  await expect(output.getByRole('link', { name: 'Save as MP4' })).toBeVisible()
  await expect(output.getByText('before the last change')).toHaveCount(0)
  await editor.getByRole('radio', { name: '1:1 square' }).click()
  await expect(output).toContainText('This video was made before the last change of the edit')
  await editor.getByRole('radio', { name: 'As the first film' }).click()
  await expect(output.getByText('before the last change')).toHaveCount(0)
})

test('[EXPORT-032] an archive that lacks pictures names them and is saved only when asked for', async ({ page, request }) => {
  await makeSheet(request, 'a shelf of four jars', 4)
  await page.addInitScript("localStorage.removeItem('nyxdiffusion.export')")
  await open(page)
  await goTo(page, 'Library')
  await page.getByRole('search', { name: 'Search the library' }).getByRole('textbox', { name: 'Prompt' }).fill('shelf of four jars')
  await expect(page.locator('[data-found]')).toHaveCount(4)
  await page.route(/export\/run\/[^/]+$/, async (route) => {
    const { run } = await (await route.fetch()).json()
    await route.fulfill({ json: { run: { ...run, unread: 2, names: run.names.slice(0, 2), missing: ['111', '222'] } } })
  })
  let downloads = 0
  page.on('download', () => (downloads += 1))
  await page.getByRole('button', { name: 'Export all found (4)' }).click()
  await dialog(page).getByRole('radio', { name: 'Remove them' }).click()
  await dialog(page).getByRole('button', { name: 'Export 4' }).click()
  await expect(dialog(page).getByRole('status').last()).toContainText('2 pictures could not be read and were left out.')
  await expect(dialog(page).locator('[data-export-missing]')).toHaveText('111, 222')
  await page.waitForTimeout(500)
  expect(downloads).toBe(0)
  const saving = page.waitForEvent('download')
  await dialog(page).getByRole('button', { name: 'Save the other 2' }).click()
  await saving
})

test('[EXPORT-034] in the smallest window the names of what an archive lacks stand under the preview, not over it', async ({ page, request }) => {
  await page.setViewportSize({ width: 960, height: 520 })
  const ids = await picked(request, 'a shelf of two jars', 2)
  await page.addInitScript("localStorage.removeItem('nyxdiffusion.export')")
  await page.route(/export\/run\/[^/]+$/, async (route) => {
    const { run } = await (await route.fetch()).json()
    await route.fulfill({ json: { run: { ...run, unread: 20, missing: ids.flatMap(() => Array.from({ length: 10 }, (_, at) => `a long name of a picture from the sea ${at}.png`)) } } })
  })
  await open(page)
  await page.locator('footer').getByRole('button', { name: /^With these/ }).click()
  await page.getByRole('menuitem', { name: /^Export/ }).first().click()
  await dialog(page).getByRole('radio', { name: 'Remove them' }).click()
  await expect(dialog(page).getByRole('img')).toBeVisible()
  await dialog(page).getByRole('button', { name: 'Export 2' }).click()
  const names = dialog(page).locator('[data-export-missing]')
  await expect(names).toBeVisible()
  const [below, size, picture] = await Promise.all([dialog(page).getByRole('status').last(), dialog(page).locator('[data-export-size]'), dialog(page).getByRole('img')].map((one) => one.boundingBox()))
  expect(size!.y + size!.height).toBeLessThanOrEqual(below!.y)
  expect(picture!.y + picture!.height).toBeLessThanOrEqual(size!.y)
  expect(picture!.height).toBeGreaterThan(100)
})

test('[EXPORT-033] Post and Preview say which watermark they put on, and that there is none', async ({ page, request }) => {
  const [id] = await picked(request, 'a quiet harbour')
  await page.addInitScript("localStorage.removeItem('nyxdiffusion.export')")
  await open(page)
  await results(page)
  await page.locator(`main img[src*="${id}"]`).first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Export…' }).click()
  const window = dialog(page)
  for (const name of ['Post', 'Preview']) {
    await window.getByRole('button', { name, exact: true }).click()
    await expect(window.getByText('You have no watermark yet: it is exported without one.')).toBeVisible()
  }
  await window.getByRole('button', { name: 'Original', exact: true }).click()
  await expect(window.getByText('You have no watermark yet')).toHaveCount(0)
  await window.getByRole('button', { name: 'Post', exact: true }).click()
  await window.getByRole('button', { name: 'Set it up' }).click()
  const text = window.getByRole('textbox', { name: 'Watermark text' })
  await expect(text).toBeFocused()
  // Chosen and still empty: nothing would be stamped.
  await window.getByRole('button', { name: 'Post', exact: true }).click()
  await expect(window.getByText('You have no watermark yet')).toBeVisible()
  await window.getByRole('button', { name: 'Set it up' }).click()
  await text.fill('Nyx')
  await expect(window.getByText('Watermark: “Nyx”')).toBeVisible()
})

test('[RECIPE-045] a part of a recipe says what else it brings; what the recipe has not is left in the form', async ({ page, request }) => {
  const { settings } = await (await request.get('/nyxdiffusion/options')).json()
  const save = async (name: string, more: object) =>
    expect((await request.post('/nyxdiffusion/recipes/save', { data: { name, note: '', request: { ...settings, seed: 5, prompt: `a ${name} mill`, cards: [], refs: [], controls: [], regions: null, ...more }, finish: null, axes: null } })).ok()).toBe(true)
  await save('plain', {})
  const { card } = await (await request.post('/nyxdiffusion/references/add?name=mill.png', { data: await (await request.get(`/nyxdiffusion/image/${(await picked(request, 'a mill'))[0]}/full`)).body() })).json()
  await save('split', { refs: [{ id: card.id, kind: 'character', weight: 1 }], regions: { across: true, ratios: [1, 1], prompts: ['a cat', 'a dog'], negatives: ['', ''], common: '', base: 0.2 } })
  await open(page)
  await goTo(page, 'Generate')
  await splitFrame(page)
  const regions = page.locator('aside').getByRole('button', { name: /^Open the regions: / })
  await expect(regions).toBeVisible()
  await goTo(page, 'Recipes')
  const parts = page.getByRole('group', { name: 'Use parts' })
  const rowOf = (name: string) => page.locator('article').filter({ has: page.locator(`input[title="${name}"]`) })
  const unfold = async (name: string) => {
    const row = rowOf(name).getByRole('button', { name: 'What it holds' })
    if ((await row.getAttribute('aria-expanded')) !== 'true') await row.click()
    await expect(parts).toHaveCount(1)
  }
  await unfold('split')
  await expect(parts).toContainText('with Reference images')
  await expect(parts).toContainText(/with Regional Prompter · in place of yours: Regional Prompter/)
  await unfold('plain')
  await expect(parts).not.toContainText('Regional Prompter')
  await parts.getByRole('checkbox', { name: /^Prompts and LoRAs/ }).check()
  await page.getByRole('button', { name: 'Use the chosen' }).click()
  await expect(current(page)).toHaveText('Generate')
  await expect(page.locator('aside').getByLabel('Prompt', { exact: true })).toHaveValue('a plain mill')
  await expect(regions).toBeVisible()
  // The whole of it takes the place of the form: what goes is named.
  await goTo(page, 'Recipes')
  await unfold('plain')
  await rowOf('plain').getByRole('button', { name: 'Use', exact: true }).click()
  await expect(notice(page)).toContainText('Not in this recipe, so taken out of the form: Regional Prompter.')
  await expect(regions).toHaveCount(0)
})

test('[RECIPE-046] both numbers of a batch come with the settings, and empty lists say nothing of the form', () => {
  const recipe = { count: 3, batch: 4, steps: 20, refs: [], controls: [] } as unknown as SheetRequest
  expect(partsOf(recipe, ['settings'])).toMatchObject({ count: 3, batch: 4 })
  expect(Object.keys(partsOf(recipe, ['prompt', 'settings'])).filter((key) => ['refs', 'controls', 'regions'].includes(key))).toEqual([])
  expect(partsOf({ ...recipe, refs: [{ id: 'a' }] } as unknown as SheetRequest, ['settings'])).toHaveProperty('refs')
})

test('[GEN-260] a pinned model holds its VAE and Clip skip against a recipe made with the same model', () => {
  const was = { model: 'a.safetensors', vae: 'mine.safetensors', clipSkip: 2, steps: 20, sampling: {} } as unknown as SheetRequest
  const made = { ...was, vae: '', clipSkip: 1, steps: 30 } as SheetRequest
  const { request, left } = heldBack(was, made, ['model'], null)
  expect([request.vae, request.clipSkip, request.steps, left]).toEqual(['mine.safetensors', 2, 30, ['model']])
  // Nothing of it differs: nothing is said.
  expect(heldBack(was, { ...was, steps: 30 } as SheetRequest, ['model'], null).left).toEqual([])
})

test('[FIX-108] Hires fix again: which version goes in, and what was made after it', () => {
  const version = (id: string, made: Version['made'], from: string, tool = '') => ({ id, made, from, tool }) as Version
  const told = (list: Version[]) => { const found = againFrom(list)!; return [found.source.id, found.later.map((one) => one.id), found.moved] }
  const draft = version('d', 'draft', '')
  expect(told([draft, version('h', 'finished', 'd')])).toEqual(['d', [], false])
  expect(told([draft, version('h', 'finished', 'd'), version('a', 'adjusted', 'h'), version('l', 'lettered', 'a')])).toEqual(['d', ['a', 'l'], false])
  expect(told([draft, version('c', 'fixed', 'd', 'frame'), version('h', 'finished', 'c'), version('h2', 'finished', 'h')])).toEqual(['c', [], true])
  expect(told([draft, version('f', 'fixed', 'd', 'repaint'), version('l', 'lettered', 'f')])).toEqual(['f', ['l'], false])
})

test('[FIX-109] Hires fix again shows the picture that goes in and names what stays out of it, before the press', async ({ page, request }) => {
  const [id] = await picked(request, 'a stone mill')
  const { finish } = await (await request.get('/nyxdiffusion/options')).json()
  expect((await request.post('/nyxdiffusion/finish', { data: { ids: [id], how: { ...finish, scale: 2, detail: false } } })).ok()).toBe(true)
  await settled(request)
  const { versions } = await (await request.get(`/nyxdiffusion/picture/versions?id=${id}`)).json()
  await page.route('**/nyxdiffusion/picture/versions**', (route) => route.fulfill({ json: { draft: id, versions: [...versions, { ...versions.at(-1), id: 'later', made: 'adjusted', tool: '', look: 'Dusk', from: versions.at(-1).id }] } }))
  await page.route('**/nyxdiffusion/library', async (route) => {
    const body = await (await route.fetch()).json()
    for (const one of [...body.tray, ...body.sheets.flatMap((sheet: { pictures: unknown[] }) => sheet.pictures)]) if (one.id === id) one.params.model = 'gone_model.safetensors'
    await route.fulfill({ json: body })
  })
  await open(page)
  await results(page)
  await page.getByRole('main').getByRole('button', { name: /^Seed / }).first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Hires fix again…', exact: true }).click()
  const panel = page.getByRole('dialog', { name: 'Hires fix' })
  await expect(panel.locator('[data-goes-in]')).toHaveAttribute('data-goes-in', id)
  await expect(panel).toContainText('Made later, so not in the result: Adjusted · Dusk.')
  await expect(panel).toContainText(/The checkpoint gone_model is not here: .+ is used\./)
  await expect(panel).toContainText('512 × 768 →')
})
