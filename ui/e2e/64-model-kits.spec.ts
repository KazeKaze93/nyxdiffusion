import { expect, test, type Page, type Route } from '@playwright/test'

import { goTo, open, settled, sheets } from './helpers'

// Remark 21e: a model a tool lacks is installed by one button, in the tool itself, and the tool
// opens by itself. The server's side (which files, where, the checks) is tests/test_kits_rust.py;
// here it is played, so nothing is fetched.

const MB = 1024 * 1024
type File = { name: string; size: number; here: boolean; folder: string; path: string; page: string }
const file = (name: string, size: number, folder: string): File => ({ name, size, here: false, folder, path: '', page: `https://huggingface.co/a/b/blob/0/${name}` })
const kitOf = (id: string, name: string, files: File[], mirror = false) => ({ id, name, license: 'Apache-2.0', files, mirror })

/** The server's side: the sets, the line of downloads, and what was asked of them. */
class Kits {
  sets = [
    kitOf('colour', 'DDColor', [file('ddcolor.pth', 100 * MB, 'D:\\models\\colorization')]),
    kitOf('face', 'LivePortrait', [file('one.safetensors', 60 * MB, 'D:\\models\\liveportrait'), file('face.pt', 40 * MB, 'D:\\models\\bbox')]),
    kitOf('edit', 'FLUX.2 klein 4B', [file('klein.safetensors', 900 * MB, 'D:\\models\\diffusion_models')]),
    kitOf('masks', 'SAM 2.1 small', [file('sam.safetensors', 50 * MB, 'D:\\models\\sams')]),
  ]
  jobs: Record<string, unknown>[] = []
  asked: string[] = []
  refusal = ''

  shown() {
    return this.sets.map((kit) => {
      const missing = kit.files.filter((one) => !one.here).reduce((sum, one) => sum + one.size, 0)
      return { ...kit, size: kit.files.reduce((sum, one) => sum + one.size, 0), missing, ready: missing === 0 }
    })
  }

  set(id: string) {
    return this.sets.find((kit) => kit.id === id)!
  }

  job(name: string, more: Record<string, unknown>) {
    Object.assign(this.jobs.filter((one) => one.file === name).at(-1)!, more)
  }

  arrive(id: string) {
    for (const one of this.set(id).files) {
      one.here = true
      for (const job of this.jobs) if (job.file === one.name) Object.assign(job, { state: 'done', done: one.size })
    }
  }

  async play(page: Page) {
    const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, json: body })
    await page.route('**/nyxdiffusion/kits', (route) => json(route, { kits: this.shown() }))
    await page.route('**/nyxdiffusion/civitai/downloads', (route) => json(route, { jobs: this.jobs }))
    await page.route('**/nyxdiffusion/civitai/downloads/cancel', (route) => {
      const { id } = route.request().postDataJSON() as { id: string }
      this.asked.push(`cancel ${id}`)
      Object.assign(this.jobs.find((one) => one.id === id)!, { state: 'cancelled' })
      return json(route, { jobs: this.jobs })
    })
    await page.route('**/nyxdiffusion/kits/forget', (route) => {
      const { ids } = route.request().postDataJSON() as { ids: string[] }
      this.asked.push(`forget ${ids.join()}`)
      for (const job of this.jobs) if (ids.includes(String(job.kit)) && ['waiting', 'running'].includes(String(job.state))) job.state = 'cancelled'
      return json(route, { stopped: 1 })
    })
    await page.route('**/nyxdiffusion/kits/folder', (route) => {
      this.asked.push(`folder ${(route.request().postDataJSON() as { id: string }).id}`)
      return json(route, {})
    })
    await page.route('**/nyxdiffusion/kits/install', (route) => {
      const { id, from } = route.request().postDataJSON() as { id: string; from?: string }
      this.asked.push(`install ${id}${from ? ` from ${from}` : ''}`)
      if (this.refusal) return json(route, { error: this.refusal }, 400)
      const kit = this.set(id)
      const made = kit.files.filter((one) => !one.here).map((one, index) => ({
        id: `${id}-${this.jobs.length + index}`, state: 'waiting', error: '', version: null, model: 'a/b', name: kit.name, file: one.name, kind: 'kit', kit: id,
        folder: one.folder, size: one.size, done: 0, path: '', source: from ?? 'huggingface', remote: one.name, ...(from && { from }),
      }))
      this.jobs.push(...made)
      return json(route, { jobs: made })
    })
    // What the tools can do follows from what is here.
    await page.route('**/nyxdiffusion/options', async (route) => {
      const answer = await route.fetch()
      const options = (await answer.json()) as { instruct: Record<string, unknown> }
      const ready = (id: string) => this.set(id).files.every((one) => one.here)
      await route.fulfill({
        response: answer,
        json: { ...options, colour_models: ready('colour') ? ['ddcolor_fake.pth'] : [], instruct: { ...options.instruct, ...(ready('edit') ? {} : { models: [] }) } },
      })
    })
    await page.route('**/nyxdiffusion/portrait', (route) =>
      route.request().method() === 'GET' ? json(route, { missing: this.set('face').files.every((one) => one.here) ? '' : 'No LivePortrait files.' }) : route.fallback())
  }
}

let picture = ''
test.beforeAll(async ({ request }) => {
  const { settings } = await (await request.get('/nyxdiffusion/options')).json()
  const made = await request.post('/nyxdiffusion/sheet', { data: { request: { ...settings, prompt: 'an old street', count: 1, width: 512, height: 512, seed: 64, cards: [], refs: [] } } })
  expect(made.ok()).toBe(true)
  await settled(request)
  picture = (await sheets(request))[0].pictures[0].id
  expect((await request.post('/nyxdiffusion/mark', { data: { id: picture, picked: true } })).ok()).toBe(true)
})

const tools = (page: Page) => page.getByRole('group', { name: 'Tool of the Fix station' })
const aside = (page: Page) => page.locator('aside').last()
const fix = async (page: Page, tool: string) => {
  await page.addInitScript(`sessionStorage.setItem('nyxdiffusion.begun', '1'); window.localStorage.setItem('nyxdiffusion.station', JSON.stringify({ station: 'fix', fixing: '${picture}' }))`)
  await open(page)
  await tools(page).getByRole('button', { name: tool }).click()
}

// A page still asking when its test ends must not fail it.
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

test('Colour without its model: the picture stays, one button installs it, the tool opens by itself', async ({ page }) => {
  const kits = new Kits()
  await kits.play(page)
  await fix(page, 'Colorize')
  await expect(page.getByRole('img', { name: 'The picture as it was' })).toBeVisible()
  const kit = aside(page).locator('[data-kit="colour"]')
  await expect(kit).toContainText('Colour a black-and-white photo')
  await expect(kit).toContainText('DDColor · 1 file · 100 MB · licence Apache-2.0')
  await expect(kit.getByRole('link', { name: /licence/ })).toHaveCount(0)

  await kit.getByRole('button', { name: 'Download and install · 100 MB' }).click()
  await expect(kit).toContainText('Waiting for other downloads')
  kits.job('ddcolor.pth', { state: 'running', done: 25 * MB })
  await expect(kit.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '25')
  await expect(kit).toContainText('25 MB of 100 MB')
  await expect(kit.getByRole('button', { name: /^Download/ })).toHaveCount(0)
  // The other ways need no such model.
  await aside(page).getByRole('radio', { name: 'Strokes' }).click()
  await expect(kit).toHaveCount(0)
  await aside(page).getByRole('radio', { name: 'Auto' }).click()

  kits.arrive('colour')
  await expect(kit).toHaveCount(0)
  await expect(page.getByRole('img', { name: 'The picture coloured' })).toBeVisible()
  expect(kits.asked).toEqual(['install colour'])
})

test('stopped, refused, failed and tried again', async ({ page }) => {
  const kits = new Kits()
  await kits.play(page)
  Object.assign(kits.set('face'), { license: 'Community', licenseUrl: 'https://example.org/licence' })
  await fix(page, 'LivePortrait')
  const kit = aside(page).locator('[data-kit="face"]')
  // A licence that is no common one leads to its text.
  await expect(kit.getByRole('link', { name: 'licence Community' })).toHaveAttribute('href', 'https://example.org/licence')
  const install = kit.getByRole('button', { name: /^Download and install/ })
  await install.click()
  kits.job('one.safetensors', { state: 'running', done: 10 * MB })
  await expect(kit.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '10')
  // Cancel stops every file of the set.
  await kit.getByRole('button', { name: 'Cancel' }).click()
  await expect(install).toBeVisible()
  expect(kits.asked).toEqual(['install face', 'forget face'])
  await expect(kit.getByRole('alert')).toHaveCount(0)

  kits.refusal = 'D:\\models\\bbox\\face.pt is there, but it is another file or not whole: move it away first.'
  await install.click()
  await expect(kit.getByRole('alert')).toContainText('move it away first')
  kits.refusal = ''
  // One of the two came, the other failed: only what is missing is asked for again.
  await kit.getByRole('button', { name: 'Try again' }).click()
  await expect(kit.getByRole('button', { name: 'Cancel' })).toBeVisible()
  kits.set('face').files[0].here = true
  kits.job('one.safetensors', { state: 'done', done: 60 * MB })
  kits.job('face.pt', { state: 'failed', error: 'The disk is full.' })
  await expect(kit.getByRole('alert')).toHaveText('The disk is full.')
  await kit.getByRole('button', { name: 'Try again' }).click()
  await expect(kit).toContainText('Waiting for other downloads')
  await expect(kit.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '60')
  kits.arrive('face')
  await expect(aside(page).getByRole('button', { name: 'Make video' })).toBeVisible()
})

test('[KITS-019] a download that broke off and came by Try again leaves no red mark', async ({ page }) => {
  const kits = new Kits()
  await kits.play(page)
  await fix(page, 'LivePortrait')
  const kit = aside(page).locator('[data-kit="face"]')
  const mark = page.locator('header').getByRole('button', { name: /^Downloads/ })
  await kit.getByRole('button', { name: /^Download and install/ }).click()
  const files = kits.jobs.length
  for (const job of kits.jobs) Object.assign(job, { state: 'failed', error: 'The disk is full.' })
  await expect(kit.getByRole('alert')).toHaveText('The disk is full.')
  await expect(mark).toHaveClass(/text-destructive/)
  await expect(mark).toHaveText(String(files))
  await kit.getByRole('button', { name: 'Try again' }).click()
  await expect(mark).not.toHaveClass(/text-destructive/)
  // They come; the first tries stay in the list of the server as they ended.
  for (const one of kits.set('face').files) one.here = true
  for (const job of kits.jobs.slice(files)) Object.assign(job, { state: 'done', done: job.size })
  await expect(mark).toHaveText(String(files))
  await expect(mark).not.toHaveClass(/text-destructive/)
  await mark.click()
  await expect(page.getByRole('dialog', { name: 'Downloads' }).getByRole('listitem')).toHaveCount(files)
  await expect(page.getByRole('dialog', { name: 'Downloads' })).not.toContainText('The disk is full.')
})

test('by hand: the folders, the files with their pages, found by a new look', async ({ page }) => {
  const kits = new Kits()
  await kits.play(page)
  await fix(page, 'LivePortrait')
  const kit = aside(page).locator('[data-kit="face"]')
  await kit.getByRole('button', { name: 'Open folder' }).click()
  await expect.poll(() => kits.asked).toEqual(['folder face'])
  const by = kit.getByRole('button', { name: 'Install by hand' })
  await expect(by).toHaveAttribute('aria-expanded', 'false')
  await by.click()
  await expect(kit.locator('code')).toHaveText(['D:\\models\\liveportrait', 'D:\\models\\bbox'])
  await expect(kit.getByRole('link', { name: 'face.pt' })).toHaveAttribute('href', 'https://huggingface.co/a/b/blob/0/face.pt')
  await expect(kit.getByLabel('is there')).toHaveCount(0)
  kits.set('face').files[0].here = true
  await kit.getByRole('button', { name: 'Check again' }).click()
  await expect(kit.getByLabel('is there')).toHaveCount(1)
  await expect(kit.getByRole('button', { name: 'Download and install · 40 MB' })).toBeVisible()
  kits.set('face').files[1].here = true
  await kit.getByRole('button', { name: 'Check again' }).click()
  await expect(aside(page).getByRole('button', { name: 'Make video' })).toBeVisible()
})

test('put there by hand, the tool opens after a new look; what was here counts from the start', async ({ page }) => {
  const kits = new Kits()
  kits.set('face').files[0].here = true
  await kits.play(page)
  await fix(page, 'Colorize')
  await aside(page).getByRole('button', { name: 'Install by hand' }).click()
  kits.arrive('colour')
  await aside(page).getByRole('button', { name: 'Check again' }).click()
  await expect(page.getByRole('img', { name: 'The picture coloured' })).toBeVisible()
  expect(kits.asked).toEqual([])

  await tools(page).getByRole('button', { name: 'LivePortrait' }).click()
  await aside(page).getByRole('button', { name: 'Download and install · 40 MB' }).click()
  await expect(aside(page).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '60')
  expect(kits.jobs.map((job) => job.file)).toEqual(['face.pt'])
})

test('the tools say which of them wait for a model; Change offers its own', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 })
  const kits = new Kits()
  kits.arrive('colour')
  await kits.play(page)
  await fix(page, 'Change')
  await expect(aside(page).locator('[data-kit="edit"]')).toContainText('FLUX.2 klein 4B')
  await expect(tools(page).getByRole('img', { name: 'its model is not installed' })).toHaveCount(2)
  await expect(tools(page).getByRole('button', { name: /^Colorize/ }).getByRole('img', { name: 'its model is not installed' })).toHaveCount(0)
})

test('Settings, Optional models: every set, and one that is here', async ({ page }) => {
  const kits = new Kits()
  kits.arrive('masks')
  await kits.play(page)
  await open(page)
  await goTo(page, 'Settings')
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Optional models' }).click()
  const main = page.locator('main')
  await expect(main.locator('[data-kit]')).toHaveCount(4)
  await expect(main.locator('[data-kit="masks"]')).toContainText('Installed')
  // Nothing to install any more: only where its files are.
  await expect(main.locator('[data-kit="masks"]').getByRole('button')).toHaveCount(1)
  await expect(main.locator('[data-kit="masks"]').getByRole('button', { name: 'Files and folder' })).toBeVisible()
  // Two at once, each with its own progress.
  await main.locator('[data-kit="colour"]').getByRole('button', { name: /^Download/ }).click()
  await main.locator('[data-kit="edit"]').getByRole('button', { name: /^Download/ }).click()
  await expect(main.getByRole('progressbar')).toHaveCount(2)
  kits.arrive('colour')
  await expect(main.locator('[data-kit="colour"]')).toContainText('Installed')
  await expect(main.getByRole('progressbar')).toHaveCount(1)
})

test('a file shared with another set, on its way for that one, does not look like this set being installed', async ({ page }) => {
  const kits = new Kits()
  const shared = file('read.onnx', 10 * MB, 'D:\\models\\textfix')
  kits.sets.push(kitOf('text-light', 'Small', [file('small.onnx', 10 * MB, shared.folder), shared]), kitOf('text-full', 'Large', [file('large.onnx', 30 * MB, shared.folder), shared]))
  await kits.play(page)
  await open(page)
  await goTo(page, 'Settings')
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Optional models' }).click()
  const [light, full] = ['text-light', 'text-full'].map((id) => page.locator(`main [data-kit="${id}"]`))
  await light.getByRole('button', { name: /^Download/ }).click()
  await expect(light.getByRole('progressbar')).toBeVisible()
  await expect(full.getByRole('button', { name: 'Download · 40 MB' })).toBeVisible()
  // What has come of the shared file is here for both.
  kits.arrive('text-light')
  await expect(light).toContainText('Installed')
  await expect(full.getByRole('button', { name: 'Download · 30 MB' })).toBeVisible()
})

test('the list cannot be read: said, and asked for again', async ({ page }) => {
  const kits = new Kits()
  await kits.play(page)
  let broken = true
  await page.route('**/nyxdiffusion/kits', (route) => (broken ? route.fulfill({ status: 500, json: { error: 'The engine does not answer.' } }) : route.fallback()))
  await fix(page, 'Colorize')
  await expect(aside(page).getByRole('alert')).toContainText('The engine does not answer.')
  broken = false
  await aside(page).getByRole('button', { name: 'Try again' }).click()
  await expect(aside(page).locator('[data-kit="colour"]')).toBeVisible()
})

test('[VIDEO-057] a set behind a licence says where to accept it and takes the token, and how much RAM it asks for', async ({ page }) => {
  const kits = new Kits()
  Object.assign(kits.set('face'), { gated: true, ram: 48 })
  await kits.play(page)
  let ram = 32
  await page.route('**/nyxdiffusion/kits', (route) => route.fulfill({ json: { kits: kits.shown(), ram: ram * 1024 ** 3 - 1e8 } }))
  await fix(page, 'LivePortrait')
  const kit = aside(page).locator('[data-kit="face"]')
  await expect(kit).toContainText('Needs about 48 GB of RAM, this computer has 32: it may be very slow or fail.')
  await expect(kit.getByRole('link', { name: 'The model’s page' })).toHaveAttribute('href', 'https://huggingface.co/a/b')
  await kit.getByRole('button', { name: 'No token' }).click()
  await expect(page.getByRole('dialog', { name: 'Hugging Face token' }).getByLabel('Token', { exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await goTo(page, 'Settings')
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Optional models' }).click()
  const row = (id: string) => page.locator(`main [data-kit="${id}"]`)
  await expect(row('face').getByRole('link', { name: 'The model’s page' })).toBeVisible()
  await expect(row('colour').getByRole('link', { name: 'The model’s page' })).toHaveCount(0)
  // Enough of it: said, not warned of; and nothing about the licence once the set is here.
  ram = 48
  kits.arrive('face')
  await page.reload()
  await goTo(page, 'Settings')
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Optional models' }).click()
  await expect(row('face')).toContainText('Needs about 48 GB of RAM.')
  await expect(row('face').getByRole('link', { name: 'The model’s page' })).toHaveCount(0)
})

test('[UI-008] a set that is partly here says all three sizes: the whole, what is here, what is to come', async ({ page }) => {
  const kits = new Kits()
  kits.set('face').files[0].here = true
  await kits.play(page)
  await fix(page, 'LivePortrait')
  await expect(aside(page).locator('[data-kit="face"]')).toContainText('LivePortrait · 2 files · 100 MB, 60 MB already here, 40 MB to download · licence')
  await goTo(page, 'Settings')
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Optional models' }).click()
  const row = (id: string) => page.locator(`main [data-kit="${id}"]`)
  await expect(row('face')).toContainText('LivePortrait · 100 MB, 60 MB already here, 40 MB to download')
  await expect(row('face').getByRole('button', { name: 'Download · 40 MB' })).toBeVisible()
  await expect(row('colour')).toContainText(/DDColor · 100 MB\s*licence/)
})

test('[UI-009] the sets are cards in columns: none has the main button, and nothing moves when one is fetched', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 700 })
  const kits = new Kits()
  kits.arrive('masks')
  await kits.play(page)
  await open(page)
  await goTo(page, 'Settings')
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Optional models' }).click()
  const rows = page.locator('main [data-kit]')
  await expect(rows).toHaveCount(4)
  const heights = () => rows.evaluateAll((all) => all.map((one) => Math.round(one.getBoundingClientRect().height)))
  const before = await heights()
  // Two beside each other in the smallest window, and low enough to see several rows.
  const places = await rows.evaluateAll((all) => all.map((one) => Math.round(one.getBoundingClientRect().left)))
  expect(new Set(places).size).toBe(2)
  expect(Math.max(...before)).toBeLessThan(230)
  expect(await rows.locator('.bg-primary').count()).toBe(0)

  const colour = page.locator('main [data-kit="colour"]')
  await colour.getByRole('button', { name: 'Download · 100 MB' }).click()
  await expect(colour.getByRole('progressbar')).toBeVisible()
  kits.job('ddcolor.pth', { state: 'running', done: 25 * MB })
  await expect(colour).toContainText('25 MB of 100 MB')
  expect(await heights()).toEqual(before)
  await page.locator('main [data-kit="edit"]').getByRole('button', { name: /^Download/ }).click()
  await expect(rows.getByRole('progressbar')).toHaveCount(2)
  expect(await heights()).toEqual(before)
  await colour.getByRole('button', { name: 'Cancel' }).click()
  await expect(colour.getByRole('button', { name: 'Download · 100 MB' })).toBeVisible()

  // By hand: the same files as in the tool, the folder beside them.
  await colour.getByRole('button', { name: 'Install by hand' }).click()
  await expect(colour.locator('code')).toHaveText(['D:\\models\\colorization'])
  await colour.getByRole('button', { name: 'Open folder' }).click()
  await expect.poll(() => kits.asked.at(-1)).toBe('folder colour')
  kits.arrive('colour')
  await colour.getByRole('button', { name: 'Check again' }).click()
  await expect(colour).toContainText('Installed')
  await expect(colour.getByRole('button', { name: /^Download/ })).toHaveCount(0)
})

test('[KITS-001] a set that is here: checked, a broken file fetched anew, deleted without what is shared or your own', async ({ page }) => {
  const kits = new Kits()
  await kits.play(page)
  kits.sets = [kitOf('face', 'LivePortrait', [file('one.safetensors', 60 * MB, 'D:\\models\\liveportrait'), file('face.pt', 40 * MB, 'D:\\models\\bbox'), file('own.pt', 10 * MB, 'D:\\models\\bbox'), file('theirs.pt', 20 * MB, 'E:\\ComfyUI\\models\\bbox')]), ...kits.sets.filter((kit) => kit.id !== 'face')]
  const [one, shared, own, theirs] = kits.set('face').files
  for (const each of [one, shared, own, theirs]) Object.assign(each, { here: true, path: `${each.folder}\\${each.name}` })
  Object.assign(shared, { users: ['masks'] })
  Object.assign(own, { own: true })
  Object.assign(theirs, { theirs: true, shared: true })
  let state = 'broken'
  await page.route('**/nyxdiffusion/kits/check', (route) => route.fulfill({ json: { files: [{ name: one.name, state }, { name: shared.name, state: 'whole' }] } }))
  await page.route('**/nyxdiffusion/kits/mend', (route) => {
    one.here = false
    return route.fulfill({ json: { deleted: 1, bytes: one.size } })
  })
  let sent: unknown = null
  let refuse = true
  await page.route('**/nyxdiffusion/kits/remove', (route) => {
    sent = route.request().postDataJSON()
    if (refuse) return route.fulfill({ status: 409, json: { error: 'A program may be using it.' } })
    if (!room && !route.request().postDataJSON().forever) return route.fulfill({ json: { ask: { forever: [one.path], bytes: one.size } } })
    one.here = false
    return route.fulfill({ json: { deleted: 1, bytes: one.size, binned: room, left: [], undo: room ? 'token' : '' } })
  })
  let room = true
  let undone: unknown = null
  await page.route('**/nyxdiffusion/models/restore', (route) => {
    undone = route.request().postDataJSON()
    one.here = true
    return route.fulfill({ json: {} })
  })
  await open(page)
  await goTo(page, 'Settings')
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Optional models' }).click()
  const row = page.locator('main [data-kit="face"]')
  await row.getByRole('button', { name: 'Files and folder' }).click()
  await row.getByRole('button', { name: 'Check the files' }).click()
  await expect(row.getByRole('alert')).toContainText('Broken: one.safetensors')
  await row.getByRole('button', { name: 'Download again' }).click()
  await expect.poll(() => kits.asked).toContain('install face')
  one.here = true
  state = 'whole'
  kits.jobs = []
  await page.reload()
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Optional models' }).click()
  await row.getByRole('button', { name: 'Files and folder' }).click()
  await row.getByRole('button', { name: 'Check the files' }).click()
  await expect(row.getByRole('status')).toHaveText('All files are whole.')

  await row.getByRole('button', { name: 'Delete…' }).click()
  const ask = row.getByRole('group', { name: 'Delete the files of LivePortrait?' })
  await expect(ask).toContainText(one.path)
  await expect(ask).toContainText('also used by: Masks by a click')
  await expect(ask).toContainText('a file of your own')
  await expect(ask).toContainText('Move these files to the Recycle Bin (60 MB)?')
  await expect(ask).toContainText('theirs.pt · in a folder of another program')
  expect(sent).toBeNull()
  await ask.getByRole('button', { name: 'Cancel' }).click()
  expect(sent).toBeNull()
  await row.getByRole('button', { name: 'Delete…' }).click()
  await ask.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(row.getByRole('alert')).toHaveText('A program may be using it.')
  expect(sent).toEqual({ id: 'face', paths: [one.path], forever: false })
  refuse = false
  await row.getByRole('button', { name: 'Delete…' }).click()
  await ask.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(row.getByRole('button', { name: /^Download/ })).toBeVisible()
  await expect(page.getByText('Deleted: LivePortrait. It is in the Recycle Bin.').first()).toBeVisible()
  await page.getByRole('button', { name: 'Undo' }).first().click()
  await expect(row.getByRole('button', { name: /^Download/ })).toHaveCount(0)
  expect(undone).toEqual({ undo: 'token' })

  // The bin does not take it: a question of its own, and Cancel keeps the file.
  room = false
  if (!(await row.getByRole('button', { name: 'Delete…' }).isVisible())) await row.getByRole('button', { name: 'Files and folder' }).click()
  await row.getByRole('button', { name: 'Delete…' }).click()
  await ask.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(ask).toContainText('Permanently delete these files (60 MB)?')
  await expect(ask).toContainText('This file cannot go to the Recycle Bin.')
  await ask.getByRole('button', { name: 'Cancel' }).click()
  expect(one.here).toBe(true)
  await row.getByRole('button', { name: 'Delete…' }).click()
  await ask.getByRole('button', { name: 'Delete', exact: true }).click()
  await ask.getByRole('button', { name: 'Delete permanently' }).click()
  await expect(row.getByRole('button', { name: /^Download/ })).toBeVisible()
})

test('[KITS-002] what a set asks of the video card, beside what the card has', async ({ page }) => {
  const kits = new Kits()
  await kits.play(page)
  let memory = 8 * 1024 ** 3
  await page.route('**/nyxdiffusion/kits', (route) => route.fulfill({ json: { kits: kits.shown().map((kit) => ({ ...kit, memory: kit.id === 'edit' ? 12 : 0 })), free: null, memory } }))
  await open(page)
  await goTo(page, 'Settings')
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Optional models' }).click()
  const row = page.locator('main [data-kit="edit"]')
  await expect(row).toContainText('Needs about 12 GB of video memory, this card has 8: it may be slow or fail.')
  await expect(page.locator('main [data-kit="colour"]')).not.toContainText('video memory')
  // A card of 12 GB says a little less; one nobody knows is not blamed.
  for (const other of [11.9 * 1024 ** 3, 0]) {
    memory = Math.round(other)
    await page.reload()
    await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Optional models' }).click()
    await expect(row).toContainText('Needs about 12 GB of video memory.')
  }
})

test('[KITS-003] ModelScope is offered once Hugging Face did not answer, and among the files by hand', async ({ page }) => {
  await page.setViewportSize({ width: 960, height: 520 })
  const kits = new Kits()
  kits.set('face').mirror = true
  await kits.play(page)
  await fix(page, 'LivePortrait')
  const kit = aside(page).locator('[data-kit="face"]')
  const second = kit.getByRole('button', { name: 'Download from ModelScope' })
  const install = kit.getByRole('button', { name: /^(Download and install|Try again)/ })
  await expect(install).toBeVisible()
  await expect(second).toHaveCount(0)
  // By hand: there for whoever knows, with whose site it is; nothing has failed yet.
  await kit.getByRole('button', { name: 'Install by hand' }).click()
  await expect(kit).toContainText('a site of Alibaba in China. It will see your internet address')
  await expect(kit).not.toContainText('did not answer')
  await expect(kit).not.toContainText('PyPI')
  await expect(second).toHaveCount(1)
  await kit.getByRole('button', { name: 'Install by hand' }).click()
  await expect(second).toHaveCount(0)

  // A failure of another kind offers nothing: the other site would not help.
  await install.click()
  kits.job('one.safetensors', { state: 'failed', error: 'The disk is full.' })
  kits.job('face.pt', { state: 'done' })
  await expect(kit.getByRole('alert')).toHaveText('The disk is full.')
  await expect(second).toHaveCount(0)
  await install.click()
  kits.job('one.safetensors', { state: 'failed', error: 'Hugging Face cannot be reached: timed out.', unreached: true })
  kits.job('face.pt', { state: 'done' })
  await expect(kit).toContainText('Hugging Face did not answer. The same files are on ModelScope')
  await expect(second).toHaveCount(1)
  expect(kits.asked).toEqual(['install face', 'install face'])
  await second.click()
  await expect.poll(() => kits.asked.at(-1)).toBe('install face from modelscope')
  await expect(second).toHaveCount(0)
  // It failed there: both sites can be asked, and nothing is said against Hugging Face.
  kits.job('one.safetensors', { state: 'failed', error: 'ModelScope answered 500.' })
  kits.job('face.pt', { state: 'done' })
  await expect(kit.getByRole('alert')).toHaveText('ModelScope answered 500.')
  await expect(second).toHaveCount(1)
  await expect(kit).not.toContainText('did not answer')

  // In the list of downloads its site is named, and `Try again` asks the same one.
  await page.locator('header').getByRole('button', { name: /^Downloads/ }).click()
  const row = page.getByRole('dialog', { name: 'Downloads' }).getByRole('listitem').filter({ hasText: 'ModelScope answered 500.' })
  await expect(row).toContainText('LivePortrait')
  await expect(row.getByText('ModelScope', { exact: true })).toBeVisible()
  await row.getByRole('button', { name: 'Try again' }).click()
  await expect.poll(() => kits.asked).toEqual(['install face', 'install face', 'install face from modelscope', 'install face from modelscope'])
})

test('[KITS-004] what ModelScope sees and that its terms are accepted is said before the press, with links to pages that hold them', async ({ page }) => {
  await page.setViewportSize({ width: 960, height: 520 })
  const kits = new Kits()
  kits.set('face').mirror = true
  await kits.play(page)
  await fix(page, 'LivePortrait')
  const kit = aside(page).locator('[data-kit="face"]')
  await kit.getByRole('button', { name: 'Install by hand' }).click()
  await expect(kit).toContainText('the name of this program, which files you take and when')
  await expect(kit).toContainText('Using the site counts as accepting its terms')
  await expect(kit).toContainText('meant for mainland China')
  // The English address, `Terms-and-Condition`, opens a page with a heading and no terms.
  await expect(kit.getByRole('link', { name: 'Terms of ModelScope' })).toHaveAttribute('href', `https://modelscope.cn/protocol/${encodeURIComponent('用户协议')}`)
  await expect(kit.getByRole('link', { name: 'Privacy policy' })).toHaveAttribute('href', `https://modelscope.cn/protocol/${encodeURIComponent('隐私政策')}`)
  expect(kits.asked).toEqual([])
})

test('[KITS-003] a set that is not on ModelScope never offers it; packages from elsewhere are said', async ({ page }) => {
  const kits = new Kits()
  kits.set('edit').mirror = true
  kits.set('edit').files.push({ ...file('pack.whl', MB, 'D:\\models\\packs'), page: 'https://pypi.org/project/pack/' })
  await kits.play(page)
  await open(page)
  await goTo(page, 'Settings')
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Optional models' }).click()
  const row = (id: string) => page.locator(`main [data-kit="${id}"]`)
  for (const [id, name] of [['colour', 'ddcolor.pth'], ['edit', 'klein.safetensors']]) {
    await row(id).getByRole('button', { name: /^Download/ }).click()
    kits.job(name, { state: 'failed', error: 'Hugging Face cannot be reached: timed out.', unreached: true })
  }
  kits.job('pack.whl', { state: 'done' })
  await expect(row('edit')).toContainText('Its Python packages still come from PyPI and GitHub.')
  await expect(row('edit').getByRole('button', { name: 'Download from ModelScope' })).toBeVisible()
  await expect(row('colour').getByRole('alert')).toBeVisible()
  await row('colour').getByRole('button', { name: 'Install by hand' }).click()
  await expect(row('colour').getByRole('button', { name: 'Check again' })).toBeVisible()
  await expect(row('colour').getByRole('button', { name: 'Download from ModelScope' })).toHaveCount(0)
})
