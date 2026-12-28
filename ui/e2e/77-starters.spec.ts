import { expect, test, type Page, type Route } from '@playwright/test'

import { goTo, open, station } from './helpers'

// A first start with no model: a few ready ones are offered in the middle of Generate, each by one
// button, until one of them can run. The server's side is played (its own: tests/test_kits_rust.py).
const GB = 1024 ** 3
type File = { name: string; size: number; here: boolean; folder: string; path: string; page: string }
const file = (name: string, size: number): File => ({ name, size, here: false, folder: 'D:\\models', path: '', page: `https://huggingface.co/a/b/blob/0/${name}` })

class Start {
  models: string[] = []
  jobs: Record<string, unknown>[] = []
  asked: string[] = []
  refusal = ''
  shared = file('encoder.safetensors', 5 * GB)
  sets = [
    { id: 'colour', name: 'DDColor', license: 'MIT', files: [file('colour.pth', GB)] },
    { id: 'edit', name: 'FLUX.2 klein 4B', license: 'Apache-2.0', files: [this.shared, file('klein.safetensors', 7 * GB)] },
    { id: 'anime', name: 'Animagine XL 4.0', license: 'OpenRAIL++', files: [file('anime.safetensors', 6 * GB)] },
    { id: 'photo', name: 'Z-Image Turbo', license: 'Apache-2.0', files: [this.shared, file('zimage.safetensors', 6 * GB)] },
    { id: 'krea', name: 'Krea 2 Turbo', license: 'Krea 2 Community License', files: [file('krea2.safetensors', 13 * GB)] },
    { id: 'light', name: 'DreamShaper 8', license: 'other', files: [file('dream.safetensors', 2 * GB)] },
  ]

  file(name: string) {
    return this.sets.flatMap((set) => set.files).find((one) => one.name === name)!
  }

  /** A file came: on disk, its download done, and a model where it is one. */
  come(name: string, model = '') {
    this.file(name).here = true
    for (const job of this.jobs) if (job.file === name) Object.assign(job, { state: 'done', done: job.size })
    if (model) this.models.push(model)
  }

  async play(page: Page) {
    const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, json: body })
    await page.route('**/nyxdiffusion/kits', (route) =>
      json(route, {
        kits: this.sets.map((set) => {
          const missing = set.files.filter((one) => !one.here).reduce((sum, one) => sum + one.size, 0)
          return { ...set, size: set.files.reduce((sum, one) => sum + one.size, 0), missing, ready: !missing }
        }),
      }))
    await page.route('**/nyxdiffusion/civitai/downloads', (route) => json(route, { jobs: this.jobs }))
    await page.route('**/nyxdiffusion/kits/install', (route) => {
      const { id } = route.request().postDataJSON() as { id: string }
      this.asked.push(id)
      if (this.refusal) return json(route, { error: this.refusal }, 400)
      const set = this.sets.find((one) => one.id === id)!
      const made = set.files.filter((one) => !one.here).map((one, index) => ({
        id: `${id}-${this.jobs.length + index}`, state: 'running', error: '', version: null, model: 'a/b', name: set.name, file: one.name, kind: 'kit', kit: id,
        folder: one.folder, size: one.size, done: 0, path: '', source: 'huggingface', remote: one.name,
      }))
      this.jobs.push(...made)
      return json(route, { jobs: made })
    })
    await page.route('**/nyxdiffusion/options', async (route) => {
      const answer = await route.fetch()
      await route.fulfill({ response: answer, json: { ...(await answer.json()), models: this.models, model: this.models[0] ?? '' } })
    })
  }
}

const offer = (page: Page) => page.getByRole('region', { name: 'Choose a model to start with' })
const card = (page: Page, id: string) => offer(page).locator(`[data-starter="${id}"]`)
const start = async (page: Page, state: Start) => {
  await state.play(page)
  await open(page)
  await goTo(page, 'Generate')
}
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

test('no model: five are offered with a picture, the size and the licence; one that came ends it', async ({ page }) => {
  const state = new Start()
  await start(page, state)
  await expect(offer(page).locator('[data-starter]')).toHaveCount(5)
  await expect(card(page, 'anime')).toContainText('Animagine XL 4.0 · 1 file · 6.0 GB · licence OpenRAIL++')
  await expect(card(page, 'edit')).toContainText('Fast, and edits pictures')
  await expect(card(page, 'light').getByRole('link', { name: 'licence on its page' })).toHaveAttribute('href', /dream\.safetensors$/)
  for (const picture of await offer(page).locator('img').all()) {
    await expect.poll(() => picture.evaluate((one) => (one as unknown as { naturalWidth: number }).naturalWidth)).toBeGreaterThan(300)
  }
  // The files by hand are for Settings.
  await expect(offer(page).getByRole('button', { name: /Open folder|Install by hand/ })).toHaveCount(0)
  await card(page, 'anime').getByRole('button', { name: 'Download and install · 6.0 GB' }).click()
  await expect(card(page, 'anime').getByRole('progressbar')).toBeVisible()
  expect(state.asked).toEqual(['anime'])
  // The shelf of checkpoints and its count are read anew.
  const shelf = page.waitForRequest((asked) => asked.url().includes('/nyxdiffusion/models?') && asked.url().includes('checkpoints'))
  state.come('anime.safetensors', 'anime.safetensors')
  await expect(offer(page)).toHaveCount(0)
  await shelf
})

test('a model whose encoder is still coming does not end the offer, also after a reload', async ({ page }) => {
  const state = new Start()
  await start(page, state)
  await card(page, 'photo').getByRole('button', { name: /^Download/ }).click()
  state.come('zimage.safetensors', 'sub\\zimage.safetensors')
  await expect(card(page, 'photo').getByRole('progressbar')).toHaveAttribute('aria-valuenow', '54')
  await page.reload()
  await expect(card(page, 'photo').getByRole('progressbar')).toHaveAttribute('aria-valuenow', '54')
  Object.assign(state.jobs[0], { state: 'failed', error: 'The disk is full.' })
  await expect(card(page, 'photo').getByRole('alert')).toHaveText('The disk is full.')
  await card(page, 'photo').getByRole('button', { name: 'Try again' }).click()
  await expect(card(page, 'photo').getByRole('progressbar')).toBeVisible()
  state.come('encoder.safetensors')
  await expect(offer(page)).toHaveCount(0)
})

test('one with a model of their own is offered nothing, whatever is on its way', async ({ page }) => {
  const state = new Start()
  state.models = ['mine.safetensors']
  state.jobs = [{ id: 'photo-0', state: 'running', error: '', version: null, model: 'a/b', name: 'Z-Image Turbo', file: 'zimage.safetensors', kind: 'kit', kit: 'photo', folder: 'D:\\models', size: GB, done: 0, path: '', source: 'huggingface', remote: '' }]
  const read = page.waitForResponse('**/nyxdiffusion/kits')
  await start(page, state)
  await read
  await expect(page.getByRole('searchbox', { name: 'Find a style' })).toBeVisible()
  await expect(offer(page)).toHaveCount(0)
})

test('a refusal is said on its card; Catalog is one click away', async ({ page }) => {
  const state = new Start()
  state.refusal = 'The engine has no folder for anime.safetensors.'
  await start(page, state)
  await card(page, 'anime').getByRole('button', { name: /^Download/ }).click()
  await expect(card(page, 'anime').getByRole('alert')).toHaveText(state.refusal)
  await expect(card(page, 'light').getByRole('alert')).toHaveCount(0)
  await offer(page).getByRole('button', { name: 'Find it in Catalog' }).click()
  await expect(station(page, 'Catalog')).toHaveAttribute('aria-current', /.+/)
  await expect(page.getByRole('tab', { name: 'Where to start' })).toHaveAttribute('aria-selected', 'true')
})

test('Settings keeps them apart from the models of the tools', async ({ page }) => {
  const state = new Start()
  state.models = ['mine.safetensors']
  await state.play(page)
  await open(page)
  await goTo(page, 'Settings')
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Optional models' }).click()
  const main = page.locator('main')
  expect(await main.locator('[data-kit]').evaluateAll((all) => all.map((one) => one.getAttribute('data-kit')))).toEqual(['colour', 'edit'])
  await main.getByRole('button', { name: 'Catalog › Where to start' }).click()
  await expect(page.getByRole('tab', { name: 'Where to start' })).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('region', { name: 'Where to start' }).locator('[data-starter]')).toHaveCount(5)
})

test('[FIRST-002] Results without a model lead to a model, not to a prompt', async ({ page }) => {
  const state = new Start()
  await state.play(page)
  await page.route('**/nyxdiffusion/library', (route) => route.fulfill({ json: { sheets: [], tray: [] } }))
  await open(page)
  await goTo(page, 'Generate')
  await page.getByRole('radio', { name: /^Results/ }).click()
  await expect(page.getByText('There is no model yet')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Write a prompt' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Choose a model', exact: true }).click()
  await expect(page.getByRole('region', { name: 'Where to start' }).locator('[data-starter]')).toHaveCount(5)
  // Asked for once: the next opening of the Catalog is the person's own.
  await page.getByRole('tab', { name: 'Hugging Face' }).click()
  await goTo(page, 'Generate')
  state.models = ['mine.safetensors']
  await page.reload()
  await goTo(page, 'Catalog')
  await expect(page.getByRole('tab', { name: 'Hugging Face' })).toHaveAttribute('aria-selected', 'true')
})

for (const [name, part, purpose, folder] of [
  ['Video', 'video', 'Text to video', 'diffusion_models'],
] as const) {
  test(`[FIRST-003] ${name} without a model: the Catalog on its purpose, its folder, a new look`, async ({ page }) => {
    let here = false
    await page.route('**/nyxdiffusion/options', async (route) => {
      const answer = await route.fetch()
      const options = (await answer.json()) as Record<string, { models: unknown[] }>
      await route.fulfill({ response: answer, json: here ? options : { ...options, [part]: { ...options[part], models: [] } } })
    })
    await page.route('**/nyxdiffusion/hf/search?*', (route) => route.fulfill({ json: { models: [], next: null } }))
    const opened: string[] = []
    await page.route('**/nyxdiffusion/storage/open', (route) => {
      opened.push((route.request().postDataJSON() as { id: string }).id)
      return route.fulfill({ json: {} })
    })
    await open(page)
    await goTo(page, name)
    // The station's own; the sets to download have theirs below.
    await page.getByRole('button', { name: 'Open folder' }).first().click()
    await expect.poll(() => opened).toEqual([folder])
    const search = page.waitForRequest((asked) => asked.url().includes('/hf/search?') && !asked.url().includes('purpose=&'))
    await page.getByRole('button', { name: 'Find it in Catalog' }).click()
    await search
    await expect(page.getByRole('button', { name: `Purpose: ${purpose}`, exact: true })).toBeVisible()
    await goTo(page, name)
    here = true
    await page.getByRole('button', { name: 'Check again' }).click()
    await expect(page.getByRole('button', { name: 'Check again' })).toHaveCount(0)
    // The station works at once, with its form filled.
    await expect(page.getByRole('button', { name: /^Generate \d+ video/ })).toBeVisible()
  })
}
