import { expect, test, type Page } from '@playwright/test'

import { choose, goTo, open, settled, sheets } from './helpers'

// How the model is sampled, beside CFG: the shift of a flow model that takes one (empty: the
// model's own, shown in the field), and the prediction of an SD 1.x or SDXL checkpoint. Each is
// shown only for the models that take it, sent with the sheet, and left behind with a model
// that does not take it. The fake host's models are checkpoints; the second is made an Anima here.
test.describe.configure({ mode: 'serial' })

const panel = (page: Page) => page.locator('aside:not([aria-label="The chosen model"])').first()
const form = (page: Page) => page.getByRole('region', { name: 'Generation settings' })
const settingsButton = (page: Page) => panel(page).getByRole('button', { name: /^Generation settings: / })
const shift = (page: Page) => form(page).getByRole('spinbutton', { name: 'Shift (empty: the model’s)' })
const prediction = (page: Page) => form(page).getByRole('combobox', { name: 'Prediction' })

async function compose(page: Page) {
  await open(page)
  await goTo(page, 'Generate')
  const off = panel(page).getByRole('button', { name: 'Remove regions' })
  if (await off.count()) await off.click()
  await panel(page).getByLabel('Prompt', { exact: true }).fill('a lighthouse at dusk')
  await settingsButton(page).click()
}

/** The form again, from Compose: a sheet made goes to Pick. */
async function again(page: Page) {
  await goTo(page, 'Generate')
  await settingsButton(page).click()
}

async function sent(page: Page) {
  const asked = page.waitForRequest((asking) => asking.url().endsWith('/nyxdiffusion/sheet') && asking.method() === 'POST')
  if (await form(page).count()) await page.keyboard.press('Escape')
  await page.getByRole('button', { name: /^Generate / }).click()
  return ((await asked).postDataJSON() as { request: Record<string, unknown> }).request
}

// A page still asking when its test ends must not fail it.
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

test('a checkpoint: the prediction and no shift; v-pred sent and said, as its file says sends none', async ({ page, request }) => {
  await compose(page)
  await expect(shift(page)).toHaveCount(0)
  await expect(prediction(page)).toHaveText('As its file says')
  await choose(page, prediction(page), 'v-pred')
  await page.keyboard.press('Escape')
  await expect(settingsButton(page)).toContainText('v-pred')
  expect((await sent(page)).prediction).toBe('v')
  await settled(request)
  // The picture keeps it with the rest of its settings.
  await expect
    .poll(async () => ((await sheets(request)) as unknown as { pictures: { params: { prediction?: string } }[] }[])[0]?.pictures[0]?.params.prediction)
    .toBe('v')

  await again(page)
  await choose(page, prediction(page), 'v-pred, zero terminal SNR')
  await page.keyboard.press('Escape')
  await expect(settingsButton(page)).toContainText('v-pred, zero terminal SNR')
  await settingsButton(page).click()
  await choose(page, prediction(page), 'As its file says')
  await page.keyboard.press('Escape')
  await expect(settingsButton(page)).not.toContainText('v-pred')
  const body = await sent(page)
  expect('prediction' in body).toBe(false)
  expect('shift' in body).toBe(false)
  await settled(request)
})

test('a flow model: the shift with the model’s own, sent when set; each left behind with a model that does not take it', async ({ page, request }) => {
  await page.route('**/nyxdiffusion/options', async (route) => {
    const answer = await (await route.fetch()).json()
    const { steps, cfg, sampler, scheduler, width, height } = answer.defaults
    route.fulfill({
      json: {
        ...answer,
        modelDefaults: { [answer.models[1]]: { family: 'anima', steps, cfg, sampler, scheduler, width, height } },
        sampledAs: { shifts: { anima: 3 }, prediction: true },
      },
    })
  })
  await compose(page)
  await choose(page, form(page).getByRole('combobox', { name: 'Model', exact: true }), /^fake-b/)
  await expect(prediction(page)).toHaveCount(0)
  await expect(shift(page)).toHaveValue('')
  await expect(shift(page)).toHaveAttribute('placeholder', '3')
  await shift(page).fill('4.5')
  // Enter takes it; Esc in the field while typing would give the old value back.
  await page.keyboard.press('Enter')
  await page.keyboard.press('Escape')
  await expect(settingsButton(page)).toContainText('shift 4.5')
  const body = await sent(page)
  expect(body.shift).toBe(4.5)
  expect(body.model).toMatch(/^fake-b/)
  await settled(request)

  // Emptied: the model's own, nothing sent.
  await again(page)
  await shift(page).fill('')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Escape')
  await expect(settingsButton(page)).not.toContainText('shift')
  expect('shift' in (await sent(page))).toBe(false)
  await settled(request)

  // A shift set on the Anima goes with it to a checkpoint; a prediction set there goes back with the Anima.
  await again(page)
  await shift(page).fill('6')
  await choose(page, form(page).getByRole('combobox', { name: 'Model', exact: true }), /^fake-a/)
  await expect(shift(page)).toHaveCount(0)
  await choose(page, prediction(page), 'eps')
  await choose(page, form(page).getByRole('combobox', { name: 'Model', exact: true }), /^fake-b/)
  await expect(shift(page)).toHaveValue('')
  await choose(page, form(page).getByRole('combobox', { name: 'Model', exact: true }), /^fake-a/)
  await expect(prediction(page)).toHaveText('As its file says')
  const last = await sent(page)
  expect('shift' in last).toBe(false)
  expect('prediction' in last).toBe(false)
  await settled(request)
})
