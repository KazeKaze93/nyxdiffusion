import { expect, test, type Page } from '@playwright/test'

import { choose, goTo, makeSheet, notice, open, settled, sheets, splitFrame } from './helpers'
import { numberProblem, valuesOfAxis } from '../src/lib/axes'

// What Generate, the plot, a recipe, the export and the Library say and do with what is out of the usual.

test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

/** The options of the engine with a change of them. */
const options = (page: Page, change: (body: any) => void) =>
  page.route('**/nyxdiffusion/options', async (route) => {
    const body = await (await route.fetch()).json()
    change(body)
    await route.fulfill({ json: body })
  })

test('[GEN-152] a model that cannot be mixed says so at the button, before a batch is asked for', async ({ page, request }) => {
  await options(page, (body) => {
    body.modelDefaults = { ...body.modelDefaults, 'fake-a.safetensors': { ...body.modelDefaults?.['fake-a.safetensors'], family: 'anima' } }
  })
  const { settings } = await (await request.get('/nyxdiffusion/options')).json()
  await page.addInitScript((kept) => localStorage.setItem('nyxdiffusion.session', JSON.stringify(kept)), { ...settings, model: 'fake-a.safetensors', prompt: '', cards: [], refs: [], controls: [], mix: { model: 'fake-b.safetensors', ratio: 0.5 } })
  await open(page)
  await goTo(page, 'Generate')
  await page.locator('aside').getByLabel('Prompt', { exact: true }).fill('a mill')
  await expect(page.getByText('Mix in fake-b: Works only with SDXL-family checkpoints.').first()).toBeVisible()
  await expect(page.getByRole('button', { name: /^Generate / })).toBeDisabled()
})

test('[GEN-153] a painted region taken out comes back with its painting by Undo', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  const panel = page.locator('aside')
  if (await panel.getByRole('button', { name: 'Remove regions' }).count()) await panel.getByRole('button', { name: 'Remove regions' }).click()
  await splitFrame(page)
  await page.getByRole('button', { name: '3 regions' }).click()
  for (const part of [1, 2, 3]) await page.getByRole('textbox', { name: new RegExp(`^Prompt of region ${part},`) }).fill(`cat ${part}`)
  await page.getByRole('button', { name: 'Mask', exact: true }).click()
  const third = page.getByText('Region 3', { exact: true }).locator('xpath=..')
  await expect(third).toContainText(/3[2-4]%/)
  const share = await third.innerText()
  await page.getByRole('button', { name: '2 regions' }).click()
  await expect(notice(page)).toContainText('Region 3 taken out.')
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await expect(third).toBeVisible()
  await expect.poll(() => third.innerText()).toBe(share)
  await expect(page.getByText('Region 3 has nothing painted.')).toHaveCount(0)
  await panel.getByRole('button', { name: 'Remove regions' }).click()
})

test('[PLOT-017] steps and seeds are whole numbers, and what is not is said', async ({ page }) => {
  await open(page)
  await goTo(page, 'X/Y/Z plot')
  await page.getByLabel('Prompt', { exact: true }).fill('a lighthouse')
  await choose(page, page.getByRole('combobox', { name: 'X axis' }), 'Steps')
  await page.getByLabel('X axis: add a value').fill('20, 20.5')
  await page.getByLabel('X axis: add a value').press('Enter')
  await expect(page.getByText('“20.5” is not a whole number.').first()).toBeVisible()
  await expect(page.locator('aside').first().getByRole('button', { name: /^Generate/ })).toBeDisabled()
})

test('[PLOT-018] the emotions over a plot are in the language of the page', async ({ page, request }) => {
  const { settings } = await (await request.get('/nyxdiffusion/options')).json()
  const asked = await request.post('/nyxdiffusion/matrix', { data: { request: { ...settings, prompt: 'a keeper of a mill', cards: [], refs: [], controls: [], regions: null, count: 1 }, x: { kind: 'emotions', values: ['happy', 'sad'] }, y: null, z: null } })
  expect(asked.ok(), await asked.text()).toBe(true)
  await settled(request)
  await page.addInitScript(() => localStorage.setItem('nyxdiffusion.language', 'ru'))
  await page.goto('/nyxdiffusion/ui')
  await page.getByRole('navigation').first().getByRole('button', { name: 'X/Y/Z plot' }).click()
  await expect(page.getByRole('columnheader', { name: 'радость' }).first()).toBeVisible()
  await expect(page.getByRole('columnheader', { name: 'happy' })).toHaveCount(0)
})

test('[EXPORT-030] one picture that cannot be read does not keep the others from the export; a stopped archive says that nothing was written', async ({ page, request }) => {
  await makeSheet(request, 'an export of broken things', 3)
  await page.addInitScript("window.localStorage.removeItem('nyxdiffusion.export')")
  await page.route('**/nyxdiffusion/export/preview', (route) => route.fulfill({ status: 400, json: { error: 'A picture could not be read.' } }))
  await open(page)
  await goTo(page, 'Library')
  await page.getByRole('search', { name: 'Search the library' }).getByRole('textbox', { name: 'Prompt' }).fill('export of broken things')
  await expect(page.locator('[data-found]')).toHaveCount(3)
  await page.getByRole('button', { name: 'Export all found (3)' }).click()
  const window = page.getByRole('dialog')
  await window.getByRole('radio', { name: 'Remove them' }).click()
  await expect(window.getByRole('status')).toHaveText('A picture could not be read.')
  const go = window.getByRole('button', { name: 'Export 3' })
  await expect(go).toBeEnabled()
  await page.route(/\/nyxdiffusion\/export\/run/, async (route) => {
    const answer = await route.fetch()
    const body = await answer.json()
    await route.fulfill({ response: answer, json: { ...body, run: { ...body.run, state: 'cancelled', done: 2, folder: '', file: null } } })
  })
  await page.unroute('**/nyxdiffusion/export/preview')
  await go.click()
  await expect(window.getByRole('status')).toHaveText('Stopped: nothing was written.')
})

test('[RECIPE-034] an 18+ example is blurred in the window that hands a recipe over too', async ({ page, request }) => {
  const { settings } = await (await request.get('/nyxdiffusion/options')).json()
  const { recipe } = await (await request.post('/nyxdiffusion/recipes/save', { data: { name: 'Evening', note: '', request: { ...settings, prompt: 'a mill', cards: [], refs: [] }, finish: null, axes: null } })).json()
  await page.route('**/nyxdiffusion/recipes', async (route) => {
    const body = await (await route.fetch()).json()
    for (const one of body.recipes) if (one.id === recipe.id) one.example = { adult: true, width: 64, height: 64 }
    await route.fulfill({ json: body })
  })
  await open(page)
  await goTo(page, 'Recipes')
  await page.getByRole('button', { name: 'More for this recipe' }).first().click()
  await page.getByRole('menuitem', { name: 'Export recipe…' }).click()
  const window = page.getByRole('dialog', { name: 'Export recipe' })
  await expect(window.getByText('The author marked it as 18+')).toBeVisible()
  await window.getByRole('button', { name: 'Show the example' }).click()
  await expect(window.getByText('The author marked it as 18+')).toHaveCount(0)
  await request.post('/nyxdiffusion/recipes/delete', { data: { id: recipe.id } })
})

test('[LIB-048] pictures made while the Library is scrolled down do not stop the rest from coming', async ({ page, request }) => {
  await makeSheet(request, 'a picture of many', 1)
  const id = (await sheets(request))[0].pictures[0].id
  let all: any[] = []
  await page.route('**/nyxdiffusion/library/search', async (route) => {
    const body = await (await route.fetch()).json()
    const asked = route.request().postDataJSON() as { offset?: number; limit?: number }
    const one = body.pictures[0] ?? all[0]
    if (!all.length) all = Array.from({ length: 130 }, (_, index) => ({ ...one, id: `${String(index).padStart(4, '0')}${id.slice(4)}` }))
    const [from, many] = [asked.offset ?? 0, asked.limit ?? 40]
    await route.fulfill({ json: { ...body, pictures: all.slice(from, from + many), total: all.length, offset: from } })
  })
  await open(page)
  await goTo(page, 'Library')
  await expect(page.locator('[data-found]').first()).toBeVisible()
  // More of them than one part of the list holds.
  all = [...Array.from({ length: 90 }, (_, index) => ({ ...all[0], id: `ff${String(index).padStart(2, '0')}${id.slice(4)}` })), ...all]
  await expect
    .poll(async () => {
      await page.locator('[data-pictures]').evaluate((box) => (box.scrollTop = box.scrollHeight))
      return Number(await page.locator('[data-pictures]').getAttribute('data-pictures'))
    }, { timeout: 30_000 })
    .toBe(220)
  await expect(page.getByRole('button', { name: /^Show more/ })).toHaveCount(0)
})

test('[VIDEO-196] every video can be followed, those after the first two dozen too', async ({ page, request }) => {
  const made = await request.post('/nyxdiffusion/video', { data: { prompt: 'a man walks', model: 'fake-video.safetensors', width: 1344, height: 768, seconds: 1, seed: 5, count: 1 } })
  expect(made.ok(), await made.text()).toBe(true)
  await settled(request)
  await page.route('**/nyxdiffusion/videos', async (route) => {
    const body = await (await route.fetch()).json()
    const one = body.sheets[0].pictures[0]
    await route.fulfill({ json: { ...body, sheets: [{ ...body.sheets[0], pictures: Array.from({ length: 30 }, (_, index) => ({ ...one, id: `${String(index).padStart(4, '0')}${one.id.slice(4)}` })) }] } })
  })
  await page.addInitScript(() => localStorage.removeItem('nyxdiffusion.video.form'))
  await open(page)
  await goTo(page, 'Video')
  const form = page.getByRole('complementary', { name: 'Video to make' })
  await form.getByRole('combobox', { name: 'Model' }).click()
  await page.getByRole('option', { name: 'fake-wan-animate.safetensors', exact: true }).click()
  const films = form.getByRole('group', { name: 'Motion from' }).locator('button[aria-pressed]')
  await expect(films).toHaveCount(24)
  await form.getByRole('button', { name: 'Show all (30)' }).click()
  await expect(films).toHaveCount(30)
  await films.last().click()
  await expect(films.last()).toHaveAttribute('aria-pressed', 'true')
})

test('[PLOT-019] the plot counts the values it makes: 5, 5.0 and 5.001 of CFG are one, and 0x10 is no seed', async ({ page, request }) => {
  // By the way the engine counts them (nyxdiffusion/axes.py): halves go to the even one.
  const values = (kind: string, text: string) => valuesOfAxis({ kind: kind as 'cfg', values: text })
  expect(values('cfg', '5\n5.0\n5.001\n6\n+7\n1e1\n.5')).toEqual(['5', '6', '7', '10', '0.5'])
  expect(values('guidance', '0.125\n0.375\n2.675\n1.005')).toEqual(['0.12', '0.38', '2.67', '1'])
  expect(values('steps', '20\n20.0\n020\n20.5')).toEqual(['20', '20.5'])
  expect(values('seed', '007\n7\n18446744073709551615\n0x10\n-1')).toEqual(['7', '18446744073709551615', '0x10', '-1'])
  expect(values('sampling', 'off\n-\n1.0\n1\n1,50\non')).toEqual(['off', '1', '1.5', 'on'])
  expect(['0x10', '0b1', '1_0', 'Infinity', ''].map((one) => numberProblem(one, [0, 100], [], true) !== '')).toEqual(Array(5).fill(true))

  await open(page)
  await goTo(page, 'X/Y/Z plot')
  const panel = page.locator('aside').first()
  await page.getByLabel('Prompt', { exact: true }).fill('a lighthouse')
  await choose(page, page.getByRole('combobox', { name: 'X axis' }), 'CFG')
  await page.getByLabel('X axis: add a value').fill('5, 5.0, 5.001, 6')
  await page.getByLabel('X axis: add a value').press('Enter')
  await expect(panel.locator('[data-value]')).toHaveText(['5', '6'])
  const button = panel.getByRole('button', { name: /^Generate/ })
  await expect(button).toHaveAccessibleName(/\b2\b/)
  const answer = page.waitForResponse((one) => one.url().endsWith('/nyxdiffusion/matrix'))
  await button.click()
  expect((await (await answer).json()).job.total).toBe(2)
  await settled(request)
  await choose(page, page.getByRole('combobox', { name: 'X axis' }), 'Seed')
  await page.getByLabel('X axis: add a value').fill('0x10')
  await page.getByLabel('X axis: add a value').press('Enter')
  await expect(page.getByText('“0x10” is not a number.').first()).toBeVisible()
  await expect(button).toBeDisabled()
})
