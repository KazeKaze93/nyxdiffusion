import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

import { settingsOnly } from '../src/lib/session'
import type { SheetRequest } from '../src/types'
import { choose, goTo, makeSheet, notice, open } from './helpers'
import { outOfReach } from './look'

/* Several recipe files at once, each model once in its list, TensorRT told apart from a Turbo LoRA,
 * and what a start brings back. */

type Given = { name: string; text: string }
const recipe = (name: string, more: object = {}): Given => ({
  name: `${name.toLowerCase().replaceAll(' ', '-')}.nyxd.json`,
  text: JSON.stringify({ kind: 'nyxdiffusion-recipe', version: 2, name, note: '', created: 1_790_000_000, request: { prompt: `${name}, a quiet harbour`, model: 'fake-a.safetensors', steps: 20, cards: [] }, ...more }),
})
const LACKING = recipe('River at dusk', { request: { prompt: 'a river <lora:not_here_at_all:0.7>', model: 'riverXL', steps: 24, cards: [] } })
const BAD: Given = { name: 'torn.nyxd.json', text: '{"kind":"nyxdiffusion-rec' }
const LAYOUT: Given = { name: 'mine.nyxs.json', text: JSON.stringify({ kind: 'nyxdiffusion-setup', version: 1, name: 'My layout', note: '', known: [], places: {} }) }

const drop = async (page: Page, files: Given[]) => {
  const dataTransfer = await page.evaluateHandle((files) => {
    const data = new DataTransfer()
    for (const { name, text } of files) data.items.add(new File([text], name, { type: name.endsWith('.json') ? 'application/json' : 'text/plain' }))
    return data
  }, files)
  await page.locator('main').dispatchEvent('drop', { dataTransfer })
}
const choosing = (page: Page, files: Given[]) => page.locator('aside input[type="file"]').setInputFiles(files.map(({ name, text }) => ({ name, mimeType: 'application/json', buffer: Buffer.from(text) })))
const several = (page: Page) => page.getByRole('dialog', { name: 'Recipes from files' })
const kept = async (request: APIRequestContext) => ((await (await request.get('/nyxdiffusion/recipes')).json()).recipes as { id: string; name: string }[])
const names = async (request: APIRequestContext) => (await kept(request)).map((one) => one.name).sort()
const clear = async (request: APIRequestContext) => {
  for (const { id } of await kept(request)) await request.post('/nyxdiffusion/recipes/delete', { data: { id } })
}
const session = (page: Page) => page.evaluate("JSON.parse(localStorage.getItem('nyxdiffusion.session') || 'null')") as Promise<Record<string, unknown> | null>
const panel = (page: Page) => page.locator('aside').last()
const prompt = (page: Page) => panel(page).getByLabel('Prompt', { exact: true })
const appearance = async (page: Page) => {
  // Loaded anew, the page is where it was; pressed there, Settings would close.
  await expect(page.getByRole('navigation', { name: 'Stations' })).toBeVisible()
  const inside = page.getByRole('navigation', { name: 'Settings' })
  if (!(await inside.count())) await page.getByRole('navigation', { name: 'Stations' }).getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Appearance', exact: true }).click()
}
const back = (page: Page) => page.locator('[data-setting="session"]').getByRole('combobox', { name: 'Restore the last session' })

test.beforeEach(async ({ request }) => clear(request))
test.afterEach(async ({ request }) => clear(request))

test('[RECIPE-036] several recipe files dropped stand in one window with what each lacks, and one button imports them', async ({ page, request }) => {
  await open(page)
  await drop(page, [recipe('Harbour'), LACKING, recipe('Old pier')])
  const window = several(page)
  const row = (name: string) => window.locator('li').filter({ hasText: name }).first()
  await expect(row('Harbour')).toContainText('Everything it needs is here')
  await expect(row('River at dusk')).toContainText('2 of 2 files are missing here')
  await expect(row('River at dusk')).toContainText('Checkpoint: riverXL')
  await expect(row('River at dusk')).toContainText('LoRA: not_here_at_all')
  await expect(row('Old pier')).toContainText('old-pier.nyxd.json')
  // Nothing is kept until the button is pressed.
  expect(await names(request)).toEqual([])
  await page.keyboard.press('Escape')
  await expect(window).toHaveCount(0)
  expect(await names(request)).toEqual([])
  await drop(page, [recipe('Harbour'), LACKING, recipe('Old pier')])
  await window.getByRole('button', { name: 'Import 3 recipes' }).click()
  await expect(window).toHaveCount(0)
  await expect(notice(page)).toContainText('Imported 3 recipes.')
  expect(await names(request)).toEqual(['Harbour', 'Old pier', 'River at dusk'])
  await expect(page.locator('article')).toHaveCount(3)
})

test('[RECIPE-037] a bad file among good ones is named and the good ones come in; only bad ones import nothing', async ({ page, request }) => {
  await open(page)
  await goTo(page, 'Recipes')
  await choosing(page, [recipe('Harbour'), BAD, recipe('Old pier')])
  const window = several(page)
  await expect(window.locator('li').filter({ hasText: 'torn.nyxd.json' }).getByRole('alert')).toHaveText(/\S/)
  await expect(window).toContainText('Left out: 1')
  await window.getByRole('button', { name: 'Import 2 recipes' }).click()
  await expect(window).toHaveCount(0)
  expect(await names(request)).toEqual(['Harbour', 'Old pier'])

  await choosing(page, [BAD, { ...BAD, name: 'torn-too.nyxd.json' }])
  await expect(window).toContainText('torn-too.nyxd.json')
  await expect(window.getByRole('button', { name: /^Import 0/ })).toBeDisabled()
  await page.keyboard.press('Escape')

  // The same file twice is one recipe.
  await clear(request)
  await choosing(page, [recipe('Harbour'), recipe('Harbour')])
  await window.getByRole('button', { name: 'Import 2 recipes' }).click()
  await expect(notice(page)).toContainText('Imported the recipe “Harbour”.')
  expect(await names(request)).toEqual(['Harbour'])
})

test('[RECIPE-038] a layout among the files is taken in, one recipe beside it opens as alone, and a file of another kind is still named', async ({ page, request }) => {
  const before = ((await (await request.get('/nyxdiffusion/setups')).json()).setups as { id: string }[]).map((one) => one.id)
  await open(page)
  await drop(page, [LAYOUT, recipe('Harbour'), { name: 'notes.txt', text: 'x' }])
  await expect(page.getByRole('dialog', { name: 'Recipe from a file' })).toContainText('Harbour')
  await expect(page.getByText('Not opened: notes.txt.').first()).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('navigation', { name: 'Settings' })).toBeVisible()
  await expect.poll(async () => JSON.stringify(await (await request.get('/nyxdiffusion/setups')).json())).toContain('My layout')
  // Chosen with the button of Recipes it is the same.
  await goTo(page, 'Recipes')
  await choosing(page, [recipe('Harbour'), LAYOUT, recipe('Old pier')])
  await expect(several(page).getByRole('button', { name: 'Import 2 recipes' })).toBeVisible()
  for (const { id } of (await (await request.get('/nyxdiffusion/setups')).json()).setups as { id: string }[]) if (!before.includes(id)) await request.post('/nyxdiffusion/setups/delete', { data: { id } })
})

for (const theme of ['dark', 'light'] as const)
  test(`[RECIPE-039] the window of several recipes fits the smallest window, ${theme}`, async ({ page }) => {
    await page.addInitScript((theme) => localStorage.setItem('nyxdiffusion.theme', theme), theme)
    await page.setViewportSize({ width: 960, height: 520 })
    await open(page)
    const long = 'averylongnameofacheckpointthatsomebodygaveitwithoutasinglespace_v12_pruned_fp16_and_then_some_more_of_it_still'
    await drop(page, [recipe(long, { request: { prompt: 'x', model: long, steps: 9, cards: [] } }), BAD, LACKING, ...Array.from({ length: 12 }, (_, at) => recipe(`Harbour ${at}`))])
    const window = several(page)
    await expect(window.getByRole('button', { name: 'Import 14 recipes' })).toBeInViewport({ ratio: 1 })
    await expect(window.getByText('Looking for its files…')).toHaveCount(0)
    expect(await window.evaluate((node) => [...node.querySelectorAll('*')].filter((one) => one.scrollWidth > one.clientWidth + 1 && getComputedStyle(one).overflowX === 'auto').length)).toBe(0)
    expect(await outOfReach(page)).toEqual([])
    await page.screenshot({ path: `test-results/four-mends/recipes-${theme}.png` })
  })

test('[GEN-236] each checkpoint stands once in the list of models, the loaded one marked; a request that names none stays so', async ({ page }) => {
  await page.route('**/nyxdiffusion/options', async (route) => {
    const answer = await route.fetch()
    const options = (await answer.json()) as { settings: object }
    await route.fulfill({ response: answer, json: { ...options, model: 'fake-a.safetensors', settings: { ...options.settings, model: '' } } })
  })
  await open(page)
  await goTo(page, 'Generate')
  await page.locator('aside button').filter({ hasText: /steps/ }).first().click()
  const form = page.getByRole('region', { name: 'Generation settings' })
  for (const field of [form.getByRole('combobox', { name: 'Model', exact: true }), page.getByRole('combobox', { name: 'Model', exact: true }).first()]) {
    await expect(field).toContainText('fake-a.safetensors')
    await field.click()
    const options = page.getByRole('option')
    const said = await options.allInnerTexts()
    expect(said.filter((text) => text.includes('fake-a.safetensors'))).toHaveLength(1)
    await expect(options.filter({ hasText: 'fake-a.safetensors' })).toContainText('loaded')
    await expect(options.filter({ hasText: 'fake-b.safetensors' })).not.toContainText('loaded')
    await expect(page.getByRole('option', { selected: true })).toContainText('fake-a.safetensors')
    await page.keyboard.press('Escape')
    await expect(page.getByRole('listbox')).toHaveCount(0)
  }
  // Looked at, not changed: the form still names none.
  const settings = page.locator('aside button').filter({ hasText: /steps/ }).first()
  await settings.click()
  await prompt(page).fill('a pier')
  await expect.poll(async () => (await session(page))?.model).toBe('')
  // Another one and back: each by its name, and the field says which is loaded.
  const field = form.getByRole('combobox', { name: 'Model', exact: true })
  await settings.click()
  await choose(page, field, 'fake-b.safetensors')
  await expect(field).not.toContainText('loaded')
  await choose(page, field, 'fake-a.safetensors')
  await expect(field).toContainText('loaded')
})

test('[GEN-237] with no model there is nothing to choose, and a model deleted since is named and cannot be picked', async ({ page }) => {
  await page.route('**/nyxdiffusion/options', async (route) => {
    const answer = await route.fetch()
    await route.fulfill({ response: answer, json: { ...(await answer.json()), model: '' } })
  })
  await open(page)
  await page.evaluate(() => localStorage.setItem('nyxdiffusion.session', JSON.stringify({ prompt: 'a pier', model: '' })))
  await page.route('**/nyxdiffusion/options', async (route) => {
    const answer = await route.fetch()
    const options = (await answer.json()) as { settings: object }
    await route.fulfill({ response: answer, json: { ...options, model: '', settings: { ...options.settings, model: '' } } })
  })
  await page.reload()
  const field = page.getByRole('combobox', { name: 'Model', exact: true }).first()
  await expect(field).toContainText('no model loaded')
  await field.click()
  await expect(page.getByRole('option', { name: 'no model loaded' })).toHaveAttribute('aria-disabled', 'true')
})

/** The engine as one that could have TensorRT and has not: `state` is what it says of the request. */
const withTensorRT = (page: Page, state: string, why = '') =>
  page.route('**/nyxdiffusion/turbo/for', (route) => route.fulfill({ json: { can: true, installed: false, download: '1.4 GB', disk: '3 GB', engines: [], for: { state, why } } }))

test('[GEN-238] TensorRT says that it is for speed and no LoRA needs it; for a model it does not work with nothing is offered to download', async ({ page }) => {
  await withTensorRT(page, 'install')
  await open(page)
  await goTo(page, 'Generate')
  const settings = page.locator('aside button').filter({ hasText: /steps/ }).first()
  await settings.click()
  const form = page.getByRole('region', { name: 'Generation settings' })
  await expect(form.getByText('TensorRT engine')).toBeVisible()
  await expect(form).toContainText('For speed only: no LoRA or recipe needs it. Downloads 1.4 GB once (3 GB on disk).')
  await expect(form.getByRole('button', { name: 'TensorRT engine' }).or(form.getByRole('button', { name: 'Install TensorRT' })).first()).toBeVisible()
  await expect(form).not.toContainText(/Turbo/)
  await page.unroute('**/nyxdiffusion/turbo/for')
  await withTensorRT(page, 'off', 'TensorRT works only with SDXL checkpoints.')
  await page.reload()
  await goTo(page, 'Generate')
  await settings.click()
  await expect(form).toContainText('TensorRT works only with SDXL checkpoints.')
  await expect(form).not.toContainText('Downloads 1.4 GB')
  await expect(form.getByText('Install TensorRT')).toHaveCount(0)
})

test('[GEN-239] a start brings back the model, its LoRAs and the settings without words and results when that is chosen', async ({ page, request, browser }) => {
  await makeSheet(request, 'a kite over the sea', 1)
  await open(page)
  // What the start itself keeps is written by now: else it goes over the one put in here.
  await page.waitForTimeout(700)
  const lora = ((await (await request.get('/nyxdiffusion/options')).json()).loras as string[])[0]
  const tag = `<lora:${lora}:0.8>`
  await page.evaluate(({ lora, tag }) => localStorage.setItem('nyxdiffusion.session', JSON.stringify({ prompt: `a secret garden, ${tag}, mytrigger`, loras: [{ name: lora, weight: 0.8, text: '', triggers: ['mytrigger'] }], negative: 'blurry', model: 'fake-b.safetensors', steps: 8, cfg: 1, width: 1024, height: 768, pins: ['steps'] })), { lora, tag })
  await page.reload()
  await goTo(page, 'Generate')
  await expect(prompt(page)).toHaveValue(/a secret garden/)
  await appearance(page)
  await expect(back(page)).toHaveText('Everything')
  await choose(page, back(page), 'Model, LoRAs and settings')
  // What is not to come back is forgotten at once.
  const now = (await session(page))!
  expect(now).toMatchObject({ prompt: tag, model: 'fake-b.safetensors', steps: 8, cfg: 1, width: 1024, height: 768, pins: ['steps'] })
  expect(JSON.stringify(now)).not.toMatch(/secret|blurry|mytrigger/)

  // The next start of the program: a window of its own.
  const origin = new URL(page.url()).origin
  const storage = await page.evaluate(() => Object.entries(localStorage).map(([name, value]) => ({ name, value: String(value) })))
  const context = await browser.newContext({ storageState: { cookies: [], origins: [{ origin, localStorage: storage }] } })
  const next = await context.newPage()
  await open(next)
  await goTo(next, 'Generate')
  await expect(prompt(next)).toHaveValue(tag)
  await expect(panel(next)).toContainText('Styles and LoRAs1')
  await expect(next.getByRole('combobox', { name: 'Model', exact: true }).first()).toContainText('fake-b')
  await expect(panel(next)).toContainText('8 steps')
  await expect(next.locator('main [data-tile]')).toHaveCount(0)
  // Words written from now on are not kept either.
  await prompt(next).fill('another secret')
  await next.waitForTimeout(700)
  expect(JSON.stringify(await session(next))).not.toContain('secret')
  await appearance(next)
  await expect(back(next)).toHaveText('Model, LoRAs and settings')
  await choose(next, back(next), 'Nothing')
  expect(await session(next)).toBeNull()
  await context.close()
})

test('[GEN-240] the choices kept so far stay what they were', async ({ page }) => {
  await open(page)
  for (const [value, said] of [[null, 'Everything'], ['1', 'Everything'], ['0', 'Nothing'], ['model', 'Model, LoRAs and settings'], ['odd', 'Everything']] as const) {
    await page.evaluate((value) => (value === null ? localStorage.removeItem('nyxdiffusion.restoreSession') : localStorage.setItem('nyxdiffusion.restoreSession', value)), value)
    await page.reload()
    await appearance(page)
    await expect(back(page)).toHaveText(said)
  }
  await page.evaluate(() => localStorage.removeItem('nyxdiffusion.restoreSession'))
})

test('[GEN-241] the settings alone: LoRAs as their tags, no word of the prompt, styles, regions or pictures', () => {
  const chip = { name: 'turbo_8', weight: 0.8, text: '', triggers: ['my trigger'] }
  const whole = { prompt: 'a secret, <lora:turbo_8:0.8>, my trigger', negative: 'n', steps: 8, cfg: 1, model: '', sampler: 'lcm', cards: [{ source: 's', name: 'A' }], refs: [{ id: 'r' }], controls: [{}], regions: { prompts: ['x', 'y'] }, loras: [chip, { ...chip, name: 'over', weight: null, text: '0@0,1@0.5' }], pieces: {}, recipe: 'id' } as unknown as SheetRequest
  const made = settingsOnly(whole)
  expect(made).toEqual({ model: '', steps: 8, cfg: 1, sampler: 'lcm', loras: [{ ...chip, triggers: [] }, { ...chip, name: 'over', weight: null, text: '0@0,1@0.5', triggers: [] }], prompt: '<lora:turbo_8:0.8>, <lora:over:0@0,1@0.5>' })
  expect(settingsOnly({ ...whole, loras: undefined }).prompt).toBe('')
})
