import { expect, test, type Page } from '@playwright/test'

import { choose, goTo, open } from './helpers'

/* A picture model only ComfyUI's core knows: it says it was not tried, its text encoder and VAE are found or
 * chosen under it and kept with its settings, and the rest of the tools are off. The core's word is given here. */

const panel = (page: Page) => page.locator('aside')
const part = (page: Page) => page.locator('[data-other-model]')

test.afterEach(async ({ page, request }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' })
  await request.post('/nyxdiffusion/models/note', { data: { kind: 'checkpoints', file: 'fake-a.safetensors', defaults: null } })
})

const settings = (page: Page) => page.getByRole('button', { name: /^Generation settings/ }).click()

async function stand(page: Page, about: Record<string, unknown>) {
  const kept: Record<string, unknown>[] = []
  let model = ''
  await page.route(/\/nyxdiffusion\/options(\?|$)/, async (route) => {
    const answer = await route.fetch()
    const options = await answer.json()
    model = options.model
    options.modelDefaults = { ...options.modelDefaults, [model]: { family: 'other', steps: 30, cfg: 4, sampler: 'euler', scheduler: 'simple', width: 1024, height: 1024 } }
    options.otherModels = { [model]: { called: 'Lumina2', what: '', encoders: [], vae: '', inside: [], ...about }, 'folder/hidream_e1.safetensors': { called: 'HiDream', what: 'a model that edits a picture' }, 'svd_xt.safetensors': { called: 'SVD_img2vid', what: 'a video model' } }
    options.textEncoders = ['gemma_2_2b.safetensors', 'clip_l.safetensors', 't5xxl.safetensors']
    options.vaes = ['ae.safetensors']
    if (kept.length) options.checkpointDefaults = { ...options.checkpointDefaults, [model]: kept[kept.length - 1] }
    await route.fulfill({ response: answer, json: options })
  })
  await page.route('**/nyxdiffusion/models/note', async (route) => {
    const body = route.request().postDataJSON() as { defaults?: Record<string, unknown> | null }
    if (body.defaults !== undefined) kept.push(body.defaults ?? {})
    await route.fallback()
  })
  return kept
}

test('[MODEL-200] a model only the core knows says it was not tried, what was found for it, and what is off', async ({ page }) => {
  await stand(page, { encoders: ['gemma_2_2b.safetensors'], vae: 'ae.safetensors' })
  await open(page)
  await goTo(page, 'Generate')
  await expect(panel(page).getByRole('button', { name: 'Add a ControlNet' })).toHaveAttribute('aria-disabled', 'true')
  await expect(panel(page).getByRole('button', { name: 'Open Regional Prompter' })).toHaveAttribute('aria-disabled', 'true')
  await settings(page)
  await expect(part(page)).toContainText('ComfyUI knows this model as Lumina2, but it was not tried here.')
  await expect(part(page).getByRole('combobox', { name: 'Text encoder', exact: true })).toContainText('Found: gemma_2_2b.safetensors')
  await expect(part(page).getByRole('combobox', { name: 'VAE' })).toContainText('Found: ae.safetensors')
  await expect(part(page).getByRole('alert')).toHaveCount(0)
  await expect(panel(page).getByRole('combobox', { name: 'VAE' })).toHaveCount(1) // the one under the model, no second
  // The files that draw no picture from words are named as what they are, and are not in the list.
  await panel(page).getByText('2 models are not for this list').click()
  await expect(panel(page)).toContainText('hidream_e1: only edits a picture')
  await expect(panel(page)).toContainText('svd_xt: makes video')
  await panel(page).getByRole('combobox', { name: 'Model', exact: true }).first().click()
  await expect(page.getByRole('option', { name: /hidream_e1/ })).toHaveCount(0)
})

test('[MODEL-201] what is missing is named, chosen by hand and kept with the settings of the model', async ({ page, request }) => {
  const kept = await stand(page, {})
  await open(page)
  await goTo(page, 'Generate')
  // Said by the main button too: the settings may be closed.
  await page.getByPlaceholder('Tags or a sentence').first().fill('a red kite over a green hill')
  await expect(panel(page)).toContainText('This model lacks a text encoder, VAE: see under it in Generation settings.')
  await expect(panel(page).getByRole('button', { name: /^Generate \d*|^Generate$/ }).last()).toBeDisabled()
  await settings(page)
  await expect(part(page).getByRole('alert')).toContainText('It lacks a text encoder, VAE.')
  await choose(page, part(page).getByRole('combobox', { name: 'Text encoder', exact: true }), 'clip_l.safetensors')
  await expect.poll(() => kept.at(-1)).toMatchObject({ encoders: ['clip_l.safetensors'] })
  // A second one appears under it, for models that read with several; the chosen one is not offered twice.
  const second = part(page).getByRole('combobox', { name: 'Text encoder 2' })
  await second.click()
  await expect(page.getByRole('option')).toHaveText(['None', 'gemma_2_2b.safetensors', 't5xxl.safetensors'])
  await page.getByRole('option', { name: 't5xxl.safetensors' }).click()
  await expect.poll(() => kept.at(-1)).toMatchObject({ encoders: ['clip_l.safetensors', 't5xxl.safetensors'] })
  await choose(page, part(page).getByRole('combobox', { name: 'VAE' }), 'ae.safetensors')
  await expect.poll(() => kept.at(-1)).toMatchObject({ encoders: ['clip_l.safetensors', 't5xxl.safetensors'], vae: 'ae.safetensors' })
  // The server keeps them, and gives them back with the options.
  const onServer = async () => (await (await request.get('/nyxdiffusion/options')).json()).checkpointDefaults['fake-a.safetensors']
  await expect.poll(onServer).toMatchObject({ encoders: ['clip_l.safetensors', 't5xxl.safetensors'], vae: 'ae.safetensors' })
  // Back to what is found by itself.
  await choose(page, part(page).getByRole('combobox', { name: 'VAE' }), 'None found')
  await expect.poll(() => kept.at(-1)?.vae).toBeUndefined()
})

test('[MODEL-201] what is inside the file is said, and nothing is asked for it', async ({ page }) => {
  await stand(page, { inside: ['clip', 'vae'] })
  await open(page)
  await goTo(page, 'Generate')
  await settings(page)
  await expect(part(page).getByRole('combobox', { name: 'Text encoder', exact: true })).toContainText('The one in the file')
  await expect(part(page).getByRole('alert')).toHaveCount(0)
})

test('[MODEL-204] parts chosen one right after the other are all kept, however slow the answer is', async ({ page }) => {
  const kept = await stand(page, {})
  await page.route('**/nyxdiffusion/models/note', async (route) => {
    await new Promise((done) => setTimeout(done, 1500))
    await route.fallback()
  })
  await open(page)
  await goTo(page, 'Generate')
  await settings(page)
  await choose(page, part(page).getByRole('combobox', { name: 'Text encoder', exact: true }), 'clip_l.safetensors')
  // What was chosen is seen at once, before it is kept.
  await expect(part(page).getByRole('combobox', { name: 'Text encoder', exact: true })).toContainText('clip_l.safetensors', { timeout: 1000 })
  await choose(page, part(page).getByRole('combobox', { name: 'VAE' }), 'ae.safetensors')
  await expect.poll(() => kept.length).toBe(2)
  expect(kept[1]).toMatchObject({ encoders: ['clip_l.safetensors'], vae: 'ae.safetensors' })
  await expect(part(page).getByRole('combobox', { name: 'VAE' })).toContainText('ae.safetensors')
})
