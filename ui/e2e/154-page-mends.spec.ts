import { expect, test, type APIRequestContext, type Browser, type Page, type Route } from '@playwright/test'

import * as kept from '../src/lib/session'
import type { SheetRequest } from '../src/types'
import { clearTray, goTo, makeSheet, notice, open, ownSettings, results, settled, sheets, station } from './helpers'

/* TensorRT for SDXL alone, the recipe of the form after a restart, an error on the page, Delete pressed
 * twice, the engine's names of jobs and what is new in the language of the page. */

test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

const panel = (page: Page) => page.locator('aside').last()
const prompt = (page: Page) => panel(page).getByLabel('Prompt', { exact: true })
const negative = (page: Page) => panel(page).getByLabel('Negative prompt', { exact: true })
const model = (page: Page) => page.getByRole('combobox', { name: 'Model', exact: true }).first()
const session = (page: Page) => page.evaluate("JSON.parse(localStorage.getItem('nyxdiffusion.session') || 'null')") as Promise<Record<string, unknown> | null>
const settingsLine = (page: Page) => page.getByRole('button', { name: /^Generation settings: / })
const form = (page: Page) => page.getByRole('region', { name: 'Generation settings' })

// ------------------------------------------------------------------ TensorRT

for (const installed of [false, true])
  test(`[GEN-242] TensorRT ${installed ? 'installed' : 'not installed'}: with a model it cannot take it is off with the reason, and holds again with one it can`, async ({ page }) => {
    await page.route('**/nyxdiffusion/turbo/for', (route) => {
      const other = JSON.stringify(route.request().postDataJSON()).includes('fake-b')
      return route.fulfill({ json: { can: true, installed, download: '1.4 GB', disk: '3 GB', engines: [], for: other ? { state: 'off', why: 'TensorRT works only with SDXL checkpoints.' } : { state: installed ? 'ready' : 'install', why: '' } } })
    })
    await open(page)
    await goTo(page, 'Generate')
    const pick = async (name: string) => {
      await model(page).click()
      await page.getByRole('option', { name: new RegExp(name) }).first().click()
    }
    await pick('fake-a')
    await settingsLine(page).click()
    const row = form(page).getByRole('switch', { name: 'TensorRT engine' })
    const install = form(page).getByText('Install TensorRT')
    const can = async () => {
      if (!installed) return expect(install).toBeVisible()
      await expect(row).toBeEnabled()
      await expect(row).toBeChecked()
      await expect(form(page)).toContainText('Built for this checkpoint')
    }
    if (installed) await row.click()
    await can()
    await pick('fake-b')
    await expect(form(page)).toContainText('TensorRT works only with SDXL checkpoints.')
    if (installed) {
      await expect(row).toBeDisabled()
      await expect(row).not.toBeChecked()
    } else {
      await expect(install).toHaveCount(0)
      await expect(form(page)).not.toContainText('1.4 GB')
    }
    await pick('fake-a')
    await can()
    await expect(form(page)).not.toContainText('works only with SDXL')
    await page.evaluate(() => localStorage.removeItem('nyxdiffusion.turbo'))
  })

// ------------------------------------------------------------------ the recipe after a restart

const recipes = async (request: APIRequestContext) => (await (await request.get('/nyxdiffusion/recipes')).json()).recipes as { id: string; name: string }[]
const noRecipes = async (request: APIRequestContext) => {
  for (const { id } of await recipes(request)) await request.post('/nyxdiffusion/recipes/delete', { data: { id } })
}
/** A recipe with words, a negative prompt, a LoRA, a model and Hires fix; used in the form. */
async function used(page: Page, request: APIRequestContext, restore: string) {
  await noRecipes(request)
  const { settings, defaults, loras, finish } = await (await request.get('/nyxdiffusion/options')).json()
  const tag = `<lora:${loras[0]}:0.8>`
  const saved = await request.post('/nyxdiffusion/recipes/save', { data: { name: 'Harbour', note: '', request: { ...settings, ...defaults, model: 'fake-b.safetensors', prompt: `a quiet harbour, ${tag}`, negative: 'grey sky', steps: 9, cfg: 2, width: 1024, height: 768, cards: [], refs: [] }, finish: { ...finish, scale: 1.75, denoise: 0.41, own: ['scale', 'denoise'] }, axes: null } })
  expect(saved.ok(), await saved.text()).toBe(true)
  await open(page)
  await page.evaluate((restore) => localStorage.setItem('nyxdiffusion.restoreSession', restore), restore)
  await goTo(page, 'Recipes')
  await page.locator('article').getByRole('button', { name: 'Use', exact: true }).click()
  await expect(prompt(page)).toHaveValue(/a quiet harbour/)
  return { tag, ordinary: finish as { scale: number } }
}
/** The next start of the program: a window of its own with what the browser kept. */
async function restarted(page: Page, browser: Browser, looks = true) {
  await page.waitForTimeout(700)
  const origin = new URL(page.url()).origin
  const kept = await page.evaluate(() => Object.entries(localStorage).map(([name, value]) => ({ name, value: String(value) })))
  const context = await browser.newContext({ storageState: { cookies: [], origins: [{ origin, localStorage: kept }] } })
  const next = await context.newPage()
  await open(next)
  // Going to a station takes the message away: who is to read it stays where the page opened.
  if (looks) await goTo(next, 'Generate')
  return next
}
const scale = async (page: Page) => (await session(page))?.finish as { scale: number; denoise: number } | undefined

for (const way of ['a restart', 'F5'])
  test(`[RECIPE-040] with the settings alone kept, ${way} brings back what the recipe set and not what was typed after it`, async ({ page, request, browser }) => {
    const { tag } = await used(page, request, 'model')
    await prompt(page).fill(`a quiet harbour, ${tag}, my own secret`)
    await negative(page).fill('grey sky, another secret')
    await settingsLine(page).click()
    await form(page).getByLabel('Steps', { exact: true }).fill('12')
    await form(page).getByLabel('Steps', { exact: true }).press('Enter')
    await page.keyboard.press('Escape')
    await page.waitForTimeout(700)
    expect(JSON.stringify(await session(page))).not.toContain('secret')
    const next = way === 'F5' ? page : await restarted(page, browser)
    if (way === 'F5') {
      await page.reload()
      await goTo(page, 'Generate')
    }
    for (let time = 0; time < 2; time++) {
      await expect(prompt(next)).toHaveValue(`a quiet harbour, ${tag}`)
      await expect(negative(next)).toHaveValue('grey sky')
      await expect(model(next)).toContainText('fake-b')
      await expect(settingsLine(next)).toHaveAccessibleName(/1024 × 768.*12 steps/)
      await expect(next.getByRole('alert')).toHaveCount(0)
      const kept = await session(next)
      expect(kept).toMatchObject({ steps: 12, cfg: 2, finish: { scale: 1.75, denoise: 0.41 }, applied: { name: 'Harbour' } })
      // And what the next generation would take of it.
      const asked = next.waitForRequest((one) => one.url().endsWith('/sheet') && one.method() === 'POST')
      if (time) {
        await prompt(next).press('Control+Enter')
        expect((await asked).postDataJSON()).toMatchObject({ request: { prompt: `a quiet harbour, ${tag}`, steps: 12 } })
      } else {
        asked.catch(() => undefined)
        await next.reload()
        await goTo(next, 'Generate')
      }
    }
    await settled(request)
    if (next !== page) await next.context().close()
  })

test('[RECIPE-041] with everything kept the form is as it was left, and Hires fix of the recipe comes back with it', async ({ page, request, browser }) => {
  const { tag, ordinary } = await used(page, request, '1')
  await prompt(page).fill(`a quiet harbour, ${tag}, my own words`)
  const next = await restarted(page, browser)
  await expect(prompt(next)).toHaveValue(`a quiet harbour, ${tag}, my own words`)
  expect(await scale(next)).toMatchObject({ scale: 1.75, denoise: 0.41 })
  // The person's own Hires fix is not written over by a recipe.
  expect((await (await request.get('/nyxdiffusion/options')).json()).finish.scale).toBe(ordinary.scale)
  await next.context().close()
})

test('[RECIPE-042] a recipe deleted meanwhile is said once and what it set stays; a model gone is said once too', async ({ page, request, browser }) => {
  const { tag } = await used(page, request, 'model')
  await page.waitForTimeout(700)
  await noRecipes(request)
  const next = await restarted(page, browser, false)
  await expect(notice(next)).toContainText('The recipe “Harbour” was deleted. What it set stays in the form.')
  await expect(prompt(next)).toHaveValue(`a quiet harbour, ${tag}`)
  await expect(next.getByRole('alert')).toHaveCount(0)
  await next.reload()
  await expect(prompt(next)).toHaveValue(`a quiet harbour, ${tag}`)
  await expect(next.getByText('was deleted')).toHaveCount(0)
  await next.route('**/nyxdiffusion/options', async (route) => {
    const answer = await route.fetch()
    const options = (await answer.json()) as { models: string[] }
    await route.fulfill({ response: answer, json: { ...options, models: options.models.filter((one) => one !== 'fake-b.safetensors') } })
  })
  await next.reload()
  await expect(notice(next)).toContainText('No longer here: fake-b.safetensors')
  await expect(next.getByRole('alert')).toHaveCount(0)
  await next.reload()
  await expect(prompt(next)).toHaveValue(/a quiet harbour/)
  await expect(next.getByText('No longer here')).toHaveCount(0)
  await next.context().close()
})

test('[RECIPE-043] Undo and Clear take the recipe off the form: its words do not come back after them', async ({ page, request }) => {
  await used(page, request, 'model')
  await page.getByRole('status').getByRole('button', { name: 'Undo', exact: true }).last().click()
  await expect(prompt(page)).not.toHaveValue(/harbour/)
  await page.waitForTimeout(700)
  expect(JSON.stringify(await session(page))).not.toContain('harbour')
  await used(page, request, 'model')
  await page.waitForTimeout(700)
  expect(JSON.stringify(await session(page))).toContain('harbour')
  await page.getByRole('button', { name: 'Clear the prompt' }).click()
  await expect(prompt(page)).toHaveValue('')
  await page.waitForTimeout(700)
  expect(JSON.stringify(await session(page))).not.toContain('harbour')
  await noRecipes(request)
})

test('[RECIPE-044] what was changed by hand after a recipe stays changed: a LoRA taken off, one put in, another weight', () => {
  const chip = (name: string, weight: number, triggers: string[] = []) => ({ name, weight, text: '', triggers })
  const words = 'harbour, <lora:one:0.80>, sails, <lora:two:0.50>'
  const at = (text: string) => ({ from: words.indexOf(text), to: words.indexOf(text) + text.length })
  const pieces = { prompt: [{ ...at('<lora:one:0.80>'), by: ['lora:one'], tags: ['<lora:one:0.80>'], raw: true as const }, { ...at('sails'), by: ['lora:one'], tags: ['sails'] }, { ...at('<lora:two:0.50>'), by: ['lora:two'], tags: ['<lora:two:0.50>'], raw: true as const }], negative: [], order: ['lora:one', 'lora:two'] }
  const made = { prompt: words, negative: 'grey', cards: [], refs: [{ id: 'r1' }], controls: [], loras: [chip('one', 0.8, ['sails']), chip('two', 0.5)], pieces, steps: 8, recipe: 'id' } as unknown as SheetRequest
  const applied = kept.appliedOf({ id: 'id', name: 'Harbour' }, made, ['prompt', 'styles', 'settings'], false)
  const now = (loras: unknown[], more = {}) => kept.settingsOnly({ ...made, prompt: 'a secret', negative: 'n', loras, ...more } as SheetRequest, applied)
  expect(now(made.loras!)).toMatchObject({ prompt: words, negative: 'grey', steps: 8, refs: [{ id: 'r1' }] })
  expect(now([chip('two', 0.5)]).prompt).toBe('harbour, <lora:two:0.50>')
  expect(now([...made.loras!, chip('three', 1, ['secret word'])]).prompt).toMatch(/^harbour, .*<lora:three:1(\.\d+)?>$/)
  expect(now([chip('one', 0.3, ['sails']), chip('two', 0.5)]).prompt).toMatch(/<lora:one:0\.30?>/)
  // A reference picture put in by hand is no part of the recipe, one of its own taken off stays off.
  expect(now(made.loras!, { refs: [{ id: 'mine' }] }).refs).toEqual([])
  // Only its settings were taken: no word of the form.
  const alone = kept.appliedOf({ id: 'id', name: 'Harbour' }, { ...made, prompt: 'a secret' }, ['settings'], false)
  expect(JSON.stringify(alone)).not.toContain('secret')
})

// ------------------------------------------------------------------ an error on the page

test('[UI-137] an error in one station leaves the rest of the page working, and there are ways on', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  await prompt(page).fill('a lighthouse in fog')
  let broken = true
  await page.route('**/nyxdiffusion/recipes', (route) => (broken ? route.fulfill({ json: { recipes: [{ id: 'x', name: 'Torn', created: 1 }] } }) : route.continue()))
  await station(page, 'Recipes').click()
  const said = page.getByRole('alert').filter({ hasText: 'This station stopped because of an error in the program' })
  await expect(said).toBeVisible()
  await expect(said).toContainText('the prompt and the settings are kept')
  await said.getByText('Details', { exact: true }).click()
  await expect(said.locator('pre')).toContainText(/TypeError/)
  await expect(page.locator('footer')).toBeVisible()
  // Another station opens, with the words as they were.
  await station(page, 'Generate').click()
  await expect(said).toHaveCount(0)
  await expect(prompt(page)).toHaveValue('a lighthouse in fog')
  await station(page, 'Recipes').click()
  await expect(said).toBeVisible()
  broken = false
  await said.getByRole('button', { name: 'Load the page again' }).click()
  await expect(page.getByRole('navigation', { name: 'Stations' })).toBeVisible()
  await expect(said).toHaveCount(0)
  await goTo(page, 'Generate')
  await expect(prompt(page)).toHaveValue('a lighthouse in fog')
})

test('[UI-138] an error in a window over the page closes that window alone and is said', async ({ page, request }) => {
  await makeSheet(request, 'a lamp at a crossing', 1)
  await settled(request)
  const { id } = (await sheets(request))[0].pictures[0]
  expect((await request.post('/nyxdiffusion/mark', { data: { id, picked: true } })).ok()).toBe(true)
  await page.route('**/nyxdiffusion/picture/versions?*', (route) => route.fulfill({ json: { draft: id, versions: 'torn' } }))
  await open(page)
  await goTo(page, 'Generate')
  const tile = page.locator('footer button, [data-tray] button').filter({ has: page.locator(`img[src*="${id}"]`) }).first()
  await tile.dblclick()
  const alert = page.getByRole('alert').filter({ hasText: 'A window was closed by an error in the program' })
  await expect(alert).toBeVisible()
  await expect(page.getByRole('dialog', { name: 'Picture, large' })).toHaveCount(0)
  await expect(tile).toBeVisible()
  await expect(station(page, 'Library')).toBeVisible()
  // Well again, it opens.
  await page.unrouteAll({ behavior: 'ignoreErrors' })
  await page.reload()
  await tile.dblclick()
  await expect(page.getByRole('dialog', { name: 'Picture, large' })).toBeVisible()
})

// ------------------------------------------------------------------ Delete pressed twice

/** Holds back the first answer to a deletion. */
async function slowly(page: Page, url: string) {
  let go: () => void = () => undefined
  const wait = new Promise<void>((done) => (go = done))
  const sent: string[] = []
  await page.route(url, async (route: Route) => {
    sent.push(route.request().postData() ?? '')
    if (sent.length === 1) await wait
    await route.continue()
  })
  return { go, sent }
}

test('[LIB-051] Delete pressed on a second picture while the first is being deleted is not lost, and one picture goes once', async ({ page, request }) => {
  await makeSheet(request, 'three boats', 3)
  await settled(request)
  const [first, second, third] = (await sheets(request))[0].pictures.map((one: { id: string }) => one.id)
  await open(page)
  await goTo(page, 'Library')
  const tile = (id: string) => page.locator(`[data-found="${id}"]`)
  const { go, sent } = await slowly(page, '**/nyxdiffusion/library/delete')
  await tile(first).getByRole('button', { name: /press to open/ }).focus()
  await page.keyboard.press('Delete')
  await expect.poll(() => sent.length).toBe(1)
  await page.keyboard.press('Delete')
  await tile(second).getByRole('button', { name: /press to open/ }).focus()
  await page.keyboard.press('Delete')
  await page.keyboard.press('Delete')
  go()
  await expect(tile(first)).toHaveCount(0)
  await expect(tile(second)).toHaveCount(0)
  await expect(tile(third)).toHaveCount(1)
  await page.waitForTimeout(400)
  expect(sent.length).toBe(2)
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('[LIB-052] Delete pressed on a second video while the first is being deleted is not lost, and one video goes once', async ({ page, request }) => {
  expect((await request.post('/nyxdiffusion/video', { data: { prompt: 'a slow river', model: 'fake-video.safetensors', count: 3, seed: 4100, seconds: 1, fast: true } })).ok()).toBe(true)
  await settled(request)
  const all = (await (await request.get('/nyxdiffusion/videos')).json()).sheets as { pictures: { id: string }[] }[]
  const [first, second, third] = all[0].pictures.map((one) => one.id)
  await open(page)
  await goTo(page, 'Video')
  const tile = (id: string) => page.locator(`[data-film="${id}"]`)
  const press = async (id: string) => {
    await tile(id).evaluate((element) => ((element.matches('button') ? element : element.querySelector('button')) as HTMLElement).focus())
    await page.keyboard.press('Delete')
  }
  const { go, sent } = await slowly(page, '**/nyxdiffusion/library/delete')
  await press(first)
  await expect.poll(() => sent.length).toBe(1)
  await press(first)
  await press(second)
  await press(second)
  go()
  await expect(tile(first)).toHaveCount(0)
  await expect(tile(second)).toHaveCount(0)
  await expect(tile(third)).toHaveCount(1)
  await page.waitForTimeout(400)
  expect(sent.length).toBe(2)
  await expect(page.getByRole('alert')).toHaveCount(0)
})

// ------------------------------------------------------------------ words

test('[I18N-009] what the engine calls its jobs is said in the language of the page', async ({ page }) => {
  let now = { kind: 'video', label: 'Finishing a film' }
  await page.route('**/nyxdiffusion/jobs', (route) => route.fulfill({ json: { jobs: [{ id: 'one', state: 'running', total: 3, done: 0, progress: 0.3, error: '', pictures: [], sheet: '', notes: {}, ...now }] } }))
  await page.addInitScript(() => localStorage.setItem('nyxdiffusion.language', 'ru'))
  for (const [kind, label, said] of [
    ['video', 'Finishing a film', 'Видео на полных шагах'],
    ['video_upscale', 'Enlarging a film', 'Увеличение видео'],
    ['video_smooth', 'Putting frames between frames', 'Видео делается плавнее'],
    ['audio', 'Sound', 'Звук'],
    ['merge_save', 'Saving my merge', 'Сохраняется my merge'],
    ['lora_extract', 'Extracting my style', 'Извлекается my style'],
    ['adjust', 'Putting the preset Warm on 3 pictures', 'Пресет Warm накладывается на 3 картинки'],
    ['adjust', 'Putting the preset Warm on 1 picture of a folder', 'Пресет Warm накладывается на 1 картинку из папки'],
    // A name somebody gave stays as it is.
    ['addon_tool', 'Saving face', 'Saving face'],
  ] as const) {
    now = { kind, label }
    await page.goto('/nyxdiffusion/ui')
    const line = page.locator('header').getByRole('button', { name: /^Очередь: / })
    await expect(line, label).toHaveAccessibleName(new RegExp(said))
    if (kind !== 'addon_tool') await expect(line, label).not.toHaveAccessibleName(new RegExp(label))
  }
})

const NEWS = { notes: '# What is new in 0.3.0\n\n- Faster sheets', notesIn: { ru: '# Что нового в 0.3.0\n\n- Быстрее батчи', 'zh-CN': '# 0.3.0 更新内容\n\n- 批次更快' } }
test('[SHELL-042] what is new is shown in the language of the page, in English where the release has no other', async ({ page }) => {
  await ownSettings(page)
  await page.addInitScript((view) => {
    const now = () => JSON.parse(sessionStorage.getItem('view') ?? JSON.stringify(view))
    ;(globalThis as unknown as Record<string, unknown>).__TAURI__ = { core: { invoke: async (command: string) => (command === 'update_state' ? now() : undefined) } }
  }, { current: '0.2.1', ...NEWS, can: true, auto: true, checking: false, checked: true, found: { version: '0.3.0', date: '2027-02-01', ...NEWS }, error: '', trouble: '', installing: false, done: 0, total: null })
  await open(page)
  const look = async (code: string, said: string, lang: string) => {
    await page.evaluate((code) => localStorage.setItem('nyxdiffusion.language', code), code)
    await page.reload()
    await expect(page.locator('nav').first()).toBeVisible()
    const inside = page.locator('nav[aria-label="Settings"], nav[aria-label="Настройки"], nav[aria-label="设置"]')
    if (!(await inside.count())) await page.locator('nav button').filter({ hasText: /^(Settings|Настройки|设置)/ }).first().click()
    await inside.getByRole('button').filter({ hasText: /^(Updates|Обновления|更新)$/ }).click()
    for (const part of [page.locator('[data-setting="news"]'), page.locator('[data-setting="version"]').locator('..').locator(`[lang="${lang}"]`).first()]) await expect(part).toContainText(said)
    await expect(page.locator('[data-setting="news"]').getByRole('listitem')).toHaveCount(1)
    await expect(page.locator(`[data-setting="news"] [lang="${lang}"]`)).toHaveCount(1)
    await expect(page.getByRole('alert')).toHaveCount(0)
  }
  await look('ru', 'Быстрее батчи', 'ru')
  await look('zh-CN', '批次更快', 'zh-CN')
  await look('en', 'Faster sheets', 'en')
  // One language missing, and a release from before there were any.
  const without = (notesIn: object | undefined) => page.evaluate((view) => sessionStorage.setItem('view', view), JSON.stringify({ current: '0.2.1', notes: NEWS.notes, notesIn, can: true, auto: true, checked: true, found: { version: '0.3.0', date: '', notes: NEWS.notes, notesIn }, error: '', trouble: '' }))
  await without({ 'zh-CN': '- 批次更快' })
  await look('ru', 'Faster sheets', 'en')
  await without(undefined)
  await look('zh-CN', 'Faster sheets', 'en')
})

test.afterAll(async ({ request }) => {
  await noRecipes(request)
  // The model last generated with is the one of the next start: the one that stood there before.
  const { settings, defaults } = await (await request.get('/nyxdiffusion/options')).json()
  expect((await request.post('/nyxdiffusion/sheet', { data: { request: { ...settings, ...defaults, model: 'fake-a.safetensors', prompt: 'a lamp', cards: [], refs: [], count: 1 } } })).ok()).toBe(true)
  await settled(request)
  expect((await (await request.get('/nyxdiffusion/options')).json()).model).toBe('fake-a.safetensors')
  await clearTray(request)
})

test('[PICK-030] the line between before and after is moved by the main button alone', async ({ page, request }) => {
  await makeSheet(request, 'a harbour at dawn', 1)
  const id = (await sheets(request))[0].pictures[0].id
  const { settings, finish: before } = await (await request.get('/nyxdiffusion/options')).json()
  expect((await request.post('/nyxdiffusion/finish', { data: { ids: [id], how: { ...(settings.finish ?? {}), scale: 2, enlarge_only: true, detail: false } } })).ok()).toBe(true)
  await request.post('/nyxdiffusion/finish/settings', { data: { how: before } })
  await settled(request)
  await open(page)
  await results(page)
  await page.locator('[data-tile]').first().dblclick()
  const viewer = page.getByRole('dialog')
  await expect(viewer.getByTitle('Put the version before beside it')).toBeVisible()
  await page.keyboard.press('b')
  await viewer.getByRole('button', { name: 'Split', exact: true }).click()
  const line = viewer.getByRole('slider', { name: 'Where Before ends' })
  const [box, at] = [(await line.boundingBox())!, await line.getAttribute('aria-valuenow')]
  const drag = async (button: 'left' | 'right') => {
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down({ button })
    await page.mouse.move(box.x + 90, box.y + box.height / 2, { steps: 4 })
    await page.mouse.up({ button })
  }
  await drag('right')
  expect(await line.getAttribute('aria-valuenow')).toBe(at)
  await drag('left')
  await expect(line).not.toHaveAttribute('aria-valuenow', at!)
})
