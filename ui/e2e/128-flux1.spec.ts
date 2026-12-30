import { expect, test, type Page } from '@playwright/test'

import { choose, goTo, open, settled } from './helpers'

/* FLUX.1: its guidance is a field of its own beside CFG, goes with the sheet and stays behind with a
 * model that has none; the negative prompt says when it does nothing; its sets are in Optional
 * models. The fake engine has no such model: the second one is made a FLUX.1 dev here. */

test.describe.configure({ mode: 'serial' })
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

// The server starts the form with what was asked for last: the files after this one get theirs back.
let before: Record<string, unknown> = {}
test.beforeAll(async ({ request }) => {
  before = (await (await request.get('/nyxdiffusion/options')).json()).settings
})
test.afterAll(async ({ request }) => {
  await request.post('/nyxdiffusion/sheet', { data: { request: { ...before, prompt: before.prompt || 'a lighthouse', count: 1, cards: [], refs: [], controls: [], regions: null } } })
  await settled(request)
})

const GB = 1024 ** 3
const panel = (page: Page) => page.locator('aside:not([aria-label="The chosen model"])').first()
const form = (page: Page) => page.getByRole('region', { name: 'Generation settings' })
const settingsButton = (page: Page) => panel(page).getByRole('button', { name: /^Generation settings: / })
const distilled = (page: Page) => form(page).getByRole('spinbutton', { name: 'Distilled CFG' })
const model = (page: Page) => form(page).getByRole('combobox', { name: 'Model', exact: true })

async function play(page: Page) {
  await page.route('**/nyxdiffusion/options', async (route) => {
    const answer = await (await route.fetch()).json()
    const { sampler, scheduler } = answer.defaults
    const flux = { steps: 20, cfg: 1, sampler, scheduler, width: 1024, height: 1024 }
    await route.fulfill({
      json: {
        ...answer,
        modelDefaults: { [answer.models[0]]: { ...flux, family: 'flux1schnell', steps: 4 }, [answer.models[1]]: { ...flux, family: 'flux1', guidance: 3.5 } },
        sampledAs: { shifts: { flux1: 3.16, flux1schnell: 1 }, prediction: true, guided: ['flux1'] },
      },
    })
  })
  await open(page)
  await goTo(page, 'Generate')
  await panel(page).getByLabel('Prompt', { exact: true }).fill('a lighthouse at dusk')
  await settingsButton(page).click()
}

async function sent(page: Page) {
  const asked = page.waitForRequest((asking) => asking.url().endsWith('/nyxdiffusion/sheet') && asking.method() === 'POST')
  if (await form(page).count()) await page.keyboard.press('Escape')
  await page.getByRole('button', { name: /^Generate / }).click()
  return ((await asked).postDataJSON() as { request: Record<string, unknown> }).request
}

test('[GEN-127] the guidance of dev is a field beside CFG with the model’s own shown, sent when set, and schnell has none', async ({ page, request }) => {
  await play(page)
  await choose(page, model(page), /^fake-b/)
  await expect(distilled(page)).toHaveValue('')
  await expect(distilled(page)).toHaveAttribute('placeholder', '3.5')
  await distilled(page).fill('2.5')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Escape')
  const body = await sent(page)
  expect(body.guidance).toBe(2.5)
  expect(body.cfg).toBe(1)
  await settled(request)

  await goTo(page, 'Generate')
  await settingsButton(page).click()
  await expect(distilled(page)).toHaveValue('2.5')
  await choose(page, model(page), /^fake-a/)
  await expect(distilled(page)).toHaveCount(0)
  await choose(page, model(page), /^fake-b/)
  await expect(distilled(page)).toHaveValue('')
  expect('guidance' in (await sent(page))).toBe(false)
  await settled(request)
})

test('[GEN-128] a negative prompt that does nothing is said, and only while one is written and CFG is 1', async ({ page }) => {
  await play(page)
  await choose(page, model(page), /^fake-b/)
  await page.keyboard.press('Escape')
  const note = page.getByText('At CFG 1 the negative prompt does nothing.')
  const negative = panel(page).getByLabel('Negative prompt', { exact: true })
  await negative.fill('')
  await expect(note).toHaveCount(0)
  await negative.fill('blurry')
  await expect(note).toBeVisible()
  await settingsButton(page).click()
  await form(page).getByRole('spinbutton', { name: /^CFG/ }).fill('3')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Escape')
  await expect(note).toHaveCount(0)
})

test('[MODEL-146] dev and schnell stand in Optional models, each with its licence', async ({ page }) => {
  const kit = (id: string, name: string, license: string) => ({
    id, name, license, size: 17 * GB, missing: 17 * GB, ready: false, memory: 12,
    files: [{ name: `${id}-fp8.safetensors`, folder: 'checkpoints', size: 17 * GB, here: false, path: '', page: 'https://huggingface.co/a/b' }],
  })
  await page.route('**/nyxdiffusion/kits', (route) => route.fulfill({ json: { kits: [kit('flux1', 'FLUX.1 dev', 'FLUX.1 dev Non-Commercial License'), kit('flux1-schnell', 'FLUX.1 schnell', 'Apache-2.0')] } }))
  await page.route('**/nyxdiffusion/civitai/downloads', (route) => route.fulfill({ json: { jobs: [] } }))
  await page.setViewportSize({ width: 960, height: 520 })
  await open(page)
  await goTo(page, 'Settings')
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Optional models' }).click()
  await expect(page.locator('[data-kit="flux1"]')).toContainText('Not for commercial use')
  await expect(page.locator('[data-kit="flux1"]')).toContainText('Non-Commercial')
  await expect(page.locator('[data-kit="flux1-schnell"]')).toContainText('Apache-2.0')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})
