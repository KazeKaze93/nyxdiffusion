import { expect, test, type Page, type Route } from '@playwright/test'

import { goTo, open } from './helpers'

// Several models fetched by one press, and what is said of a model before it is fetched. The
// server's side is played; its own: tests/test_kits_together_rust.py.
const GB = 1024 ** 3
type File = { name: string; size: number; here: boolean; folder: string; path: string; page: string }
type Job = Record<string, unknown> & { file: string; kit: string; state: string; size: number; done: number }
const file = (name: string, size: number): File => ({ name, size, here: false, folder: 'D:\\models', path: '', page: `https://huggingface.co/a/b/blob/0/${name}` })
const FACTS = {
  architecture: 'SDXL', sizes: ['832 × 1216', '1024 × 1024'], loras: 'SDXL', example: '1girl, solo, red umbrella', card: 'https://huggingface.co/maker/model',
}

class Together {
  models = ['mine.safetensors']
  jobs: Job[] = []
  asked: string[] = []
  wanted: string[] = []
  refused: { id: string; error: string }[] = []
  error = ''
  free = 100 * GB
  shared = file('encoder.safetensors', 5 * GB)
  sets: { id: string; name: string; license: string; memory?: number; facts?: unknown; files: File[] }[] = [
    { id: 'anime', name: 'Animagine XL 4.0', license: 'OpenRAIL++', memory: 8, facts: FACTS, files: [file('anime.safetensors', 6 * GB)] },
    { id: 'photo', name: 'Z-Image Turbo', license: 'Apache-2.0', memory: 12, facts: { architecture: 'Z-Image', card: 'https://huggingface.co/maker/z' }, files: [this.shared, file('zimage.safetensors', 6 * GB)] },
    { id: 'edit', name: 'FLUX.2 klein 4B', license: 'Apache-2.0', files: [this.shared, file('klein.safetensors', 7 * GB)] },
    { id: 'light', name: 'DreamShaper 8', license: 'other', files: [file('dream.safetensors', 2 * GB)] },
  ]

  of(ids: string[]) {
    return this.sets.filter((set) => ids.includes(set.id))
  }

  job(name: string, more: Partial<Job>) {
    Object.assign(this.jobs.filter((one) => one.file === name).at(-1)!, more)
  }

  come(name: string) {
    this.sets.flatMap((set) => set.files).find((one) => one.name === name)!.here = true
    this.job(name, { state: 'done', done: this.jobs.find((job) => job.file === name)!.size })
  }

  plan(ids: string[]) {
    const all = this.of(ids).flatMap((set) => set.files)
    const files = [...new Set(all)]
    const sum = (some: File[]) => some.reduce((total, one) => total + one.size, 0)
    const missing = sum(files.filter((one) => !one.here))
    return {
      size: sum(files), here: sum(files.filter((one) => one.here)), shared: sum(all) - sum(files), coming: 0, missing,
      rooms: missing ? [{ folder: 'D:\\models', need: missing, free: this.free, short: this.free < missing }] : [],
    }
  }

  async play(page: Page) {
    const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, json: body })
    const ids = (route: Route) => {
      const body = route.request().postDataJSON() as { id?: string; ids?: string[] }
      return body.ids ?? [body.id!]
    }
    await page.route('**/nyxdiffusion/kits', (route) =>
      json(route, {
        free: this.free,
        kits: this.sets.map((set) => {
          const missing = set.files.filter((one) => !one.here).reduce((sum, one) => sum + one.size, 0)
          return { ...set, size: set.files.reduce((sum, one) => sum + one.size, 0), missing, ready: !missing }
        }),
      }))
    await page.route('**/nyxdiffusion/civitai/downloads', (route) => json(route, { jobs: this.jobs, wanted: this.wanted }))
    await page.route('**/nyxdiffusion/kits/plan', (route) => json(route, this.plan(ids(route))))
    await page.route('**/nyxdiffusion/kits/install', (route) => {
      this.asked.push(`install ${ids(route).join()}`)
      if (this.error) return json(route, { error: this.error }, 400)
      const taken = this.of(ids(route)).filter((set) => !this.refused.some((one) => one.id === set.id))
      this.wanted = [...new Set([...this.wanted, ...taken.map((set) => set.id)])]
      for (const set of taken) {
        for (const one of set.files.filter((each) => !each.here && !this.jobs.some((job) => job.file === each.name && ['waiting', 'running'].includes(job.state)))) {
          this.jobs.push({
            id: `job-${this.jobs.length}`, state: 'running', error: '', version: null, model: 'a/b', name: set.name, file: one.name, kind: 'kit', kit: set.id,
            folder: one.folder, size: one.size, done: 0, path: '', source: 'huggingface', remote: one.name,
          })
        }
      }
      return json(route, { jobs: this.jobs, refused: this.refused })
    })
    for (const what of ['stop', 'forget']) {
      await page.route(`**/nyxdiffusion/kits/${what}`, (route) => {
        this.asked.push(`${what} ${ids(route).join()}`)
        for (const job of this.jobs) if (['waiting', 'running'].includes(job.state)) Object.assign(job, { state: 'cancelled', ...(what === 'stop' && { kept: true }) })
        if (what === 'forget') this.wanted = this.wanted.filter((id) => !ids(route).includes(id))
        return json(route, { stopped: 1 })
      })
    }
    await page.route('**/nyxdiffusion/options', async (route) => {
      const answer = await route.fetch()
      await route.fulfill({ response: answer, json: { ...(await answer.json()), models: this.models, model: this.models[0] ?? '' } })
    })
  }
}

const start = async (page: Page, state: Together, station: 'Catalog' | 'Generate' = 'Catalog') => {
  if (station === 'Generate') state.models = []
  await state.play(page)
  await open(page)
  await goTo(page, station)
  if (station === 'Catalog') await page.getByRole('tab', { name: 'Where to start' }).click()
}
const bar = (page: Page) => page.getByRole('region', { name: 'Download together' })
const card = (page: Page, id: string) => page.locator(`[data-starter="${id}"]`)
const tick = (page: Page, id: string) => card(page, id).getByRole('checkbox')
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

for (const place of ['Generate', 'Catalog'] as const) {
  test(`[KITS-005] ${place}: two are ticked, a shared file is counted once, one press fetches both`, async ({ page }) => {
    const state = new Together()
    await start(page, state, place)
    await expect(bar(page)).toContainText('Tick several models to download them together')
    await expect(bar(page)).toContainText('free on the disk: 100.0 GB')
    const before = (await card(page, 'anime').boundingBox())!.y
    await tick(page, 'photo').click()
    await expect(bar(page).getByRole('button', { name: 'Download and install · 11.0 GB' })).toBeEnabled()
    // By its name too, and by the keyboard.
    await tick(page, 'edit').focus()
    await page.keyboard.press('Space')
    await expect(bar(page)).toContainText('2 models picked')
    await expect(bar(page)).toContainText('5.0 GB is shared by them and comes once')
    expect((await card(page, 'anime').boundingBox())!.y).toBe(before)
    await bar(page).getByRole('button', { name: 'Download and install · 18.0 GB' }).click()
    await expect(bar(page)).toContainText('Downloading:')
    expect(state.asked).toEqual(['install photo,edit'])
    state.job('encoder.safetensors', { done: 4.5 * GB })
    state.job('zimage.safetensors', { done: 4.5 * GB })
    await expect(bar(page).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '50')
    await expect(bar(page)).toContainText('9.0 GB of 18.0 GB')
    await expect(tick(page, 'photo')).toHaveCount(0)
    await expect(tick(page, 'anime')).not.toBeChecked()
  })
}

test('the choice is one for Generate and the Catalog, and can be cleared', async ({ page }) => {
  const state = new Together()
  await start(page, state, 'Generate')
  await tick(page, 'anime').click()
  await tick(page, 'light').click()
  await goTo(page, 'Catalog')
  await page.getByRole('tab', { name: 'Where to start' }).click()
  await expect(tick(page, 'anime')).toBeChecked()
  await expect(bar(page).getByRole('button', { name: /8\.0 GB/ })).toBeVisible()
  await bar(page).getByRole('button', { name: 'Clear the choice' }).click()
  await expect(tick(page, 'anime')).not.toBeChecked()
  await expect(bar(page)).toContainText('Tick several models')
  expect(state.asked).toEqual([])
})

test('[KITS-006] no room on the disk is said before the press; with fewer models it fits', async ({ page }) => {
  const state = new Together()
  state.free = 7 * GB
  await start(page, state)
  await tick(page, 'anime').click()
  await expect(bar(page).getByRole('button', { name: /^Download and install/ })).toBeEnabled()
  await tick(page, 'light').click()
  await expect(bar(page)).toContainText('Not enough room on the disk of D:\\models: 8.0 GB needed, 7.0 GB free.')
  await expect(bar(page).getByRole('button', { name: /^Download and install/ })).toBeDisabled()
  await tick(page, 'light').click()
  await expect(bar(page).getByRole('button', { name: /^Download and install/ })).toBeEnabled()
})

test('[KITS-007] one that is refused is named and stays ticked, one that fails is gone on with, the others come', async ({ page }) => {
  const state = new Together()
  state.refused = [{ id: 'light', error: 'The engine has no folder for dream.safetensors.' }]
  await start(page, state)
  for (const id of ['anime', 'photo', 'light']) await tick(page, id).click()
  await bar(page).getByRole('button', { name: /^Download and install/ }).click()
  await expect(bar(page).getByRole('alert')).toHaveText('For weaker video cards: The engine has no folder for dream.safetensors.')
  await expect(tick(page, 'light')).toBeChecked()
  await bar(page).getByRole('button', { name: 'Clear the choice' }).click()
  state.job('anime.safetensors', { state: 'failed', error: 'The disk is full.' })
  await expect(bar(page)).toContainText('Not finished: Animagine XL: drawn pictures')
  await expect(card(page, 'anime').getByRole('alert')).toHaveText('The disk is full.')
  await expect(card(page, 'photo').getByRole('progressbar')).toBeVisible()
  await bar(page).getByRole('button', { name: 'Resume download' }).click()
  await expect(card(page, 'anime').getByRole('progressbar')).toBeVisible()
  expect(state.asked).toEqual(['install anime,photo,light', 'install anime'])
})

test('[KITS-008] stopped, gone on with, given up', async ({ page }) => {
  const state = new Together()
  await start(page, state)
  for (const id of ['anime', 'light']) await tick(page, id).click()
  await bar(page).getByRole('button', { name: /^Download and install/ }).click()
  await bar(page).getByRole('button', { name: 'Stop', exact: true }).click()
  const left = page.getByRole('region', { name: 'Not finished' })
  await expect(left).toContainText('8.0 GB left to download')
  await left.getByRole('button', { name: 'Resume download' }).click()
  await expect(bar(page)).toContainText('Downloading:')
  await bar(page).getByRole('button', { name: 'Stop', exact: true }).click()
  await left.getByRole('button', { name: 'Discard download' }).click()
  await expect(bar(page)).toContainText('Tick several models')
  expect(state.asked).toEqual(['install anime,light', 'stop anime,light', 'install anime,light', 'stop anime,light', 'forget anime,light'])
})

test('[KITS-009] after a restart what was left unfinished is offered in the list of downloads of any station, never begun by itself', async ({ page }) => {
  const state = new Together()
  state.wanted = ['anime', 'photo']
  state.shared.here = true
  await state.play(page)
  await open(page)
  await goTo(page, 'Generate')
  await page.getByRole('button', { name: 'Downloads', exact: true }).click()
  const left = page.getByRole('region', { name: 'Not finished' })
  await expect(left).toContainText('Not finished: Animagine XL: drawn pictures, Photos and any scene')
  await expect(left).toContainText('12.0 GB left to download')
  expect(state.asked).toEqual([])
  await left.getByRole('button', { name: 'Resume download' }).click()
  await expect(page.getByRole('button', { name: 'Downloads: 0%' })).toBeVisible()
  await expect(left).toHaveCount(0)
  expect(state.asked).toEqual(['install anime,photo'])
  state.come('anime.safetensors')
  state.come('zimage.safetensors')
  state.wanted = []
  await expect(page.getByRole('button', { name: 'Downloads', exact: true })).toBeVisible()
  await expect(left).toHaveCount(0)
})

test('[KITS-011] what is known of a model before it is fetched, and nothing in place of what is not', async ({ page }) => {
  const state = new Together()
  await start(page, state)
  const about = (id: string) => card(page, id).getByRole('button', { name: 'About the model' })
  await expect(about('light')).toHaveCount(0)
  await about('anime').click()
  const facts = card(page, 'anime')
  for (const text of ['SDXL', '832 × 1216, 1024 × 1024', 'about 8 GB', 'those made for SDXL', 'Booru tags in this order', '1girl, solo, red umbrella']) await expect(facts).toContainText(text)
  await expect(facts.getByRole('link', { name: 'Page of the model' })).toHaveAttribute('href', FACTS.card)
  const picture = facts.getByRole('img', { name: 'Made by Animagine XL 4.0' })
  await expect.poll(() => picture.evaluate((one) => (one as unknown as { naturalWidth: number }).naturalWidth)).toBeGreaterThan(200)
  await about('photo').click()
  await expect(card(page, 'photo').getByText('Working size')).toHaveCount(0)
  await expect(card(page, 'photo').getByText('LoRAs that fit')).toHaveCount(0)
  // Looking picks nothing and asks for nothing.
  await expect(tick(page, 'anime')).not.toBeChecked()
  expect(state.asked).toEqual([])
})
