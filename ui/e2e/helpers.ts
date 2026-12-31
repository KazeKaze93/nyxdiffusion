import { crc32 } from 'node:zlib'

import { expect, type APIRequestContext, type Page, type Request } from '@playwright/test'

/** The button of a station in the rail. */
export const station = (page: Page, name: string) => page.getByRole('navigation', { name: 'Stations' }).getByRole('button', { name: name === 'Catalog' ? /^Catalog( downloading)?$/ : name, exact: true }).first()

/** The station the page is on, by its label (how far its work is stands beside it). */
export const current = (page: Page) => page.getByRole('navigation', { name: 'Stations' }).locator('[aria-current] > span').filter({ hasText: /\S/ }).first()

/** One of the two tabs over the middle of Generate: Styles or Results. */
export const tab = (page: Page, name: 'Styles' | 'Results') => page.getByLabel('What the middle shows').getByRole('radio', { name: new RegExp(`^${name}`) })

/** Go to a station; Generate is opened with the styles in its middle, all of them where none was
 * chosen yet (a start lists none: [STYLE-029]). */
export async function goTo(page: Page, name: string) {
  await station(page, name).click()
  await expect(current(page)).toHaveText(name)
  if (name !== 'Generate') return
  await tab(page, 'Styles').click()
  const list = page.getByRole('navigation', { name: 'Style packs' })
  await expect(list).toBeVisible()
  if (!(await list.locator('[aria-pressed="true"]').count())) await list.getByRole('button', { name: /^All categories \d+$/ }).click()
}

/** Regional Prompter switched on from the panel: its row opens it, the button in the middle splits the frame. */
export async function splitFrame(page: Page) {
  await page.locator('aside').getByRole('button', { name: 'Open Regional Prompter' }).click()
  await page.locator('main').getByRole('button', { name: 'Split the frame' }).click()
}

/** Generate with the results in its middle. */
export async function results(page: Page) {
  await station(page, 'Generate').click()
  await tab(page, 'Results').click()
  await onResults(page)
}

/** The page is on Generate and shows the results. */
export async function onResults(page: Page) {
  await expect(current(page)).toHaveText('Generate')
  await expect(tab(page, 'Results')).toBeChecked()
}

/** Open the page and wait until it has opened on a station. */
export async function open(page: Page) {
  watchJobs(page)
  await page.goto('/nyxdiffusion/ui')
  await expect(current(page)).toBeVisible()
}

/** The page as the app's window has it, from here on: `chooses` is what its folder window gives next.
 * `answers`: what its other commands say. What was asked of the window is in `nyxAsked`. */
export const inApp = (page: Page, chooses: string | null = null, answers: Record<string, unknown> = {}) =>
  page.evaluate(([chooses, answers]) => {
    const all = window as unknown as Record<string, unknown>
    all.nyxAsked = []
    all.__TAURI__ = {
      core: {
        invoke: async (command: string, args?: unknown) => {
          ;(all.nyxAsked as unknown[]).push([command, args])
          return command === 'pick_folder' ? chooses : (answers as Record<string, unknown>)[command]
        },
      },
    }
  }, [chooses, answers] as const)

/** Choose a folder in the field of that name: the window of the system gives `folder`. */
export async function chooseFolder(page: Page, field: import('@playwright/test').Locator, folder: string) {
  await inApp(page, folder)
  await field.getByRole('button', { name: 'Choose folder…' }).click()
  await expect(field.locator('[data-folder]')).toHaveAttribute('data-folder', folder)
}

/** For a page with a fake shell: it keeps its settings on the server (pageSettings.ts), and the next
 * test would open where this one ended. Here nothing is kept. */
export const ownSettings = (page: Page) => page.route('**/nyxdiffusion/page-settings', (route) => route.fulfill({ status: 404 }))

/** How many videos or 3D models are kept, by the server: the page's own list may not be read yet when it is counted. */
export async function keptCount(request: APIRequestContext, what: 'videos' | 'meshes') {
  const { sheets } = await (await request.get(`/nyxdiffusion/${what}`)).json()
  return sheets.reduce((sum: number, sheet: { pictures: unknown[] }) => sum + sheet.pictures.length, 0) as number
}

/** The newest video's tile, once the page shows it: right after a job the first of the list is still the one before. */
export async function newestFilm(page: Page, request: APIRequestContext) {
  const { sheets } = await (await request.get('/nyxdiffusion/videos')).json()
  return page.locator(`[data-film="${sheets[0].pictures[0].id}"]`)
}

/** What the page has asked to be made and has no answer to yet: such a job is not among the server's jobs. */
const starting = new Set<Request>()
const watched = new WeakSet<Page>()
const STARTS = /\/nyxdiffusion\/(sheet|matrix|finish|portrait|audio|mesh|video|video\/\w+|fix\/\w+)$/
function watchJobs(page: Page) {
  if (watched.has(page)) return
  watched.add(page)
  const mine = new Set<Request>()
  const over = (one: Request) => { starting.delete(one); mine.delete(one) }
  page.on('request', (one) => { if (one.method() === 'POST' && STARTS.test(one.url())) { starting.add(one); mine.add(one) } })
  page.on('requestfinished', over)
  page.on('requestfailed', over)
  page.on('close', () => mine.forEach(over))
}

/** Wait until no job is on its way to the server, waiting or running. */
export async function settled(request: APIRequestContext) {
  await expect.poll(() => starting.size, { timeout: 60_000 }).toBe(0)
  await expect
    .poll(async () => {
      const { jobs } = await (await request.get('/nyxdiffusion/jobs')).json()
      return jobs.some((job: { state: string }) => job.state === 'waiting' || job.state === 'running')
    }, { timeout: 90_000 })
    .toBe(false)
}

/** Make a sheet through the server, behind the page's back, and wait for it. */
export async function makeSheet(request: APIRequestContext, prompt: string, count = 2, size?: { width: number; height: number }) {
  const { settings } = await (await request.get('/nyxdiffusion/options')).json()
  // The form keeps what the file before left in it: its regions are not this batch's.
  const answer = await request.post('/nyxdiffusion/sheet', { data: { request: { ...settings, ...size, prompt, count, cards: [], refs: [], controls: [], regions: null } } })
  expect(answer.ok()).toBe(true)
  await settled(request)
}

/** The form begins as the last batch was made. For a test that speaks of the model in use: a batch with it, as another
 * file may have ended with one of another model. */
export async function withTheModelInUse(request: APIRequestContext) {
  await settled(request)
  const { settings } = await (await request.get('/nyxdiffusion/options')).json()
  if (!settings.model) return
  const answer = await request.post('/nyxdiffusion/sheet', { data: { request: { ...settings, model: '', prompt: 'the model in use', count: 1, cards: [], refs: [], controls: [], regions: null } } })
  expect(answer.ok()).toBe(true)
  await settled(request)
}

/** An empty tray, for a test that speaks of the first picture there or of how many there are: other files leave
 * theirs, and the row shows only as many as fit. */
export async function clearTray(request: APIRequestContext) {
  const { tray } = await (await request.get('/nyxdiffusion/library')).json()
  for (const { id } of tray) await request.post('/nyxdiffusion/mark', { data: { id, picked: false } })
}

/** The sheets as the server has them, newest first. */
export async function sheets(request: APIRequestContext) {
  const { sheets: found } = await (await request.get('/nyxdiffusion/library')).json()
  return found as { id: string; deletable: number; deletes: string[]; taken?: boolean; trial?: boolean; pictures: { id: string; picked: boolean; rejected: boolean }[] }[]
}

/** Unfold a block of the request panel of Generate (`Full prompt`), if it is folded. */
export async function unfold(page: Page, label: string) {
  const line = page.locator('aside').last().getByRole('button', { name: new RegExp(`^${label}`) }).first()
  if ((await line.getAttribute('aria-expanded')) === 'false') await line.click()
  await expect(line).toHaveAttribute('aria-expanded', 'true')
}

/** Settings shows one set of models alone, as the program's own list (kits.json) has it: its licence, memory, files and
 * their sizes. Only what is on this disk is given: `here`, and nothing else. */
export const setAlone = (page: Page, id: string, here: string) =>
  page.route('**/nyxdiffusion/kits', async (route) => {
    const answer = await route.fetch()
    const { kits } = (await answer.json()) as { kits: { id: string; files: { name: string; size: number }[] }[] }
    const kit = kits.find((one) => one.id === id)!
    expect(kit.files.map((one) => one.name)).toContain(here)
    const files = kit.files.map((one) => ({ ...one, here: one.name === here, path: '' }))
    const missing = files.filter((one) => !one.here).reduce((sum, one) => sum + one.size, 0)
    await route.fulfill({ json: { kits: [{ ...kit, files, missing, ready: false }] } })
  })

/** The floating notice of the page. */
export const notice = (page: Page) => page.getByRole('status').filter({ hasNotText: /^$/ }).last()

/** Choose in one of the page's lists (never the browser's own select): press the field, then
 * the option by its words. */
export async function choose(page: Page, field: import('@playwright/test').Locator, option: string | RegExp) {
  await field.click()
  await page.getByRole('option', typeof option === 'string' ? { name: option, exact: true } : { name: option }).click()
  await expect(page.getByRole('listbox')).toHaveCount(0)
}

/** A frame of the Video station (or 3D's picture), by its name. */
export const frameSlot = (page: Page, label: string) => page.getByRole('group', { name: label, exact: true })

/** Put a picture in work into a frame, by its seed (any seed: the first there is). */
export async function putFrame(page: Page, label: string, id?: string) {
  const slot = frameSlot(page, label)
  const change = slot.getByRole('button', { name: 'Change', exact: true })
  await ((await change.count()) ? change : slot.getByRole('button').first()).click()
  const picker = page.getByRole('dialog', { name: label, exact: true })
  // By its id where given: two pictures of the tray can have one seed.
  const tiles = picker.getByRole('button', { name: /^Seed / })
  await (id === undefined ? tiles : tiles.filter({ has: page.locator(`img[src*="${id}"]`) })).first().click()
  await expect(picker).toHaveCount(0)
  await expect(change).toBeVisible()
}

/** Take the picture out of a frame. */
export async function clearFrame(page: Page, label: string) {
  await frameSlot(page, label).getByRole('button', { name: 'Take the picture out' }).click()
}

/** A .zip, stored, of {name: text}. */
export function zipOf(files: Record<string, string>) {
  const parts: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text, 'utf8')
    const fileName = Buffer.from(name, 'utf8')
    const crc = crc32(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(fileName.length, 26)
    parts.push(local, fileName, data)
    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50, 0)
    entry.writeUInt16LE(20, 4)
    entry.writeUInt16LE(20, 6)
    entry.writeUInt32LE(crc, 16)
    entry.writeUInt32LE(data.length, 20)
    entry.writeUInt32LE(data.length, 24)
    entry.writeUInt16LE(fileName.length, 28)
    entry.writeUInt32LE(offset, 42)
    central.push(entry, fileName)
    offset += local.length + fileName.length + data.length
  }
  const size = central.reduce((sum, part) => sum + part.length, 0)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(Object.keys(files).length, 8)
  end.writeUInt16LE(Object.keys(files).length, 10)
  end.writeUInt32LE(size, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...parts, ...central, end])
}
