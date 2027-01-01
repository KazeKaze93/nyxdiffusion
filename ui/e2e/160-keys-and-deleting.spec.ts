import fs from 'node:fs'
import { dirname, join, resolve } from 'node:path'

import { expect, test, type Page, type Route } from '@playwright/test'

import { goTo, open } from './helpers'

/* A download that wants a key: asked for where the download was asked for, with the way to it, and gone on
 * with by itself. And models deleted by the bin that is in sight, several at once, and from the Catalog. */

const PORT = process.env.NYXD_E2E_PORT ?? '7871'
const RUN = process.env.NYXD_E2E_RUN ?? resolve('e2e', PORT === '7871' ? '.run' : `.run-${PORT}`)
const MODELS = join(RUN, 'models')
const BIN = join(RUN, 'bin')
const SHOTS = process.env.NYXD_SHOTS
const mine = ['binned_a', 'binned_b', 'binned_c']
const lora = (name: string) => join(MODELS, 'loras', `${name}.safetensors`)

const put = (path: string) => {
  const header = Buffer.from(JSON.stringify({ 'lora_te2_text_model_encoder_layers_0_mlp_fc1.alpha': { dtype: 'F16', shape: [1], data_offsets: [0, 0] } }))
  const length = Buffer.alloc(8)
  length.writeBigUInt64LE(BigInt(header.length))
  fs.mkdirSync(dirname(path), { recursive: true })
  fs.writeFileSync(path, Buffer.concat([length, header]))
}

test.beforeEach(() => {
  mine.forEach((name) => put(lora(name)))
  fs.rmSync(BIN, { recursive: true, force: true }) // the folder that stands for the Recycle Bin: an empty one
})
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' })
  fs.rmSync(BIN, { recursive: true, force: true })
  for (const name of mine) fs.rmSync(lora(name), { force: true })
})

const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`) })
}
const window_ = (page: Page) => page.getByRole('dialog')
const NEEDS = { site: 'huggingface', page: 'https://huggingface.co/maker/look', name: 'maker/look' }
const LOCKED = 'This model needs access: request it on its Hugging Face page, then give NyxDiffusion your token.'
const JOB = { id: 'h1', state: 'waiting', error: '', version: null, model: 'maker/look', name: 'maker/look', file: 'look.safetensors', kind: 'loras', folder: '', size: 9, done: 0, path: '', source: 'huggingface', remote: 'look.safetensors' }

/** The site gives the file only once `open` says so; each request for it is counted. */
async function hub(page: Page, refusal: () => object | null, here = '') {
  const asked: unknown[] = []
  await page.route('**/nyxdiffusion/hf/search?*', (route: Route) => route.fulfill({ json: { models: [{ id: 'maker/look', downloads: 9, likes: 1, pipeline: 'text-to-image', tags: [], gated: true, updated: '' }], next: null } }))
  await page.route('**/nyxdiffusion/hf/model?*', (route: Route) =>
    route.fulfill({ json: { id: 'maker/look', rev: 'a'.repeat(40), gated: true, pipeline: 'text-to-image', tags: [], license: 'mit', downloads: 9, likes: 1, token: false, files: [{ path: 'look.safetensors', size: 9, sha256: '', kind: 'loras', split: false, here }] } }))
  await page.route('**/nyxdiffusion/hf/download', (route: Route) => {
    asked.push(route.request().postDataJSON())
    const no = refusal()
    return no ? route.fulfill({ status: 502, json: no }) : route.fulfill({ json: JOB })
  })
  await open(page)
  await goTo(page, 'Catalog')
  await page.getByRole('tab', { name: 'Hugging Face' }).click()
  await page.getByRole('option', { name: 'look', exact: true }).click()
  return asked
}
const side = (page: Page) => page.getByRole('complementary', { name: 'The model on Hugging Face' })

test('[MODEL-267] a download that wants a token opens the steps to it, and goes on by itself once it is given', async ({ page }) => {
  let given = ''
  await page.route('**/nyxdiffusion/hf/key', (route: Route) => {
    if (route.request().method() === 'POST') given = (route.request().postDataJSON() as { key: string }).key
    return route.fulfill({ json: { set: !!given, from: given ? 'file' : '', end: '' } })
  })
  const asked = await hub(page, () => (given ? null : { error: LOCKED, needs: { ...NEEDS, why: 'key' } }))
  await side(page).getByRole('button', { name: 'Download' }).click()
  const steps = window_(page)
  await expect(steps.getByRole('heading', { name: 'maker/look: a Hugging Face token is needed' })).toBeVisible()
  await expect(steps.getByRole('link', { name: 'The model’s page' })).toHaveAttribute('href', NEEDS.page)
  await expect(steps.getByRole('link', { name: 'Open the page of tokens' })).toHaveAttribute('href', 'https://huggingface.co/settings/tokens')
  await expect(steps).toContainText('“Create new token”, the type “Read”')
  await shot(page, 'key-window')
  // Closed: the refusal stays at the button, and nothing is asked again.
  await steps.getByRole('button', { name: 'Cancel' }).click()
  await expect(steps).toHaveCount(0)
  await expect(side(page).getByRole('alert')).toContainText('This model needs access')
  expect(asked).toHaveLength(1)
  await side(page).getByRole('button', { name: 'Download' }).click()
  await steps.getByLabel('Token').fill('hf_' + 'a1B2'.repeat(9))
  await steps.getByRole('button', { name: 'Save and download' }).click()
  await expect(steps).toHaveCount(0)
  await expect.poll(() => asked.length).toBe(3)
  await expect(side(page).getByRole('alert')).toHaveCount(0)
})

test('[MODEL-268] terms that are not accepted are another question; the failed row leads to the same window', async ({ page }) => {
  let accepted = false
  await page.route('**/nyxdiffusion/civitai/downloads', (route: Route) =>
    route.fulfill({ json: { jobs: [{ ...JOB, state: 'failed', error: 'Your token is set, but this account has no access to the model yet.', needs: { ...NEEDS, why: 'access' } }] } }))
  const asked = await hub(page, () => (accepted ? null : { error: 'Your token is set, but this account has no access to the model yet.', needs: { ...NEEDS, why: 'access' } }))
  await page.getByRole('button', { name: 'Downloads', exact: true }).click()
  // A button that is seen, not a line of grey words.
  const on = page.getByRole('button', { name: 'Get access and go on' })
  expect(await on.evaluate((one) => getComputedStyle(one).borderTopWidth)).toBe('1px')
  await shot(page, 'failed-row')
  await on.click()
  const steps = window_(page).filter({ hasText: 'its terms have to be accepted' })
  await expect(steps.getByRole('link', { name: 'The model’s page' })).toHaveAttribute('href', NEEDS.page)
  // Not accepted yet: the window stays and says so.
  await steps.getByRole('button', { name: 'Accepted, download' }).click()
  await expect.poll(() => asked.length).toBe(2)
  await expect(steps).toBeVisible()
  accepted = true
  await steps.getByRole('button', { name: 'Accepted, download' }).click()
  await expect(steps).toHaveCount(0)
  expect(asked).toHaveLength(3)
})

const shelf = async (page: Page) => {
  await goTo(page, 'Generate')
  await page.getByRole('navigation', { name: 'Style packs' }).getByRole('button', { name: /^LoRAs/ }).click()
}
const tile = (page: Page, name: string) => page.locator('main').getByRole('button', { name, exact: true })

test('[MODEL-269] the bin of a tile is in sight and deletes that model alone, with Undo, and chooses nothing', async ({ page }) => {
  await open(page)
  await shelf(page)
  await page.getByLabel(/^Find /).first().fill('binned')
  await expect(tile(page, 'binned_a')).toBeVisible()
  const bin = page.getByRole('button', { name: 'Delete binned_a' })
  await page.mouse.move(0, 0)
  await expect(bin).toBeVisible()
  expect(await bin.evaluate((one) => getComputedStyle(one).opacity)).toBe('1')
  await shot(page, 'shelf-bins')
  await bin.click()
  await expect(tile(page, 'binned_a')).toHaveCount(0)
  expect(fs.existsSync(lora('binned_a'))).toBe(false)
  expect(fs.existsSync(lora('binned_b'))).toBe(true)
  await expect(page.getByRole('complementary', { name: 'The chosen model' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(tile(page, 'binned_a')).toBeVisible()
})

test('[MODEL-270] Select picks several by a plain press, or all that are shown, and deletes them together', async ({ page }) => {
  await open(page)
  await shelf(page)
  // The button that folds the folders stands beside it, in a narrow window and in a wide one.
  const [fold, select] = [page.getByRole('button', { name: 'Fold all' }), page.getByRole('button', { name: 'Select', exact: true })]
  for (const width of [1000, 1600]) {
    await page.setViewportSize({ width, height: 950 })
    await expect.poll(async () => (await fold.boundingBox())!.y - (await select.boundingBox())!.y).toBe(0)
    await shot(page, `fold-${width}`)
  }
  await page.getByLabel(/^Find /).first().fill('binned')
  await expect(tile(page, 'binned_c')).toBeVisible()
  await page.getByRole('button', { name: 'Select', exact: true }).click()
  const bar = page.getByRole('group', { name: 'Selected models' })
  await expect(bar.getByRole('button', { name: 'Delete' })).toBeDisabled()
  await tile(page, 'binned_a').click()
  await expect(bar).toContainText('1 model')
  await expect(page.getByRole('button', { name: 'Delete binned_b' })).toHaveCount(0)
  await bar.getByRole('button', { name: 'All shown (3)' }).click()
  await expect(bar).toContainText('3 models')
  await shot(page, 'shelf-select')
  await tile(page, 'binned_c').click()
  await bar.getByRole('button', { name: 'Delete' }).click()
  await expect(tile(page, 'binned_b')).toHaveCount(0)
  await expect(tile(page, 'binned_c')).toBeVisible()
  await expect(bar).toHaveCount(0)
  expect([fs.existsSync(lora('binned_a')), fs.existsSync(lora('binned_c'))]).toEqual([false, true])
})

test('[MODEL-271] a model that is here is deleted from its card in the Catalog', async ({ page }) => {
  const path = join(fs.realpathSync.native(join(MODELS, 'loras')), 'binned_a.safetensors')
  await hub(page, () => null, path)
  await expect(side(page)).toContainText('already here')
  await shot(page, 'catalog-delete')
  await side(page).getByRole('button', { name: 'Delete binned_a' }).click()
  await expect(page.getByText('Deleted: binned a. It is in the Recycle Bin.')).toBeVisible()
  expect(fs.existsSync(lora('binned_a'))).toBe(false)
})

test('[MODEL-275] work that uses the model is named, and cancelled with the deletion on a word', async ({ page }) => {
  let cancelled = 0
  const asked: unknown[] = []
  await page.route('**/nyxdiffusion/models/delete', (route: Route) => {
    asked.push(route.request().postDataJSON())
    return cancelled ? route.fallback() : route.fulfill({ json: { ask: { jobs: ['j9'] } } })
  })
  await page.route('**/nyxdiffusion/jobs/cancel', (route: Route) => {
    cancelled += 1
    return route.fulfill({ json: { cancelled: true } })
  })
  await open(page)
  await shelf(page)
  await page.getByLabel(/^Find /).first().fill('binned')
  await page.getByRole('button', { name: 'Delete binned_a' }).click()
  const question = page.getByRole('alertdialog')
  await expect(question).toContainText('The work in progress uses it')
  await shot(page, 'delete-in-work')
  await question.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(question).toHaveCount(0)
  expect([cancelled, fs.existsSync(lora('binned_a'))]).toEqual([0, true])
  await page.getByRole('button', { name: 'Delete binned_a' }).click()
  await question.getByRole('button', { name: 'Cancel the work and delete' }).click()
  // The file first: behind the open question no tile is found by its role, deleted or not.
  await expect.poll(() => fs.existsSync(lora('binned_a'))).toBe(false)
  await expect(question).toHaveCount(0)
  await expect(tile(page, 'binned_a')).toHaveCount(0)
  expect([cancelled, fs.existsSync(lora('binned_a')), asked.length]).toEqual([1, false, 3])
})

test('[MODEL-276] a VAE that was downloaded, which the shelf does not show, is deleted from its row of the downloads', async ({ page }) => {
  const vae = join(MODELS, 'vae', 'binned_vae.safetensors')
  put(vae)
  const path = join(fs.realpathSync.native(join(MODELS, 'vae')), 'binned_vae.safetensors')
  await page.route('**/nyxdiffusion/civitai/downloads', (route: Route) =>
    route.fulfill({ json: { jobs: [{ ...JOB, name: 'Good VAE', state: 'done', kind: 'vae', file: 'binned_vae.safetensors', path, here: fs.existsSync(vae) }] } }))
  await open(page)
  await goTo(page, 'Catalog')
  await page.getByRole('tab', { name: 'Downloads' }).click()
  const bin = page.getByRole('button', { name: 'Delete binned_vae' })
  await expect(bin).toBeVisible()
  await shot(page, 'downloads-delete')
  await bin.click()
  await expect(page.getByText(/Deleted: binned vae/)).toBeVisible()
  await expect(bin).toHaveCount(0)
  expect(fs.existsSync(vae)).toBe(false)
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(bin).toBeVisible()
  expect(fs.existsSync(vae)).toBe(true)
  fs.rmSync(vae)
})
