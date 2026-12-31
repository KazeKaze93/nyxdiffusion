import { expect, test, type Page } from '@playwright/test'

import { goTo, open } from './helpers'

// LoRAs made for Anima 2B on a model of 2.9B: what is said of one where it is chosen, and the choice where its file says nothing.

test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

const NAME = 'detail_slider'
const detail = (page: Page) => page.getByRole('complementary', { name: 'The chosen model' })
const popover = (page: Page) => page.getByRole('dialog', { name: `${NAME}: its weight and trigger words` })

/** The page with an Anima of `model` blocks in use, and a LoRA of it that is told to be for `lora`. */
async function anima(page: Page, model: number, lora: number | null) {
  await page.route('**/nyxdiffusion/options', async (route) => {
    const answer = await route.fetch()
    const json = await answer.json()
    const own = { steps: 30, cfg: 4, sampler: json.samplers[0], scheduler: json.schedulers[0], width: 1024, height: 1024, family: 'anima', blocks: model }
    await route.fulfill({ response: answer, json: { ...json, modelDefaults: Object.fromEntries(json.models.map((name: string) => [name, own])), loraBlocks: { ...json.loraBlocks, can: true } } })
  })
  await page.route('**/nyxdiffusion/models?kind=loras*', async (route) => {
    const answer = await route.fetch()
    const body = await answer.json()
    body.models = body.models.map((entry: { name: string }) => (entry.name === NAME ? { ...entry, base: 'Anima', line: '', blocks: lora } : entry))
    await route.fulfill({ response: answer, json: body })
  })
  await open(page)
  await goTo(page, 'Generate')
  await page.getByRole('navigation', { name: 'Style packs' }).getByRole('button', { name: /^LoRAs/ }).click()
  await page.getByRole('button', { name: NAME, exact: true }).click()
  await expect(detail(page).getByRole('heading', { name: NAME })).toBeVisible()
}

async function settings(page: Page) {
  await detail(page).getByRole('button', { name: 'Use it' }).click()
  await page.getByRole('button', { name: new RegExp(`^${NAME} 0\\.60`) }).click()
  await expect(popover(page)).toBeVisible()
}

test('[GEN-174] a LoRA for Anima 2B on a 2.9B model says that its blocks are matched, and can be told to be for 2.9B', async ({ page }) => {
  await anima(page, 40, 28)
  await expect(detail(page).locator('[data-anima]')).toHaveText('Made for Anima 2B: NyxDiffusion puts it on the matching blocks of this 2.9B model.')
  await settings(page)
  await expect(popover(page).locator('[data-anima]')).toContainText('Made for Anima 2B')
  // Weights by block are of SD and SDXL: not offered here.
  await expect(popover(page).getByLabel('Where it works')).toHaveCount(0)
  await popover(page).getByLabel('Made for').click()
  await page.getByRole('option', { name: 'Anima 2.9B' }).click()
  await expect(popover(page).locator('[data-anima]')).toHaveCount(0)
  await expect(page.getByRole('button', { name: new RegExp(`^${NAME} 0\\.60 · 2\\.9B`) })).toBeVisible()
})

test('[GEN-175] one whose file does not say is used as it is, says so, and the choice goes with the words', async ({ page }) => {
  await anima(page, 40, 0)
  await expect(detail(page).locator('[data-anima]')).toContainText('used as one for 2.9B')
  await settings(page)
  await popover(page).getByLabel('Made for').click()
  await page.getByRole('option', { name: 'Anima 2B', exact: true }).click()
  await expect(popover(page).locator('[data-anima]')).toContainText('puts it on the matching blocks')
  await expect(detail(page).locator('[data-anima]')).toContainText('puts it on the matching blocks')
  await page.keyboard.press('Escape')
  const sent = page.waitForRequest((one) => one.url().endsWith('/nyxdiffusion/sheet') && one.method() === 'POST')
  await page.getByRole('button', { name: /^Generate/ }).last().click()
  expect(JSON.stringify((await sent).postDataJSON())).toContain(`<lora:${NAME}:0.6:lbw=2B>`)
  // Back to what the file says.
  await page.getByRole('button', { name: new RegExp(`^${NAME} 0\\.60`) }).click()
  await popover(page).getByLabel('Made for').click()
  await page.getByRole('option', { name: 'As its file says' }).click()
  await expect(popover(page).locator('[data-anima]')).toContainText('used as one for 2.9B')
})

for (const [model, lora, said] of [
  [40, 40, ''],
  [28, 28, ''],
  [28, 0, ''],
  [40, null, ''],
  [28, 40, 'Made for Anima 2.9B. This model has another number of blocks, so it works only in part.'],
  [36, 28, 'Made for Anima 2B. This model has another number of blocks, so it works only in part.'],
] as const)
  test(`[GEN-176] a LoRA for ${lora} blocks on a model of ${model}`, async ({ page }) => {
    await anima(page, model, lora)
    await expect(detail(page).locator('[data-anima]')).toHaveCount(said ? 1 : 0)
    if (said) await expect(detail(page).locator('[data-anima]')).toHaveText(said)
    await settings(page)
    await expect(popover(page).locator('[data-anima]')).toHaveCount(said ? 1 : 0)
    await expect(popover(page).getByLabel('Made for')).toHaveCount(0)
  })
