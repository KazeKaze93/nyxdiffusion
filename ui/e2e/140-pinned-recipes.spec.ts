import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

import { goTo, notice, open, settled } from './helpers'

// The recipes pinned to Generate: a row under the heading, one press puts the whole recipe.

const row = (page: Page) => page.getByRole('group', { name: 'Pinned recipes' })
const names = (page: Page) => row(page).locator('[data-slot="chip"]')
const prompt = (page: Page) => page.getByLabel('Prompt', { exact: true })
const saving = (page: Page) => page.getByRole('dialog', { name: 'Save the current settings' })
const pin = (page: Page, name: string) =>
  page.locator('article').filter({ has: page.locator(`input[value="${name}"]`) }).getByRole('button', { name: 'Pin to Generate' })
const session = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('nyxdiffusion.session') ?? '{}') as Record<string, unknown>)

async function clear(request: APIRequestContext) {
  for (const { id } of (await (await request.get('/nyxdiffusion/recipes')).json()).recipes) await request.post('/nyxdiffusion/recipes/delete', { data: { id } })
}
async function recipe(request: APIRequestContext, name: string, more: Record<string, unknown> = {}) {
  const { settings, defaults } = await (await request.get('/nyxdiffusion/options')).json()
  const saved = await request.post('/nyxdiffusion/recipes/save', {
    data: { name, note: '', request: { ...settings, ...defaults, model: 'fake-a.safetensors', prompt: name, cards: [], refs: [], ...more }, finish: null, axes: null },
  })
  expect(saved.ok()).toBe(true)
  return (await saved.json()).recipe.id as string
}
/** The form as it is given, and these recipes pinned. */
async function begin(page: Page, request: APIRequestContext, form: Record<string, unknown> = {}, pinned: { id: string; name: string }[] = []) {
  await settled(request)
  const { settings, defaults } = await (await request.get('/nyxdiffusion/options')).json()
  await page.addInitScript(([kept, pinned]) => {
    if (sessionStorage.getItem('put')) return
    sessionStorage.setItem('put', '1')
    localStorage.setItem('nyxdiffusion.session', JSON.stringify(kept))
    localStorage.setItem('nyxdiffusion.pinned-recipes', JSON.stringify(pinned))
  }, [{ ...settings, ...defaults, model: 'fake-a.safetensors', prompt: '', cards: [], refs: [], controls: [], seed: -1, pins: [], ...form }, pinned] as const)
  await open(page)
  await goTo(page, 'Generate')
}

test.beforeEach(({ request }) => clear(request))
test.afterAll(({ request }) => clear(request))

test('[GEN-148] a recipe saved from Generate is pinned there, and one press puts all of it with Undo of the whole form', async ({ page, request }) => {
  await begin(page, request, { prompt: 'a pier in fog', steps: 31, width: 512, height: 768 })
  // With nothing pinned only the button is there.
  await expect(row(page).getByRole('button')).toHaveText(['Save…'])
  await row(page).getByRole('button', { name: 'Save…' }).click()
  await expect(saving(page).getByRole('checkbox', { name: 'Pin to Generate' })).toBeChecked()
  await saving(page).getByLabel('Name', { exact: true }).fill('Pier')
  await saving(page).getByLabel('Name', { exact: true }).press('Enter')
  await expect(saving(page)).toHaveCount(0)
  await expect(names(page)).toHaveText(['Pier'])

  await prompt(page).fill('something of my own')
  await names(page).click()
  await expect(notice(page)).toContainText('“Pier”')
  await expect(prompt(page)).toHaveValue('a pier in fog')
  await expect.poll(() => session(page)).toMatchObject({ steps: 31, width: 512, height: 768 })
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await expect(prompt(page)).toHaveValue('something of my own')

  // Kept over a new start, and unticked it is saved without being pinned.
  await page.reload()
  await expect(names(page)).toHaveText(['Pier'])
  await row(page).getByRole('button', { name: 'Save…' }).click()
  await saving(page).getByLabel('Name', { exact: true }).fill('Other')
  await saving(page).getByRole('checkbox', { name: 'Pin to Generate' }).uncheck()
  await saving(page).getByRole('button', { name: 'Save', exact: true }).click()
  await expect(saving(page)).toHaveCount(0)
  await expect(names(page)).toHaveText(['Pier'])
  await goTo(page, 'Recipes')
  await expect(page.locator('article')).toHaveCount(2)
})

test('[GEN-149] five at most: the sixth says why, and no other gives way', async ({ page, request }) => {
  const five: { id: string; name: string }[] = []
  for (const name of ['One', 'Two', 'Three', 'Four', 'Five']) five.push({ id: await recipe(request, name), name })
  await recipe(request, 'Six')
  await begin(page, request, { prompt: 'a pier' }, five)
  await row(page).getByRole('button', { name: 'Save…' }).click()
  const box = saving(page).getByRole('checkbox', { name: /^Pin to Generate/ })
  await expect(box).toBeDisabled()
  await expect(box).not.toBeChecked()
  await expect(saving(page)).toContainText('5 of 5 are pinned: unpin one first')
  await page.keyboard.press('Escape')
  await goTo(page, 'Recipes')
  await expect(pin(page, 'Six')).toBeDisabled()
  await expect(pin(page, 'Six')).toHaveAttribute('title', '5 of 5 are pinned: unpin one first')
  await expect(pin(page, 'Two')).toHaveAttribute('aria-pressed', 'true')
  await pin(page, 'Two').click()
  await pin(page, 'Six').click()
  await goTo(page, 'Generate')
  await expect(names(page)).toHaveText(['One', 'Three', 'Four', 'Five', 'Six'])
})

test('[GEN-150] a pinned recipe goes by its name of now, is gone with the recipe, and leaves the pinned fields alone', async ({ page, request }) => {
  const id = await recipe(request, 'Harbour', { prompt: 'a harbour', steps: 33, width: 640, height: 832 })
  await begin(page, request, { prompt: 'mine', steps: 12, pins: ['steps'] }, [{ id, name: 'Harbour of old' }, { id: 'gone', name: 'Gone' }])
  await expect(names(page)).toHaveText(['Harbour'])
  await names(page).click()
  await expect(notice(page)).toContainText('Pinned, so left as they were: Steps.')
  await expect.poll(() => session(page)).toMatchObject({ prompt: 'a harbour', steps: 12, width: 640 })
  await goTo(page, 'Recipes')
  await page.getByRole('textbox', { name: 'Name of the recipe' }).fill('Old harbour')
  await page.getByRole('textbox', { name: 'Name of the recipe' }).press('Enter')
  await goTo(page, 'Generate')
  await expect(names(page)).toHaveText(['Old harbour'])
  await goTo(page, 'Recipes')
  await page.getByRole('button', { name: 'More for this recipe' }).click()
  await page.getByRole('menuitem', { name: 'Delete' }).click()
  await page.getByRole('button', { name: 'Delete permanently' }).click()
  await expect(page.locator('article')).toHaveCount(0)
  await goTo(page, 'Generate')
  await expect(row(page).getByRole('button')).toHaveText(['Save…'])
})

test('[GEN-151] a very long name breaks nothing: cut in the row and whole on pointing, in the smallest window', async ({ page, request }) => {
  const long = 'A portrait by the window with soft morning light and a very long name of its own'
  await page.setViewportSize({ width: 960, height: 520 })
  const pinned: { id: string; name: string }[] = []
  for (const name of [long, 'Harbour', 'City at night', 'Sketch in 12 steps', 'Photo, Flux']) pinned.push({ id: await recipe(request, name), name })
  await begin(page, request, { prompt: 'a pier' }, pinned)
  await expect(names(page)).toHaveCount(5)
  await expect(names(page).first()).toHaveAttribute('title', new RegExp(`^${long}`))
  const inside = await row(page).evaluate((box) => [...box.querySelectorAll('button')].every((one) => one.getBoundingClientRect().right <= box.getBoundingClientRect().right + 0.5))
  expect(inside).toBe(true)
  // The names of usual length are whole.
  const cut = await names(page).evaluateAll((all) => all.map((one) => one.querySelector('span')!).filter((one) => one.scrollWidth > one.clientWidth + 1).length)
  expect(cut).toBe(1)
  // At most three lines of the column, and it goes away with the prompt.
  expect((await row(page).boundingBox())!.height).toBeLessThanOrEqual(28 * 3 + 12)
  const heading = page.getByRole('heading', { name: 'Prompt and settings' })
  const at = (await heading.boundingBox())!.y
  await prompt(page).hover()
  await page.mouse.move((await heading.boundingBox())!.x + 5, at + 60)
  await page.mouse.wheel(0, 300)
  await expect.poll(async () => (await row(page).boundingBox())!.y).toBeLessThan(at)
  expect((await heading.boundingBox())!.y).toBe(at)
})
