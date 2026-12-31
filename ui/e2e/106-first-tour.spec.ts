import { expect, test, type Locator, type Page } from '@playwright/test'

import { goTo, inApp, open, ownSettings, results, settled, station, tab } from './helpers'

// The newcomer's tour: offered once, a hint beside the real control at each step, on by what is
// really done, over only when a file is saved.

const KEY = 'nyxdiffusion.tour'
const hint = (page: Page, step?: string) => page.locator(step ? `[data-tour-hint="${step}"]` : '[data-tour-hint]')
const offer = (page: Page) => page.getByRole('region', { name: 'First picture' }).filter({ has: page.getByRole('button', { name: 'Skip' }) })
const prompt = (page: Page) => page.locator('#compose-prompt')
const generate = (page: Page) => page.locator('[data-tour="generate"]')

type Answer = { sheets: { id: string }[]; tray: unknown[] }
/** The library as a newcomer has it: only what is made from here on. `models`: what the engine finds. */
async function newcomer(page: Page, state: { models?: string[]; lines?: Record<string, string> } = {}) {
  await settled(page.request)
  const old = new Set(((await (await page.request.get('/nyxdiffusion/library')).json()) as Answer).sheets.map((sheet) => sheet.id))
  await page.route('**/nyxdiffusion/library', async (route) => {
    const answer = await route.fetch()
    const library = (await answer.json()) as Answer
    await route.fulfill({ response: answer, json: { ...library, tray: [], sheets: library.sheets.filter((sheet) => !old.has(sheet.id)) } })
  })
  await page.route('**/nyxdiffusion/options', async (route) => {
    const answer = await route.fetch()
    const options = await answer.json()
    const models = state.models ?? options.models
    const model = models.includes(options.model) ? options.model : (models[0] ?? '')
    await route.fulfill({ response: answer, json: { ...options, models, model, settings: { ...options.settings, model, count: 1 }, checkpointLines: state.lines ?? options.checkpointLines } })
  })
  return state
}
/** A start of the program: another window, with what the browser keeps. */
const startAgain = async (page: Page) => {
  await page.evaluate(() => sessionStorage.clear())
  await page.reload()
  await expect(station(page, 'Generate')).toBeVisible()
}
const box = async (one: Locator) => (await one.boundingBox())!
/** The hint lies in the window and not over its control. */
async function clear(page: Page) {
  await expect(hint(page)).toBeVisible()
  await expect(page.locator('[data-toured]')).toHaveCount(1)
  await expect
    .poll(async () => {
      const [a, b, size] = [await box(hint(page)), await box(page.locator('[data-toured]')), page.viewportSize()!]
      const over = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) > 0 && Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) > 0
      return { over, inside: a.x >= 0 && a.y >= 0 && a.x + a.width <= size.width && a.y + a.height <= size.height }
    })
    .toEqual({ over: false, inside: true })
}
const written = (page: Page, detail: Record<string, unknown>) => page.evaluate((detail) => window.dispatchEvent(new CustomEvent('nyx-saved', { detail })), detail)

test.beforeEach(({ page }) => ownSettings(page))
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

for (const [width, height] of [[1600, 1000], [960, 520]])
  test(`with a model of one's own: from the offer to a saved file, ${width}×${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await newcomer(page)
    await open(page)
    await offer(page).getByRole('button', { name: 'Begin' }).click()
    await expect(offer(page)).toHaveCount(0)
    await expect(prompt(page)).toBeFocused()
    await clear(page)
    await expect(hint(page, 'prompt')).toContainText('1 of 3')
    const next = hint(page).getByRole('button', { name: 'Next step' })
    await expect(next).toBeDisabled()
    // The example goes in by a press, and only into an empty prompt.
    const example = hint(page).getByTitle('Put the example into the prompt')
    const words = (await example.textContent())!
    await example.click()
    await expect(prompt(page)).toHaveValue(words)
    await expect(example).toHaveCount(0)
    await next.click()
    await clear(page)
    await expect(hint(page, 'generate')).toContainText('2 of 3')
    await hint(page).getByRole('button', { name: 'Back' }).click()
    await expect(prompt(page)).toHaveValue(words)
    await hint(page, 'prompt').getByRole('button', { name: 'Next step' }).click()
    await expect(hint(page, 'generate')).toBeVisible()
    await generate(page).click()
    await expect(hint(page, 'save')).toContainText('3 of 3')
    await clear(page)
    // The button it names is there without the pointer.
    const download = page.locator('[data-toured]')
    await expect(download).toHaveAttribute('aria-label', /: download$/)
    await expect(download).toBeVisible()
    // In the app the end waits for the file: pressed, failed, then written.
    await inApp(page)
    const [pressed] = await Promise.all([page.waitForEvent('download'), download.click()])
    await pressed.cancel()
    await expect(hint(page, 'save')).toBeVisible()
    await written(page, { failed: true })
    await expect(hint(page, 'save')).toContainText('The file was not saved')
    await written(page, { number: 1, name: '42.png', folder: 'D:\\Saved', usual: false })
    await expect(hint(page, 'end')).toContainText('42.png is in D:\\Saved.')
    await expect(hint(page, 'end')).not.toContainText('of 3')
    await hint(page).getByRole('button', { name: 'Done' }).click()
    await expect(hint(page)).toHaveCount(0)
    await expect(page.locator('[data-toured]')).toHaveCount(0)
    await startAgain(page)
    await expect(hint(page)).toHaveCount(0)
  })

test('a browser does not say whether a file was saved: neither does the end', async ({ page }) => {
  await newcomer(page)
  await open(page)
  await offer(page).getByRole('button', { name: 'Begin' }).click()
  await prompt(page).fill('a lighthouse')
  // Generated from the keyboard, without `Next`: the way goes on by what is done.
  await prompt(page).press('Control+Enter')
  await expect(hint(page, 'save')).toBeVisible()
  await Promise.all([page.waitForEvent('download'), page.locator('[data-toured]').click()])
  await expect(hint(page, 'end')).toContainText('Look in your browser’s downloads')
  await expect(hint(page, 'end')).not.toContainText('The file is saved')
})

test('the offer is made once, and goes with the first thing done by oneself', async ({ page }) => {
  await newcomer(page)
  await open(page)
  await expect(offer(page)).toBeVisible()
  // The page loaded anew in the same window (another language) still has it; another start does not.
  await page.reload()
  await expect(offer(page)).toBeVisible()
  await startAgain(page)
  await expect(tab(page, 'Styles')).toBeVisible()
  await expect(offer(page)).toHaveCount(0)

  await page.evaluate((key) => localStorage.removeItem(key), KEY)
  await startAgain(page)
  await expect(offer(page)).toBeVisible()
  await prompt(page).fill('mine')
  await expect(offer(page)).toHaveCount(0)
  await prompt(page).fill('')
  await expect(offer(page)).toHaveCount(0)

  await page.evaluate(() => localStorage.clear())
  await startAgain(page)
  await offer(page).getByRole('button', { name: 'Skip' }).click()
  await startAgain(page)
  await expect(tab(page, 'Styles')).toBeVisible()
  await expect(offer(page)).toHaveCount(0)
})

test('one who has pictures is offered nothing, but can go through it from Settings', async ({ page }) => {
  await newcomer(page)
  const { settings } = await (await page.request.get('/nyxdiffusion/options')).json()
  await page.request.post('/nyxdiffusion/sheet', { data: { request: { ...settings, prompt: 'an old mill', count: 1, cards: [], refs: [] } } })
  await settled(page.request)
  await open(page)
  await results(page)
  await expect(offer(page)).toHaveCount(0)
  await prompt(page).fill('my own words')
  await goTo(page, 'Settings')
  await page.getByRole('button', { name: 'Go through it again' }).click()
  await expect(hint(page, 'prompt')).toContainText('1 of 3')
  // The words written stay, and no example is pressed on them.
  await expect(prompt(page)).toHaveValue('my own words')
  await expect(hint(page).getByTitle('Put the example into the prompt')).toHaveCount(0)
  await expect(hint(page).getByRole('button', { name: 'Back' })).toHaveCount(0)
  await hint(page).getByRole('button', { name: 'Next step' }).click()
  // Elsewhere the hint is away; back again it is the one that fits.
  await goTo(page, 'Library')
  await expect(hint(page)).toHaveCount(0)
  await station(page, 'Generate').click()
  await expect(hint(page, 'generate')).toBeVisible()
  await prompt(page).fill('')
  await expect(hint(page, 'prompt')).toBeVisible()
  await hint(page).getByRole('button', { name: 'End tour' }).click()
  await expect(hint(page)).toHaveCount(0)
  await expect(page.locator('[data-toured]')).toHaveCount(0)
})

test('the quick search finds it', async ({ page }) => {
  await open(page)
  await page.keyboard.press('Control+KeyK')
  await page.getByRole('combobox', { name: 'Station, tool, action or setting' }).fill('step by step')
  await page.keyboard.press('Enter')
  await expect(page.locator('[data-setting="tour"]')).toBeInViewport()
})

test('[FIRST-004] no model: a quiet button under the way to one, then the model, then the prompt', async ({ page }) => {
  const state = await newcomer(page, { models: [] })
  await open(page)
  await tab(page, 'Results').click()
  await expect(offer(page)).toHaveCount(0)
  const main = page.getByRole('button', { name: 'Choose a model', exact: true })
  const quiet = page.getByRole('button', { name: 'Show me step by step' })
  expect((await box(quiet)).y).toBeGreaterThan((await box(main)).y)
  await quiet.click()
  await expect(hint(page, 'model')).toContainText('1 of 4')
  // [FIRST-004] As many as there are.
  await expect(hint(page, 'model')).toContainText('to see 5 models to start with.')
  await clear(page)
  // Back is the offer again.
  await hint(page).getByRole('button', { name: 'Back' }).click()
  await quiet.click()
  await main.click()
  // In the catalog the line goes round all five, and no name or size is put forward.
  const five = page.locator('[data-toured]')
  await expect(five.locator('[data-starter]')).toHaveCount(5)
  await expect(hint(page, 'model')).not.toContainText(/DreamShaper|GB/)
  await clear(page)
  // The window may close while it comes: the way goes on at the next start.
  await startAgain(page)
  await expect(hint(page, 'model')).toBeVisible()
  state.models = ['fake-a.safetensors']
  await page.reload()
  await expect(hint(page, 'ready')).toContainText('fake-a')
  await clear(page)
  await hint(page).getByRole('button', { name: 'To the prompt' }).click()
  await expect(prompt(page)).toBeFocused()
  await expect(hint(page, 'prompt')).toContainText('2 of 4')
})

test('the example is of tags for a line taught by them, and a sentence for the rest', async ({ page }) => {
  await newcomer(page, { lines: { 'fake-a.safetensors': 'NoobAI' }, models: ['fake-a.safetensors', 'fake-b.safetensors'] })
  await open(page)
  await offer(page).getByRole('button', { name: 'Begin' }).click()
  const example = hint(page).getByTitle('Put the example into the prompt')
  await expect(example).toHaveText(/^no humans, /)
  await page.getByRole('combobox', { name: 'Model', exact: true }).first().click()
  await page.getByRole('option', { name: /^fake-b/ }).click()
  await expect(example).toHaveText(/^A red fox /)
})

test('a picture that was stopped leads back to Generate; one taken away too', async ({ page }) => {
  await newcomer(page)
  await open(page)
  await offer(page).getByRole('button', { name: 'Begin' }).click()
  await prompt(page).fill('a lighthouse')
  let stop = true
  await page.route('**/nyxdiffusion/jobs', async (route) => {
    const answer = await route.fetch()
    const { jobs, ...rest } = await answer.json()
    const last = jobs.at(-1)
    if (stop && last) Object.assign(last, { state: 'cancelled', pictures: [] })
    await route.fulfill({ response: answer, json: { ...rest, jobs } })
  })
  await generate(page).click()
  await expect(hint(page, 'generate')).toBeVisible()
  await expect(hint(page, 'save')).toHaveCount(0)
  await settled(page.request)
  stop = false
  await generate(page).click()
  await expect(hint(page, 'save')).toBeVisible()
  await page.getByRole('button', { name: 'Clear results' }).click()
  await expect(hint(page, 'generate')).toBeVisible()
})

test('[UI-096] a picture deleted at once, or stopped half-way, is not waited for', async ({ page }) => {
  await newcomer(page)
  await open(page)
  await offer(page).getByRole('button', { name: 'Begin' }).click()
  await prompt(page).fill('a lighthouse')
  let early = false
  // The newest answer of the library that `newcomer` made, with its picture gone or half made.
  await page.route('**/nyxdiffusion/library', async (route) => {
    const answer = await route.fetch()
    const library = await answer.json()
    const sheets = library.sheets.slice(0, 1).map((sheet: { pictures: object[] }) => ({ ...sheet, pictures: early ? sheet.pictures.map((one) => ({ ...one, early: true })) : [] }))
    await route.fulfill({ response: answer, json: { ...library, tray: [], sheets } })
  })
  for (const half of [false, true]) {
    early = half
    await generate(page).click()
    await settled(page.request)
    await expect(hint(page, 'making')).toHaveCount(0)
    await expect(hint(page, 'generate')).toBeVisible()
  }
})
