import { expect, test, type Page } from '@playwright/test'

import { systemLanguage } from '../src/lib/i18n'
import { counted, countTags, describesPerson, missingCount, peopleOf, withPeople } from '../src/lib/people'
import { restored, type Here } from '../src/lib/session'
import type { SheetRequest } from '../src/types'
import { choose, current, goTo, makeSheet, notice, open, results } from './helpers'

const panel = (page: Page) => page.locator('aside').last()
const prompt = (page: Page) => panel(page).getByLabel('Prompt', { exact: true })
const kept = (page: Page) => page.evaluate("JSON.parse(localStorage.getItem('nyxdiffusion.session') || 'null')") as Promise<Record<string, unknown> | null>

const PICTURE = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABgAAAAgCAIAAACHPC9vAAAAQUlEQVR4nGM8YaPBQA3ARBVTGEYNGpqBzYIppLHlBDE6b/hY0MRFTKMGEQSjYUQYjIbRiA4jxtEKkiAYfLFGNYMAVq8FmcVXzlIAAAAASUVORK5CYII=',
  'base64',
)

test('the prompt, styles and settings come back after a reload', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  await prompt(page).fill('an old pier')
  await page.locator('main').getByRole('button', { name: 'Griffin', exact: true }).click()
  await page.locator('aside [aria-label="Batch count"]').fill('3')
  // Written a moment after the last change, and at once as the page goes away.
  await page.reload()
  await goTo(page, 'Generate')
  await expect(prompt(page)).toHaveValue('an old pier, griffin, feathers')
  await expect(panel(page)).toContainText('Styles and LoRAs1')
  await expect(page.locator('aside [aria-label="Batch count"]')).toHaveValue('3')
  await expect(notice(page)).toHaveCount(0)
})

test('off in Settings: what was kept is deleted, and the next start is empty', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  await prompt(page).fill('a lamp')
  await expect.poll(async () => (await kept(page))?.prompt).toBe('a lamp')
  await page.getByRole('navigation', { name: 'Stations' }).getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Appearance', exact: true }).click()
  const choice = page.locator('[data-setting="session"]').getByRole('combobox', { name: 'Restore the last session' })
  await expect(choice).toHaveText('Everything')
  await choose(page, choice, 'Nothing')
  expect(await kept(page)).toBeNull()
  await goTo(page, 'Generate')
  await prompt(page).fill('a second lamp')
  await page.waitForTimeout(600)
  expect(await kept(page)).toBeNull()
  await page.reload()
  await goTo(page, 'Generate')
  await expect(prompt(page)).toHaveValue('')
})

test('[GEN-109] the checkpoint of the form is the same after a start, when another one counts as loaded', async ({ page }) => {
  let loaded = 'fake-b.safetensors'
  await page.route('**/nyxdiffusion/options', async (route) => {
    const answer = await route.fetch()
    const options = (await answer.json()) as { model: string; settings: object }
    await route.fulfill({ response: answer, json: { ...options, model: loaded, settings: { ...options.settings, model: '' } } })
  })
  await open(page)
  await goTo(page, 'Generate')
  await prompt(page).fill('a pier')
  await expect.poll(async () => (await kept(page))?.prompt).toBe('a pier')
  expect((await kept(page))?.model).toBe('')
  // As after a start: nothing is loaded, and the first by name counts as loaded.
  loaded = 'fake-a.safetensors'
  await page.reload()
  await goTo(page, 'Generate')
  await expect(prompt(page)).toHaveValue('a pier')
  await expect(page.getByRole('combobox', { name: 'Model', exact: true }).first()).toContainText('fake-b')
})

test('what is gone from the disk is named once, the rest comes back', async ({ page, request }) => {
  await request.post('/nyxdiffusion/references/add?name=session%20card.png', { data: PICTURE })
  await open(page)
  await goTo(page, 'Generate')
  await prompt(page).fill('a bridge')
  await expect.poll(async () => (await kept(page))?.prompt).toBe('a bridge')
  await page.goto('about:blank')
  await page.addInitScript(() => {
    if (sessionStorage.getItem('spoiled')) return
    const form = JSON.parse(localStorage.getItem('nyxdiffusion.session') ?? 'null')
    if (!form) return
    sessionStorage.setItem('spoiled', '1')
    form.model = 'gone-model.safetensors'
    form.cards = [{ source: 'styles_creatures.csv', name: 'CREATURE_Dragon' }, { source: 'styles_creatures.csv', name: 'CREATURE_Gone' }]
    form.loras = [{ name: 'gone_lora', weight: 1, text: '<lora:gone_lora:1>', triggers: [] }]
    form.refs = [{ id: 'no-such-picture', kind: 'style', weight: 0.5 }]
    localStorage.setItem('nyxdiffusion.session', JSON.stringify(form))
  })
  await open(page)
  await expect(notice(page)).toContainText('The last session is restored. No longer here:')
  for (const name of ['gone-model.safetensors', 'CREATURE_Gone', 'gone_lora', '1 reference image']) await expect(notice(page)).toContainText(name)
  await goTo(page, 'Generate')
  // Its words are written after one's own; the tag of a LoRA that is gone is not.
  await expect(prompt(page)).toHaveValue('a bridge, dragon, scales, wings')
  await expect(panel(page)).toContainText('Styles and LoRAs1')
})

for (const [name, text] of [
  ['not JSON', '{broken'],
  ['a list', '[1, 2]'],
  ['other types', '{"prompt": 5, "cards": "no", "refs": {}, "loras": [3], "controls": [null], "regions": {"prompts": ["one"]}, "steps": "many", "width": -4, "sampler": "nothing"}'],
])
  test(`a kept session that is broken (${name}) is an empty start`, async ({ page }) => {
    await page.addInitScript((kept) => localStorage.setItem('nyxdiffusion.session', kept), text)
    await open(page)
    await goTo(page, 'Generate')
    await expect(prompt(page)).toHaveValue('')
    await expect(panel(page)).toContainText('Styles and LoRAs0')
    await expect(panel(page)).toContainText(/Regional Prompter\s*off/)
  })

// ---- The rules themselves.

const base = { prompt: '', negative: 'usual', width: 832, height: 1216, steps: 28, cfg: 5, seed: -1, count: 1, sampler: 'euler', scheduler: 'normal', model: '', cards: [], refs: [] } as unknown as SheetRequest
const here = {
  options: {
    models: ['a.safetensors', 'b.safetensors'],
    loras: ['Detail'],
    samplers: ['euler', 'dpmpp_2m'],
    schedulers: ['normal', 'karras'],
    vaes: ['x.vae'],
    controls: { max: 2, types: { pose: { models: ['p'] } } },
    limits: { width: [256, 2048], steps: [1, 150] },
  },
  references: new Set(['r1']),
  hasCard: (card: { name: string }) => card.name !== 'GONE',
} as unknown as Here

test('[ADDON-030] restored: a sampling option of an add-on that is not here is named and left out', () => {
  const back = (kept: Record<string, unknown>, sampling?: object[]) => restored(kept, base, { ...here, options: { ...here.options, sampling } } as unknown as Here)
  const kept = { model: '', sampling: { pag: {}, 'far-kit:glow': { s: 1 }, 'far-kit:dim': {}, 'near-kit:haze': {} } }
  const made = back(kept, [{ name: 'pag' }, { name: 'near-kit:haze' }])
  expect(made.missing).toEqual(['add-on far-kit'])
  expect(made.request.sampling).toEqual({ pag: {}, 'near-kit:haze': {} })
  // Named with a model that is gone too, and not while the options are not known.
  expect(back({ ...kept, model: 'z.safetensors' }, []).missing).toEqual(['z.safetensors', 'add-on far-kit', 'add-on near-kit'])
  expect(back(kept).missing).toEqual([])
})

test('restored: each field only where it can still be used', () => {
  const back = (kept: Record<string, unknown>) => restored(kept, base, here)
  expect(back({})).toEqual({ request: { ...base, cards: [], loras: [], refs: [], controls: [] }, missing: [] })
  expect(back({ width: 4096, steps: 151, cfg: 0, count: NaN, seed: -2 }).request).toMatchObject({ width: 832, steps: 28, cfg: 5, count: 1, seed: -1 })
  expect(back({ width: 2048, steps: 1, seed: 0 }).request).toMatchObject({ width: 2048, steps: 1, seed: 0 })
  expect(back({ sampler: 'dpmpp_2m', scheduler: 'gone' }).request).toMatchObject({ sampler: 'dpmpp_2m', scheduler: 'normal' })
  // An empty negative prompt is one's own choice, not a missing one.
  expect(back({ negative: '' }).request.negative).toBe('')
  // What belongs to one model does not go to another.
  expect(back({ model: 'a.safetensors', shift: 3, sampling: { pag: {} } }).request).toMatchObject({ model: 'a.safetensors', shift: 3, sampling: { pag: {} } })
  const lost = back({ model: 'z.safetensors', shift: 3, sampling: { pag: {} } })
  expect(lost.missing).toEqual(['z.safetensors'])
  expect(lost.request.shift).toBeUndefined()
  expect(lost.request.sampling).toBeUndefined()
  expect(back({ model: '', mix: { model: 'b.safetensors', ratio: 0.5 } }).request.mix).toEqual({ model: 'b.safetensors', ratio: 0.5 })
  expect(back({ model: '', mix: { model: 'q.safetensors', ratio: 0.5 } }).missing).toEqual(['q.safetensors'])
  // [GEN-109] The checkpoint that was loaded stays, though after a start another one counts as loaded.
  const other = { ...here, options: { ...here.options, model: 'a.safetensors' } }
  const then = (kept: Record<string, unknown>) => restored(kept, base, other)
  expect(then({ model: '', loaded: 'b.safetensors', shift: 3 }).request).toMatchObject({ model: 'b.safetensors', shift: 3 })
  expect(then({ model: '', loaded: 'a.safetensors', shift: 3 }).request).toMatchObject({ model: '', shift: 3 })
  expect(then({ model: '', shift: 3 }).request).toMatchObject({ model: '', shift: 3 })
  expect(then({ model: 'a.safetensors', loaded: 'b.safetensors' }).request.model).toBe('a.safetensors')
  const away = then({ model: '', loaded: 'z.safetensors', shift: 3 })
  expect(away.missing).toEqual(['z.safetensors'])
  expect(away.request.shift).toBeUndefined()
  // LoRAs by name in any case; a style once, however often it is gone.
  expect(back({ loras: [{ name: 'DETAIL', weight: null, text: '', triggers: [] }] }).request.loras).toHaveLength(1)
  expect(back({ cards: [{ source: 's', name: 'GONE' }, { source: 't', name: 'GONE' }, { source: 's', name: 'OK' }] })).toMatchObject({ request: { cards: [{ source: 's', name: 'OK' }] }, missing: ['GONE'] })
  // ControlNet: as many as may be, a gone mask leaves the unit, a gone picture or model does not.
  const unit = { type: 'pose', model: 'p', ref: 'r1', weight: 1, start: 0, end: 1 }
  const units = back({ controls: [{ ...unit, mask: 'gone' }, unit, unit, { ...unit, ref: 'gone' }, { ...unit, model: 'q' }] })
  expect(units.request.controls).toHaveLength(2)
  expect(units.request.controls![0].mask).toBeUndefined()
  expect(units.missing).toEqual(['q', '2 reference images'])
  // Regions: two to four.
  const regions = (count: number) => ({ prompts: Array(count).fill('x'), negatives: Array(count).fill(''), ratios: Array(count).fill(1), layout: 'bands' })
  expect(back({ regions: regions(1) }).request.regions).toBeUndefined()
  expect(back({ regions: regions(5) }).request.regions).toBeUndefined()
  expect(back({ regions: regions(4) }).request.regions?.prompts).toHaveLength(4)
})

test('people: how many the regions describe, and what the main prompt lacks', () => {
  expect(counted('cafe')).toBe(0)
  expect(counted('solo, cafe')).toBe(1)
  expect(counted('1girl, 2boys')).toBe(3)
  expect(counted('6+girls')).toBe(6)
  expect(counted('multiple girls')).toBe(Infinity)
  expect(counted('x-1girl')).toBe(0)
  expect(peopleOf(['black hair, dress', 'furry female, blue eyes', 'an old castle'])).toEqual({ girls: 2, boys: 0 })
  expect(peopleOf(['1boy, black hair', 'red hair'])).toEqual({ girls: 1, boys: 1 })
  expect(countTags({ girls: 1, boys: 2 })).toBe('1girl, 2boys')
  expect(countTags({ girls: 0, boys: 0 })).toBe('')
  expect(missingCount('furry female,', ['black hair', 'red hair'])).toBe('2girls')
  expect(missingCount('2girls, cafe', ['black hair', 'red hair'])).toBe('')
  expect(missingCount('cafe', ['black hair', 'a window'])).toBe('')
  expect(missingCount('', [])).toBe('')
  expect(withPeople('1girl, cafe, solo', '2girls')).toBe('2girls, cafe')
  expect(withPeople('', '2girls')).toBe('2girls')
  expect(withPeople('1girl standing, cafe', '2girls')).toBe('2girls, 1girl standing, cafe')
  expect(describesPerson('cafe, sitting at a table')).toBe(false)
  expect(describesPerson('cafe, black hair')).toBe(true)
})

test('the first language is the system’s, where there is a translation', () => {
  expect(systemLanguage(['ru-RU', 'en-US'])).toBe('ru')
  expect(systemLanguage(['zh-TW'])).toBe('zh-CN')
  expect(systemLanguage(['de-DE', 'en-US'])).toBe('en')
  expect(systemLanguage(['fr'])).toBe('en')
  expect(systemLanguage([])).toBe('en')
})

test('[UI-024] Video, Audio and 3D open again where the page was left', async ({ page }) => {
  await open(page)
  for (const name of ['Video', 'Audio', '3D']) {
    await goTo(page, name)
    await page.reload()
    await expect(current(page)).toHaveText(name)
  }
})

test('[UI-025] a batch says its time; one of another day says the day too', async ({ page, request }) => {
  await makeSheet(request, 'a quiet pier', 2)
  let back = 0
  await page.route('**/nyxdiffusion/library', async (route) => {
    const answer = await route.fetch()
    const json = (await answer.json()) as { sheets: { created: number }[] }
    json.sheets.forEach((sheet) => (sheet.created -= back))
    await route.fulfill({ response: answer, json })
  })
  await open(page)
  await results(page)
  const when = page.locator('main [data-sheet] header span').first()
  await expect(when).toHaveText(/^\d{1,2}:\d{2}( [AP]M)?$/)
  back = 3 * 86400
  await page.reload()
  await results(page)
  await expect(when).toHaveText(/[A-Z][a-z]{2}.*\d{1,2}:\d{2}/)
})
