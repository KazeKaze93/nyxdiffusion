import fs from 'node:fs'
import { dirname, join, resolve } from 'node:path'

import { expect, test, type Page, type Route } from '@playwright/test'

import { chooseFolder, goTo, inApp, open, results, settled, sheets } from './helpers'

// The files of models: one that comes or goes while the program is open, deleting from the shelf,
// the folders they are read from, and what of the sites' models does not run here.

const PORT = process.env.NYXD_E2E_PORT ?? '7871'
const RUN = process.env.NYXD_E2E_RUN ?? resolve('e2e', PORT === '7871' ? '.run' : `.run-${PORT}`)
const MODELS = join(RUN, 'models')
/** The folder in the place of the Recycle Bin (serve.mjs). A file there instead: this disk has no bin. */
const BIN = join(RUN, 'bin')
/** A file with a safetensors header and nothing after it. */
const put = (path: string, tensors: string[]) => {
  const header = Buffer.from(JSON.stringify(Object.fromEntries(tensors.map((name) => [name, { dtype: 'F16', shape: [1], data_offsets: [0, 0] }]))))
  const length = Buffer.alloc(8)
  length.writeBigUInt64LE(BigInt(header.length))
  fs.mkdirSync(dirname(path), { recursive: true })
  fs.writeFileSync(path, Buffer.concat([length, header]))
}
const LORA = ['lora_te2_text_model_encoder_layers_0_mlp_fc1.alpha']
const lora = (name: string) => join(MODELS, 'loras', `${name}.safetensors`)
/** As the system names it. */
const whole = (name: string) => join(fs.realpathSync.native(join(MODELS, 'loras')), `${name}.safetensors`)
const mine = ['gone_a', 'gone_b', 'gone_c', 'came_later']

const tile = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const tick = (page: Page, name: string) => page.getByRole('checkbox', { name: `Select ${name}` })
const detail = (page: Page) => page.getByRole('complementary', { name: 'The chosen model' })
const bar = (page: Page) => page.getByRole('group', { name: 'Selected models' })
const ask = (page: Page) => page.getByRole('alertdialog')
const panel = (page: Page) => page.locator('aside:not([aria-label="The chosen model"])').first()
const shelf = async (page: Page, kind = 'LoRAs') => {
  await goTo(page, 'Generate')
  await page.getByRole('navigation', { name: 'Style packs' }).getByRole('button', { name: new RegExp(`^${kind}`) }).click()
}
const focused = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event('focus')))

test.beforeEach(() => {
  mine.slice(0, 3).forEach((name) => put(lora(name), LORA))
  fs.rmSync(BIN, { recursive: true, force: true })
  fs.writeFileSync(BIN, '')
})
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' })
  fs.rmSync(BIN, { recursive: true, force: true })
  for (const name of mine) for (const end of ['safetensors', 'json', 'png']) fs.rmSync(join(MODELS, 'loras', `${name}.${end}`), { force: true })
})

test('[MODEL-075] a model copied into its folder while the program is open is on the shelf when one comes back to it', async ({ page }) => {
  await open(page)
  await shelf(page)
  await expect(tile(page, 'gone_a')).toBeVisible()
  await expect(tile(page, 'came_later')).toHaveCount(0)
  put(lora('came_later'), LORA)
  await expect(async () => {
    await focused(page)
    await expect(tile(page, 'came_later')).toBeVisible({ timeout: 1000 })
  }).toPass({ timeout: 20000 })
  // And one taken away by another program leaves it.
  fs.rmSync(lora('came_later'))
  await expect(async () => {
    await focused(page)
    await expect(tile(page, 'came_later')).toHaveCount(0, { timeout: 1000 })
  }).toPass({ timeout: 20000 })
})

test('[MODEL-098] a model that came and went between two looks at the folders does not stay on the shelf', async ({ page }) => {
  // The look never meets the file: only the list of the shelf was read while it was there.
  await page.route('**/nyxdiffusion/models/rev', (route) => route.fulfill({ json: { rev: 'the same' } }))
  const search = page.getByLabel(/^Find /).first()
  for (const searched of [false, true]) {
    await open(page)
    await shelf(page)
    await expect(tile(page, 'gone_a')).toBeVisible()
    put(lora('came_later'), LORA)
    if (searched) await search.fill('came')
    else {
      for (const kind of [/^Embeddings/, /^LoRAs/]) await page.getByRole('navigation', { name: 'Style packs' }).getByRole('button', { name: kind }).click()
    }
    await expect(tile(page, 'came_later')).toBeVisible()
    fs.rmSync(lora('came_later'))
    await expect(async () => {
      await focused(page)
      await expect(tile(page, 'came_later')).toHaveCount(0, { timeout: 1000 })
    }).toPass({ timeout: 15000 })
  }
})

test('[MODEL-087] a new LoRA and a new checkpoint are known to the chip of the prompt and to the list of models too, with no reload', async ({ page }) => {
  const late = join(MODELS, 'checkpoints', 'came_later_too.safetensors')
  // The stand-in engine always lists its own two checkpoints; a real one lists the folder.
  await page.route('**/nyxdiffusion/options*', async (route: Route) => {
    const response = await route.fetch()
    const options = await response.json()
    if (fs.existsSync(late)) options.models.push('came_later_too.safetensors')
    await route.fulfill({ response, json: options })
  })
  try {
    await open(page)
    await goTo(page, 'Generate')
    const words = page.getByLabel('Prompt', { exact: true })
    await words.fill('a coat, <lora:came_later:0.6>')
    await words.blur()
    const chip = page.getByRole('button', { name: /^came_later 0\.60/ })
    await expect(chip).toHaveAttribute('title', /^Not in the engine's LoRA folders/)
    put(lora('came_later'), LORA)
    put(late, ['conditioner.embedders.1.model.ln_final.weight', 'model.diffusion_model.out.0.weight'])
    // The shelf is opened at once: a look so soon after the start is put off, not lost.
    await shelf(page)
    await expect(tile(page, 'came_later')).toBeVisible()
    await expect(chip).toHaveAttribute('title', /^Weight and trigger words/, { timeout: 15000 })
    await page.locator('header').getByText('fake-a.safetensors').click()
    await expect(page.getByText(/came.later.too/).first()).toBeVisible()
  } finally {
    fs.rmSync(late, { force: true })
  }
})

test('[MODEL-076] a model is deleted from its details, with what lies beside it, and Undo brings it back', async ({ page }) => {
  // The bin of this computer is not touched by the tests: a folder stands for it.
  const aside = `${lora('gone_a')}.aside`
  const sent: unknown[] = []
  await page.route('**/nyxdiffusion/models/delete', (route: Route) => {
    sent.push(route.request().postDataJSON())
    fs.renameSync(lora('gone_a'), aside)
    return route.fulfill({ json: { deleted: ['gone_a.safetensors'], left: [], binned: true, undo: 'u1' } })
  })
  await page.route('**/nyxdiffusion/models/restore', (route: Route) => {
    sent.push(route.request().postDataJSON())
    fs.renameSync(aside, lora('gone_a'))
    return route.fulfill({ json: { restored: 1 } })
  })
  await open(page)
  await shelf(page)
  await tile(page, 'gone_a').click()
  await detail(page).getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(page.getByText('Deleted: gone a. It is in the Recycle Bin.')).toBeVisible()
  await expect(tile(page, 'gone_a')).toHaveCount(0)
  await expect(detail(page)).toHaveCount(0)
  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(tile(page, 'gone_a')).toBeVisible()
  // The tile's own file is told whole: another of its name is never taken for it.
  expect(sent).toEqual([{ kind: 'loras', files: ['gone_a.safetensors'], paths: { 'gone_a.safetensors': whole('gone_a') }, sure: false, forever: false }, { undo: 'u1' }])
})

test('[MODEL-077] where no bin takes it nothing is lost without a question of its own, and Cancel keeps it', async ({ page }) => {
  fs.writeFileSync(join(MODELS, 'loras', 'gone_a.json'), '{"activation text": "gone"}')
  await open(page)
  await shelf(page)
  await tile(page, 'gone_a').click()
  await detail(page).getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(ask(page)).toContainText('Delete permanently?')
  await expect(ask(page)).toContainText('cannot be brought back')
  await ask(page).getByRole('button', { name: 'Cancel' }).click()
  expect(fs.existsSync(lora('gone_a'))).toBe(true)
  await expect(tile(page, 'gone_a')).toBeVisible()
  await detail(page).getByRole('button', { name: 'Delete', exact: true }).click()
  await ask(page).getByRole('button', { name: 'Delete permanently' }).click()
  await expect(tile(page, 'gone_a')).toHaveCount(0)
  await expect(page.getByText('Deleted: gone a.', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toHaveCount(0)
  expect(fs.existsSync(lora('gone_a'))).toBe(false)
  expect(fs.existsSync(join(MODELS, 'loras', 'gone_a.json'))).toBe(false)
  expect(fs.existsSync(lora('gone_b'))).toBe(true)
})

test('[MODEL-078] several are ticked and deleted together; Escape clears them; the keys go on to the next one', async ({ page }) => {
  await open(page)
  await shelf(page)
  await tile(page, 'gone_a').click({ modifiers: ['Control'] })
  await expect(detail(page)).toHaveCount(0) // ticked, not opened
  await expect(bar(page)).toContainText('1 model')
  await tile(page, 'gone_c').click({ modifiers: ['Shift'] })
  await expect(bar(page)).toContainText('3 models')
  await page.keyboard.press('Escape')
  await expect(bar(page)).toHaveCount(0)
  await tick(page, 'gone_a').click()
  await tick(page, 'gone_b').click()
  await expect(tick(page, 'gone_c')).not.toBeChecked()
  await bar(page).getByRole('button', { name: 'Delete' }).click()
  await ask(page).getByRole('button', { name: 'Delete permanently' }).click()
  await expect(tile(page, 'gone_a')).toHaveCount(0)
  await expect(tile(page, 'gone_b')).toHaveCount(0)
  await expect(tile(page, 'gone_c')).toBeVisible()
  await expect(bar(page)).toHaveCount(0)
  // The Delete key, on the one the keys stand on.
  await tile(page, 'gone_c').focus()
  await page.keyboard.press('Delete')
  await ask(page).getByRole('button', { name: 'Delete permanently' }).click()
  await expect(tile(page, 'gone_c')).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest('[data-model-file]'))).toBe(true)
})

test('[MODEL-255] Delete pressed while the folders are read after the deletion before is not lost, and a file is asked about once', async ({ page }) => {
  await open(page)
  await shelf(page)
  await expect(tile(page, 'gone_a')).toBeVisible()
  const sent: string[][] = []
  page.on('request', (one) => one.url().endsWith('/models/delete') && sent.push((one.postDataJSON() as { files: string[] }).files))
  let read: () => void = () => undefined
  const slow = new Promise<void>((done) => (read = done))
  await tile(page, 'gone_a').focus()
  await page.keyboard.press('Delete')
  await ask(page).getByRole('button', { name: 'Delete permanently' }).waitFor()
  let asked = 0
  await page.route('**/nyxdiffusion/models/rev', async (route) => {
    asked += 1
    await slow
    await route.continue()
  })
  await ask(page).getByRole('button', { name: 'Delete permanently' }).click()
  await expect(ask(page)).toHaveCount(0)
  await expect.poll(() => asked).toBeGreaterThan(0)
  await tile(page, 'gone_c').focus()
  await page.keyboard.press('Delete')
  await page.keyboard.press('Delete')
  read()
  await expect(ask(page)).toContainText('gone_c')
  await ask(page).getByRole('button', { name: 'Delete permanently' }).click()
  await expect(tile(page, 'gone_c')).toHaveCount(0)
  await expect(tile(page, 'gone_b')).toBeVisible()
  await page.waitForTimeout(300)
  await expect(ask(page)).toHaveCount(0)
  expect(sent.length, 'each asked first, then deleted').toBe(4)
})

test('[MODEL-079] a loaded model and a folder of another program are asked about first; what is held stays and is named', async ({ page }) => {
  const sent: { sure: boolean }[] = []
  await page.route('**/nyxdiffusion/models/delete', (route: Route) => {
    const body = route.request().postDataJSON() as { sure: boolean }
    sent.push(body)
    return route.fulfill({ json: body.sure ? { deleted: [], left: ['gone_a.safetensors'], binned: true, undo: '' } : { ask: { loaded: ['gone_a'], folders: ['E:\\ComfyUI\\models\\loras'] } } })
  })
  await open(page)
  await shelf(page)
  await tile(page, 'gone_a').click()
  await detail(page).getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(ask(page)).toContainText('It is loaded now: gone_a.')
  await expect(ask(page)).toContainText('E:\\ComfyUI\\models\\loras')
  await expect(ask(page)).toContainText('from any other program that uses them')
  await ask(page).getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(page.getByText('Another program holds these, they stay: gone_a.safetensors.')).toBeVisible()
  await expect(tile(page, 'gone_a')).toBeVisible()
  expect(sent.map((one) => one.sure)).toEqual([false, true])
})

test('[MODEL-080] Show in folder asks for the file of the chosen model', async ({ page }) => {
  let shown: unknown
  await page.route('**/nyxdiffusion/models/reveal', (route: Route) => {
    shown = route.request().postDataJSON()
    return route.fulfill({ json: {} })
  })
  await open(page)
  await shelf(page)
  await tile(page, 'gone_b').click()
  await detail(page).getByRole('button', { name: 'Show in folder' }).click()
  await expect.poll(() => shown).toEqual({ kind: 'loras', file: 'gone_b.safetensors', path: whole('gone_b') })
})

test('[MODEL-081] a folder of models is found by the search of Settings, added and taken off; its files stay', async ({ page }) => {
  const theirs = join(MODELS, '..', 'their-comfy')
  put(join(theirs, 'models', 'loras', 'their_look.safetensors'), LORA)
  await open(page)
  await inApp(page, theirs)
  await goTo(page, 'Settings')
  await page.getByRole('searchbox').first().fill('ComfyUI')
  await expect(page.getByRole('button', { name: /More folders/ }).first()).toBeVisible()
  await page.getByRole('searchbox').first().fill('')
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Model folders' }).click()
  const more = page.getByRole('region', { name: 'More folders' })
  await chooseFolder(page, page.getByRole('group', { name: 'Add a folder of models' }), theirs)
  await expect(more).toContainText('ComfyUI')
  await expect(more).toContainText('LoRAs: 1')
  await more.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(more.getByRole('status')).toContainText('1 model in it.')
  await expect(more.getByRole('list', { name: 'Added folders' })).toContainText('their-comfy')
  // The stand-in engine reads one folder only; that a real one lists them: tests/test_shelf_rust.py.
  await more.getByRole('button', { name: /^Take off/ }).click()
  await expect(more.getByRole('list', { name: 'Added folders' })).toHaveCount(0)
  expect(fs.existsSync(join(theirs, 'models', 'loras', 'their_look.safetensors'))).toBe(true)
})

test('[MODEL-082] the main folder is shown, and Change opens the settings of the start', async ({ page }) => {
  await page.route('**/nyxdiffusion/models/folders', (route: Route) => route.fulfill({ json: { folder: 'D:\\Models', added: [{ folder: 'F:\\away', there: false, kinds: [] }, { folder: 'E:\\ComfyUI', there: true, kinds: [{ kind: 'loras', models: 4 }], hidden: 2 }] } }))
  await open(page)
  await inApp(page)
  await goTo(page, 'Settings')
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Model folders' }).click()
  const main = page.getByRole('region', { name: 'Main folder of models' })
  await expect(main).toContainText('D:\\Models')
  await expect(page.getByRole('list', { name: 'Added folders' })).toContainText('Not there now. Its models come back when the disk is connected.')
  await expect(page.getByRole('list', { name: 'Added folders' })).toContainText('2 models are left out: a folder read before has the same names.')
  await main.getByRole('button', { name: 'Change…' }).click()
  expect(await page.evaluate(() => (window as unknown as { nyxAsked: unknown[][] }).nyxAsked.map(([command]) => command))).toContain('open_setup')
})

const GB = 1024 ** 3
const HUB = { downloads: 9, likes: 1, pipeline: 'text-to-image', tags: [], gated: false, updated: '' }
/** The Catalog on Hugging Face with one model of these files. */
async function hub(page: Page, id: string, files: [string, number, string][]) {
  const made = files.map(([path, size, kind]) => ({ path, size: size * GB, sha256: '', kind, split: false }))
  await page.route('**/nyxdiffusion/hf/search?*', (route: Route) => route.fulfill({ json: { models: [{ ...HUB, id }], next: null } }))
  await page.route('**/nyxdiffusion/hf/model?*', (route: Route) => route.fulfill({ json: { ...HUB, id, rev: 'a'.repeat(40), license: 'mit', token: false, memory: 12 * GB, files: made } }))
  await open(page)
  await goTo(page, 'Catalog')
  await page.getByRole('tab', { name: 'Hugging Face' }).click()
  await page.getByRole('option').first().click()
  return page.getByRole('complementary', { name: 'The model on Hugging Face' })
}

test('[MODEL-227] Hugging Face: of many models none is advised, switches and rows of Downloads are told apart by the file', async ({ page }) => {
  const job = (file: string) => ({ id: file, state: 'running', source: 'huggingface', name: 'Comfy-Org/SeedVR2', model: 'Comfy-Org/SeedVR2', version: null, kind: 'diffusion_models', file, size: 100, received: 10, speed: 1, error: '' })
  await page.route('**/nyxdiffusion/civitai/downloads', async (route: Route) => {
    const body = await (await route.fetch()).json()
    await route.fulfill({ json: { ...body, jobs: [job('seedvr2_3b_fp16.safetensors'), job('seedvr2_7b_fp16.safetensors')] } })
  })
  const kinds = ['3b', '3b_sharp', '7b', '7b_sharp'].flatMap((name): [string, number, string][] => [[`seedvr2_${name}_fp16.safetensors`, 6, 'diffusion_models'], [`seedvr2_${name}_fp8.safetensors`, 3, 'diffusion_models']])
  const side = await hub(page, 'Comfy-Org/SeedVR2', [...kinds, ['one_vae.safetensors', 0.5, 'vae'], ['other_vae.safetensors', 0.5, 'vae']])
  await expect(side.getByRole('region', { name: 'Model files' }).getByRole('listitem')).toHaveCount(8)
  await expect(side.getByText(/^Take this one/)).toHaveCount(0)
  await expect(side.getByRole('switch', { name: 'one_vae: comes with it' })).toBeVisible()
  await expect(side.getByRole('switch', { name: 'other_vae: comes with it' })).toBeVisible()
  await page.getByRole('button', { name: /^Downloads/ }).first().click()
  const rows = page.getByRole('list', { name: 'Downloads' }).getByRole('listitem')
  await expect(rows.filter({ hasText: 'seedvr2_3b_fp16.safetensors' })).toHaveCount(1)
  await expect(rows.filter({ hasText: 'seedvr2_7b_fp16.safetensors' })).toHaveCount(1)
})

test('[MODEL-083] Hugging Face: a family that is not put together says so in the place of Fits, and can still be downloaded', async ({ page }) => {
  const side = await hub(page, 'black-forest-labs/FLUX.2-dev', [['flux2-dev.safetensors', 6, 'diffusion_models']])
  await expect(side.getByRole('note')).toContainText('NyxDiffusion does not run FLUX.2 dev models yet. The file can still be downloaded.')
  await expect(side.getByText('Does not run here', { exact: true })).toBeVisible()
  await expect(side.getByText('Take this one')).toHaveCount(0)
  await expect(side.getByText('Fits', { exact: true })).toHaveCount(0)
  await expect(side.getByRole('button', { name: /Download/ }).first()).toBeEnabled()
})

test('[MODEL-084] Hugging Face: a family that runs names the parts the repository lacks', async ({ page }) => {
  const side = await hub(page, 'Tongyi-MAI/Z-Image-Turbo', [['diffusion_models/z_image_turbo.safetensors', 6, 'diffusion_models'], ['vae/ae.safetensors', 0.3, 'vae']])
  await expect(side).toContainText('It needs parts that are not in this repository, if you do not have them yet: Text encoder qwen_3_4b.')
  await expect(side.getByText(/not run here/)).toHaveCount(0)
})

test('[MODEL-084] Hugging Face: a family only ComfyUI knows is named as not tried, and what it needs is said', async ({ page }) => {
  const side = await hub(page, 'someone/Lumina-2', [['lumina-2.safetensors', 6, 'diffusion_models']])
  await expect(side.getByText('Not tried here', { exact: true })).toBeVisible()
  await expect(side.getByRole('note')).toContainText('NyxDiffusion was not tried with Lumina models. ComfyUI knows them')
})

for (const [name, kind, why] of [['flux1-dev-fp8', 'checkpoints', ''], ['flux1-fill-dev', 'diffusion_models', 'FLUX.1 Fill, Canny, Depth and Redux'], ['flux1-dev-bnb-nf4-v2', 'checkpoints', 'FLUX.1 NF4']])
  test(`[MODEL-147] Hugging Face: ${name} ${why ? 'is named as what does not run' : 'runs, with its parts inside too'}`, async ({ page }) => {
    const side = await hub(page, `someone/${name}`, [[`${name}.safetensors`, 6, kind]])
    if (why) await expect(side.getByRole('note')).toContainText(`NyxDiffusion does not run ${why} models yet.`)
    else {
      await expect(side.getByRole('button', { name: /Download/ }).first()).toBeEnabled()
      await expect(side.getByText(/not run here/)).toHaveCount(0)
    }
  })

test('[MODEL-085] Civitai: the tile and the page of a family that does not run say so; a known one names its parts', async ({ page }) => {
  const item = (id: number, name: string, baseModel: string) => ({ id, name, type: 'Checkpoint', kind: 'diffusion_models', nsfw: false, creator: 'maker', tags: [], baseModel, picture: '', stats: { downloadCount: 1, thumbsUpCount: 1 }, latest: id * 10 })
  const items = [item(1, 'Far One', 'Flux.2 D'), item(2, 'Near One', 'ZImageTurbo'), { ...item(3, 'Plain One', 'Illustrious'), kind: 'checkpoints' }]
  await page.route('**/nyxdiffusion/civitai/search?*', (route: Route) => route.fulfill({ json: { items, next: null } }))
  await page.route('**/nyxdiffusion/civitai/enums', (route: Route) => route.fulfill({ json: { types: ['Checkpoint', 'LORA'], bases: [] } }))
  await page.route('**/nyxdiffusion/civitai/model?*', (route: Route) => {
    const one = items.find(({ id }) => String(id) === new URL(route.request().url()).searchParams.get('id')) ?? items[0]
    const version = { id: one.id * 10, model: one.id, name: 'v1', baseModel: one.baseModel, triggers: [], description: '', kind: one.kind, modelName: one.name, modelDescription: '', files: [{ id: 5, name: 'a.safetensors', size: GB, type: 'Model', format: 'SafeTensor', sha256: '', primary: true, url: '', safe: true }], pictures: [] }
    return route.fulfill({ json: { ...one, description: '', versions: [version] } })
  })
  await open(page)
  await goTo(page, 'Catalog')
  await page.getByRole('tab', { name: 'Civitai' }).click()
  const found = (name: string) => page.getByRole('option', { name: new RegExp(name) })
  await expect(found('Far One')).toContainText('Does not run here')
  await expect(found('Near One')).not.toContainText('run here')
  await expect(found('Plain One')).not.toContainText('run here')
  const side = page.getByRole('complementary').last()
  await found('Far One').click()
  await expect(side.getByRole('note')).toContainText('NyxDiffusion does not run FLUX.2 dev models yet.')
  await found('Near One').click()
  await expect(side).toContainText('It is made of parts and needs these too, if you do not have them yet: Text encoder qwen_3_4b, VAE ae.')
  await expect(side.getByRole('note')).toHaveCount(0)
})

test('[MODEL-086] a download that went to another folder says where, and one that will not run is named', async ({ page }) => {
  const job = { id: 'd1', source: 'huggingface', state: 'done', error: '', version: 0, model: 'maker/look', name: 'look', file: 'look.safetensors', kind: 'diffusion_models', folder: 'D:/m/diffusion_models', size: 10, done: 10, path: 'D:/m/diffusion_models/look.safetensors' }
  await page.route('**/nyxdiffusion/civitai/downloads', (route: Route) => route.fulfill({ json: { jobs: [{ ...job, takenFor: 'checkpoints', unfit: 'FLUX.1' }, { ...job, id: 'd2', file: 'fine.safetensors' }] } }))
  await open(page)
  await goTo(page, 'Catalog')
  await page.getByRole('tab', { name: /^Downloads/ }).click()
  const list = page.getByRole('list', { name: 'Downloads' })
  await expect(list.getByText('Its file shows it is of another kind, so it went to:')).toHaveCount(1)
  await expect(list.getByText('It does not run here: FLUX.1 models are not supported yet.')).toHaveCount(1)
})

test('[MODEL-107] the second of two LoRAs with one file name is the one that is used', async ({ page, request }) => {
  put(lora('twin_a/twin'), LORA)
  put(lora('twin_b/twin'), LORA)
  try {
    await open(page)
    await shelf(page)
    // The first keeps the short name, as in words written before; the other is called by its folder.
    await expect(tile(page, 'twin')).toHaveCount(1)
    await tile(page, 'twin_b/twin').click()
    await expect(detail(page)).toContainText('twin_b')
    await page.getByRole('button', { name: 'Use it' }).click()
    await expect(panel(page).getByRole('button', { name: /^twin_b\/twin .*: its weight and trigger words/ })).toBeVisible()
    const words = panel(page).getByLabel('Prompt', { exact: true })
    await words.fill(`a mill, ${await words.inputValue()}`)
    const sending = page.waitForRequest((asking) => asking.url().endsWith('/nyxdiffusion/sheet') && asking.method() === 'POST')
    const answered = page.waitForResponse((answer) => answer.url().endsWith('/nyxdiffusion/sheet'))
    await panel(page).getByRole('button', { name: /^Generate/ }).click()
    expect(((await sending).postDataJSON() as { request: { prompt: string } }).request.prompt).toContain('<lora:twin_b/twin:')
    expect((await answered).status()).toBe(200)
    await settled(request)
    // Used again from the picture it is the same one, and it is said to be here.
    const [sheet] = await sheets(request)
    expect(JSON.stringify(sheet)).toContain('<lora:twin_b/twin:')
    await words.fill('')
    await words.blur()
    await expect(panel(page).getByRole('button', { name: /^twin/ })).toHaveCount(0)
    await results(page)
    await page.locator(`section[data-sheet="${sheet.id}"]`).getByRole('button', { name: /^Batch: / }).click()
    await page.getByRole('menuitem', { name: 'Use its prompt and settings' }).click()
    const chip = panel(page).getByRole('button', { name: /^twin_b\/twin .*: its weight and trigger words/ })
    await expect(chip).toHaveAttribute('title', /^Weight and trigger words/)
    await expect(words).toHaveValue(/<lora:twin_b\/twin:/)
  } finally {
    for (const folder of ['twin_a', 'twin_b']) fs.rmSync(join(MODELS, 'loras', folder), { recursive: true, force: true })
  }
})
