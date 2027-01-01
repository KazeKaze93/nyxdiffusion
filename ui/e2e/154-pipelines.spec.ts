import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

import { choose, clearTray, inApp, makeSheet, notice, open, ownSettings, results, settled, sheets } from './helpers'

// Pipelines: the picked drafts of one batch go through Hires fix, a preset of Adjust and export.

const BASE = '/nyxdiffusion'
const LOOK = { name: 'Evening', stack: { v: 1, steps: [{ op: 'grain', amount: 40, size: 1 }], parts: [] } }
let folder = ''

type Item = { id: string; state: string; version: string; file: { name: string; folder: string; sha: string } | null }
type Run = { id: string; sheet: string; state: string; items: Item[] }
const runs = async (request: APIRequestContext) => (await (await request.get(`${BASE}/runs`)).json()).runs as Run[]
const runOf = async (request: APIRequestContext, sheet: string) => (await runs(request)).find((run) => run.sheet === sheet)
const ended = (request: APIRequestContext, sheet: string) => expect.poll(async () => (await runOf(request, sheet))?.state, { timeout: 60_000 }).toBe('ended')

const steps = (change: { hires?: object; adjust?: object; export?: object } = {}) => ({
  hires: { on: false, how: { scale: 1.5, denoise: 0.35, upscaler: '', detail: false, steps: {} }, ...change.hires },
  adjust: { on: false, look: '', ...change.adjust },
  export: { on: true, settings: { format: 'jpeg', quality: 90, lossless: false, long_side: null, words: false, names: '{seed}-{n}' }, folder, ...change.export },
})
const start = (request: APIRequestContext, data: object) => request.post(`${BASE}/runs/start`, { data })

/** A batch of its own, as the page opens on it, with so many of its pictures picked. */
async function batch(request: APIRequestContext, name: string, count: number, picked: number[]) {
  await makeSheet(request, name, count)
  const [sheet] = await sheets(request)
  for (const at of picked) await request.post(`${BASE}/mark`, { data: { id: sheet.pictures[at].id, picked: true } })
  return sheet
}
const block = (page: Page, sheet: string) => page.locator(`section[data-sheet="${sheet}"]`)
const finish = (page: Page, sheet: string) => block(page, sheet).locator('[data-finish]')
const panel = (page: Page) => page.getByRole('region', { name: 'Finish the picked' })
const step = (page: Page, id: string) => panel(page).locator(`[data-step="${id}"]`)
const turn = (page: Page, name: string) => panel(page).getByRole('switch', { name, exact: true })

/** The steps the page begins with, instead of what another test left. */
const beginWith = (page: Page, set: object) => page.addInitScript((set) => localStorage.setItem('nyxdiffusion.pipelineSteps', JSON.stringify(set)), set)

test.beforeEach(async ({ page, request }) => {
  await settled(request)
  await clearTray(request)
  folder = mkdtempSync(join(tmpdir(), 'nyx-pipelines-'))
  await ownSettings(page)
  expect((await request.post(`${BASE}/adjust/looks/save`, { data: LOOK })).ok()).toBe(true)
})
test.afterEach(async ({ page, request }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' })
  for (const run of await runs(request)) {
    await request.post(`${BASE}/runs/stop`, { data: { run: run.id } })
    await request.post(`${BASE}/runs/cancel`, { data: { run: run.id } })
  }
  for (const { id } of (await (await request.get(`${BASE}/pipelines`)).json()).pipelines) await request.post(`${BASE}/pipelines/delete`, { data: { id } })
  await settled(request)
  rmSync(folder, { recursive: true, force: true })
})

test('[PIPE-018] only the picked drafts of one batch are done, and the same order sent twice is one', async ({ request }) => {
  const other = await batch(request, 'the batch beside', 1, [0])
  const sheet = await batch(request, 'four of a kind', 4, [0, 2, 3])
  const [a, , c, d] = sheet.pictures
  const before = (await (await request.get(`${BASE}/options`)).json()).finish
  const order = { key: 'once', sheet: sheet.id, ids: [a.id, c.id, d.id, other.pictures[0].id], steps: steps({ hires: { on: true, how: { scale: 2, denoise: 0.6, upscaler: '', detail: false, steps: {} } }, adjust: { on: true, look: 'Evening' } }) }
  const answers = await Promise.all([start(request, order), start(request, order)])
  for (const answer of answers) expect(answer.ok(), await answer.text()).toBe(true)
  expect((await answers[0].json()).run).toBe((await answers[1].json()).run)
  await ended(request, sheet.id)
  const run = (await runOf(request, sheet.id))!
  expect(run.items.map((item) => [item.id, item.state])).toEqual([[a.id, 'ready'], [c.id, 'ready'], [d.id, 'ready']])
  // The files are there, each what the run says of it, and no fourth one.
  expect(readdirSync(folder).sort()).toEqual(run.items.map((item) => item.file!.name).sort())
  for (const { file } of run.items) expect(createHash('sha256').update(readFileSync(join(folder, file!.name))).digest('hex')).toBe(file!.sha)
  const made = await Promise.all(run.items.map(async ({ id }) => (await (await request.get(`${BASE}/picture/versions?id=${id}`)).json()).versions as { made: string }[]))
  expect(made.map((versions) => versions.map((one) => one.made).sort())).toEqual(made.map(() => ['adjusted', 'draft', 'finished']))
  // The other batch and the settings of Hires fix in the tray are as they were.
  const theirs = (await (await request.get(`${BASE}/picture/versions?id=${other.pictures[0].id}`)).json()).versions
  expect(theirs).toHaveLength(1)
  expect((await (await request.get(`${BASE}/options`)).json()).finish).toEqual(before)
})

test('[PIPE-019] what stands in the way is said before the start, and nothing begins', async ({ request }) => {
  const sheet = await batch(request, 'refused', 2, [0])
  const ids = [sheet.pictures[0].id]
  const plan = async (set: object, more: object = {}) => (await request.post(`${BASE}/runs/plan`, { data: { sheet: sheet.id, ids, steps: set, ...more } })).json()
  expect(await plan(steps())).toMatchObject({ pictures: 1, stop: null, files: [expect.stringMatching(/-1\.jpg$/)], folder })
  expect(await plan(steps({ export: { on: false } }))).toMatchObject({ stop: 'nothing', why: 'Every step is off.' })
  expect(await plan(steps({ adjust: { on: true, look: 'No such' } }))).toMatchObject({ stop: 'preset' })
  expect(await plan(steps({ export: { folder: 'not/whole' } }))).toMatchObject({ stop: 'folder' })
  expect(await plan(steps(), { ids: [] })).toMatchObject({ stop: 'none' })
  expect(await plan(steps(), { ids: ['nothing-there'] })).toMatchObject({ stop: 'none' })
  const refused = await start(request, { key: 'no', sheet: sheet.id, ids, steps: steps({ adjust: { on: true, look: 'No such' } }) })
  expect(refused.status()).toBe(400)
  expect(await runOf(request, sheet.id)).toBeUndefined()
  // A file of that name is somebody's: the plan names another.
  const [name] = (await plan(steps())).files
  writeFileSync(join(folder, name), 'mine')
  expect((await plan(steps())).files[0]).not.toBe(name)
  await start(request, { key: 'yes', sheet: sheet.id, ids, steps: steps() })
  await ended(request, sheet.id)
  expect(readFileSync(join(folder, name), 'utf-8')).toBe('mine')
  expect(readdirSync(folder)).toHaveLength(2)
})

test('[PIPE-025] the drafts a run still needs are kept from the clearing of old batches', async ({ request }) => {
  const sheet = await batch(request, 'asked for and not made', 1, [])
  const { id } = sheet.pictures[0]
  await start(request, { key: 'kept', sheet: sheet.id, ids: [id], steps: steps(), hold: 30 })
  const run = (await runOf(request, sheet.id))!
  await request.post(`${BASE}/runs/stop`, { data: { run: run.id } })
  await request.post(`${BASE}/mark`, { data: { id, picked: false } })
  for (let n = 0; n < 14; n++) await makeSheet(request, `newer ${n}`, 1)
  expect((await sheets(request)).some((one) => one.id === sheet.id)).toBe(false)
  await request.post(`${BASE}/runs/go`, { data: { run: run.id } })
  await ended(request, sheet.id)
  expect((await runOf(request, sheet.id))!.items[0].state).toBe('ready')
  expect(readdirSync(folder)).toHaveLength(1)
})

test('[PIPE-020] from the button of a batch: the steps in the place of the prompt, what will be done, the run, what is ready', async ({ page, request }) => {
  await batch(request, 'another batch', 1, [0])
  const sheet = await batch(request, 'a pier in the fog', 3, [0, 1])
  await beginWith(page, steps({ hires: { on: true } }))
  await open(page)
  await results(page)
  await expect(finish(page, sheet.id)).toHaveText('Finish 2…')
  await finish(page, sheet.id).click()
  await expect(panel(page)).toBeVisible()
  await expect(page.getByLabel('Prompt', { exact: true })).toBeHidden()
  await expect(panel(page).locator('[data-chosen]')).toContainText('2 picked pictures of this batch')
  await expect(panel(page).locator('[data-chosen]')).toContainText('1 picture of other batches in the tray stays as it is.')
  await expect(panel(page).locator('[data-plan]')).toContainText('2 passes of Hires fix')
  await expect(panel(page).locator('[data-plan]')).toContainText('2 files')
  // Every step off: said, and the button does nothing.
  await turn(page, 'Hires fix').click()
  await turn(page, 'Export').click()
  await expect(panel(page).locator('[data-why]')).toHaveText('Every step is off.')
  await expect(panel(page).locator('[data-go]')).toHaveAttribute('aria-disabled', 'true')
  await turn(page, 'Hires fix').click()
  await turn(page, 'Export').click()
  await expect(panel(page).locator('[data-why]')).toHaveCount(0)
  // Esc gives the prompt back, and the steps are as they were left.
  await page.keyboard.press('Escape')
  await expect(panel(page)).toHaveCount(0)
  await expect(page.getByLabel('Prompt', { exact: true })).toBeVisible()
  await finish(page, sheet.id).click()
  await expect(panel(page).locator('[data-go]')).toHaveText('Finish 2')
  await expect(panel(page).locator('[data-go]')).not.toHaveAttribute('aria-disabled', 'true')
  await panel(page).locator('[data-go]').dblclick()
  await expect(panel(page).locator('[data-row][data-state="ready"]')).toHaveCount(2, { timeout: 60_000 })
  await expect(panel(page)).toContainText('2 of 2 ready')
  expect(readdirSync(folder)).toHaveLength(2)
  await expect(block(page, sheet.id).locator('[data-made="finished"]')).toHaveCount(2)
  // One more picked: the button says one, and the line says why not three.
  await block(page, sheet.id).locator('[data-tile]').nth(2).click()
  await expect(finish(page, sheet.id)).toHaveText('Finish 1…')
  await panel(page).locator('[data-more]').click()
  await expect(panel(page).locator('[data-chosen]')).toContainText('3 picked pictures of this batch')
  await expect(panel(page).locator('[data-fewer]')).toHaveText('2 are finished already and are not taken again.')
  await expect(panel(page).locator('[data-go]')).toHaveText('Finish 1')
})

test('[PIPE-021] one that failed is not counted as ready, and is tried again alone', async ({ page, request }) => {
  const sheet = await batch(request, 'a file in the way', 2, [0, 1])
  // A file stands where the folder should be.
  const wrong = join(folder, 'out')
  writeFileSync(wrong, 'a file')
  await beginWith(page, steps({ export: { folder: wrong } }))
  await open(page)
  await results(page)
  await finish(page, sheet.id).click()
  await panel(page).locator('[data-go]').click()
  await expect(panel(page).locator('[data-row][data-state="failed"]')).toHaveCount(2)
  await expect(panel(page)).toContainText('0 of 2 ready')
  await expect(panel(page)).toContainText('That folder cannot be written.')
  await expect(finish(page, sheet.id)).toHaveText('0 of 2 ready')
  rmSync(wrong)
  mkdirSync(wrong)
  await panel(page).locator('[data-retry]').click()
  await expect(panel(page)).toContainText('2 of 2 ready')
  await expect(panel(page).locator('[data-retry]')).toHaveCount(0)
  expect(readdirSync(wrong)).toHaveLength(2)
  expect(existsSync(join(wrong, 'x'))).toBe(false)
})

test('[PIPE-022] it stops after the present picture, and what is left goes on by a press or stays a draft', async ({ page, request }) => {
  const sheet = await batch(request, 'a long one', 4, [0, 1, 2, 3])
  await beginWith(page, steps({ hires: { on: true }, export: { on: false } }))
  await open(page)
  await results(page)
  await finish(page, sheet.id).click()
  await panel(page).locator('[data-go]').click()
  await panel(page).locator('[data-stop]').click()
  await expect(panel(page).locator('[data-goon]')).toBeVisible({ timeout: 30_000 })
  const waiting = await panel(page).locator('[data-row][data-state="waits"]').count()
  expect(waiting).toBeGreaterThan(0)
  await expect(panel(page)).toContainText(`${4 - waiting} of 4 ready`)
  // A page opened anew finds it standing as it was: nothing went on by itself.
  await page.reload()
  await results(page)
  await expect(finish(page, sheet.id)).toHaveText(`${4 - waiting} of 4 ready`)
  await finish(page, sheet.id).click()
  await panel(page).locator('[data-leave]').click()
  await expect(panel(page).locator('[data-row][data-state="skipped"]')).toHaveCount(waiting)
  await expect(panel(page)).toContainText(`${4 - waiting} of 4 ready`)
  await expect(panel(page)).toContainText('left as')
  await panel(page).locator('[data-more]').click()
  await expect(panel(page).locator('[data-go]')).toHaveText(`Finish ${waiting}`)
})

test('[PIPE-023] a run a restart cut is said over the results, and goes on by a press alone', async ({ page, request }) => {
  const sheet = await batch(request, 'cut in the middle', 2, [0, 1])
  let asked = ''
  const item = (at: number, state: string) => ({ id: sheet.pictures[at].id, set: 0, state, stage: '', hold: 0, why: '', version: '', file: null, took: 0, job: '' })
  const told = (state: string) => ({ runs: [{ id: 'r', sheet: sheet.id, name: 'Web', state, why: '', trial: '', stop: false, again: 1, sets: [steps({ hires: { on: true } })], items: [item(0, 'ready'), item(1, state === 'cut' ? 'waits' : 'ready')] }], pace: null, engine: true })
  await page.route('**/nyxdiffusion/runs', (route) => route.fulfill({ json: told('cut') }))
  await page.route('**/nyxdiffusion/runs/go', (route) => {
    asked = route.request().postData() ?? ''
    return route.fulfill({ json: told('ended') })
  })
  await open(page)
  await results(page)
  const cut = page.locator('[data-cut]')
  await expect(cut).toContainText('1 of 2 ready, 1 waits')
  expect(asked).toBe('')
  await cut.getByRole('button', { name: 'Show' }).click()
  await expect(cut).toHaveCount(0)
  await expect(panel(page)).toContainText('nothing goes on by itself')
  await panel(page).locator('[data-goon]').click()
  await expect(panel(page)).toContainText('2 of 2 ready')
  expect(JSON.parse(asked)).toMatchObject({ run: 'r' })
})

for (const colorScheme of ['dark', 'light'] as const)
  test(`[PIPE-024] in the smallest window the steps, the plan and the start are all reached (${colorScheme})`, async ({ page, request }) => {
    await page.setViewportSize({ width: 960, height: 520 })
    await page.emulateMedia({ colorScheme })
    const sheet = await batch(request, 'a small window', 3, [0, 1, 2])
    await beginWith(page, steps({ hires: { on: true }, adjust: { on: true, look: 'Evening' } }))
    await open(page)
    await inApp(page)
    await results(page)
    const box = (await finish(page, sheet.id).boundingBox())!
    const line = (await block(page, sheet.id).boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(line.x)
    expect(box.x + box.width).toBeLessThanOrEqual(line.x + line.width)
    await finish(page, sheet.id).click()
    for (const id of ['hires', 'adjust', 'export']) {
      await step(page, id).locator('button[aria-expanded]').click()
      await expect(step(page, id).locator('button[aria-expanded="true"]')).toBeVisible()
    }
    await panel(page).locator('[data-plan]').scrollIntoViewIfNeeded()
    await expect(panel(page).locator('[data-plan]')).toBeInViewport()
    await expect(panel(page).locator('[data-go]')).toBeInViewport()
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0)
  })

const pipeline = (request: APIRequestContext, name: string, set: object, pinned = true) => request.post(`${BASE}/pipelines/save`, { data: { name, steps: set, pinned } })
const pinnedOne = (page: Page, sheet: string, name: string) => block(page, sheet).locator(`[data-pinned="${name}"]`)
const row = (page: Page) => panel(page).getByRole('group', { name: 'Pipeline', exact: true })

test('[PIPE-027] steps are saved under a name, pinned to the batches, called otherwise, deleted and brought back', async ({ page, request }) => {
  const sheet = await batch(request, 'to be saved', 2, [0])
  await beginWith(page, steps())
  await open(page)
  await results(page)
  await finish(page, sheet.id).click()
  await row(page).locator('[data-save]').click()
  const window = page.getByRole('dialog', { name: 'Save the pipeline' })
  await expect(window).toContainText('JPEG')
  await window.getByLabel('Name', { exact: true }).fill('Web post')
  await window.getByLabel('Name', { exact: true }).press('Enter')
  await expect(window).toHaveCount(0)
  await expect(pinnedOne(page, sheet.id, 'Web post')).toHaveText('Web post1')
  // Changed steps are said to be so, and the saved ones come back by choosing it again.
  await turn(page, 'Hires fix').click()
  await expect(row(page).getByRole('combobox')).toHaveText('Web post · changed')
  await expect(row(page).getByRole('button', { name: 'Unpin' })).toBeVisible()
  await row(page).getByRole('button', { name: 'Unpin' }).click()
  await expect(pinnedOne(page, sheet.id, 'Web post')).toHaveCount(0)
  await row(page).getByRole('button', { name: 'Rename' }).click()
  const other = page.getByRole('dialog', { name: 'Rename the pipeline' })
  await other.getByLabel('Name', { exact: true }).fill('For the web')
  await other.locator('[data-keep]').click()
  await expect(row(page).getByRole('combobox')).toHaveText('For the web · changed')
  await row(page).getByRole('button', { name: 'Delete' }).click()
  await expect(panel(page)).toContainText('Save these steps under a name')
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await expect(row(page).getByRole('combobox')).toHaveText('For the web · changed')
  // Three are pinned at most, and the window says so.
  for (const name of ['One', 'Two', 'Three']) expect((await pipeline(request, name, steps())).ok()).toBe(true)
  expect((await pipeline(request, 'Four', steps())).status()).toBe(400)
  await page.reload()
  await results(page)
  await expect(block(page, sheet.id).locator('[data-pinned]')).toHaveCount(3)
  await finish(page, sheet.id).click()
  await row(page).locator('[data-save]').click()
  await expect(window).toContainText('3 of 3 are pinned')
  await expect(window.getByRole('checkbox')).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(window).toHaveCount(0)
  await expect(panel(page)).toBeVisible()
  await choose(page, row(page).getByRole('combobox'), 'Two')
  await expect(row(page).getByRole('combobox')).toHaveText('Two')
})

test('[PIPE-028] a pinned pipeline begins by one press and is taken back for 5 seconds', async ({ page, request }) => {
  const sheet = await batch(request, 'one press', 3, [0, 2])
  await pipeline(request, 'Web', steps())
  await open(page)
  await results(page)
  await pinnedOne(page, sheet.id, 'Web').click()
  await expect(notice(page)).toContainText('2 pictures go through “Web” in 5 seconds.')
  await expect(pinnedOne(page, sheet.id, 'Web')).toBeDisabled()
  await notice(page).getByRole('button', { name: 'Take back' }).click()
  await expect(pinnedOne(page, sheet.id, 'Web')).toHaveText('Web2')
  expect(await runOf(request, sheet.id)).toBeUndefined()
  // Picked by hand, they stay picked.
  expect((await sheets(request))[0].pictures.map((one) => one.picked)).toEqual([true, false, true])
  await pinnedOne(page, sheet.id, 'Web').click()
  await ended(request, sheet.id)
  expect(readdirSync(folder)).toHaveLength(2)
  await expect(finish(page, sheet.id)).toHaveText('2 of 2 ready')
})

test('[PIPE-029] a pinned pipeline that cannot begin opens its steps with the reason', async ({ page, request }) => {
  const sheet = await batch(request, 'no such preset', 1, [0])
  await pipeline(request, 'Lost', steps({ adjust: { on: true, look: 'Gone' } }))
  await open(page)
  await results(page)
  await pinnedOne(page, sheet.id, 'Lost').click()
  await expect(panel(page).locator('[data-why]')).toContainText('The preset “Gone” is not here any more.')
  await expect(row(page).getByRole('combobox')).toHaveText('Lost')
  expect(await runOf(request, sheet.id)).toBeUndefined()
  await turn(page, 'Adjust preset').click()
  await panel(page).locator('[data-go]').click()
  await ended(request, sheet.id)
})

test('[PIPE-030] a trial on one picture is shown beside its draft, counts when it is kept, and the others follow', async ({ page, request }) => {
  const sheet = await batch(request, 'one first', 3, [0, 1, 2])
  const [, second] = sheet.pictures
  await beginWith(page, steps({ hires: { on: true } }))
  await open(page)
  await results(page)
  await finish(page, sheet.id).click()
  await panel(page).locator('[data-chosen] button').nth(1).click()
  await expect(panel(page).locator('[data-chosen] button').nth(1)).toHaveAttribute('aria-pressed', 'true')
  await panel(page).locator('[data-trial]').click()
  await expect(panel(page)).toContainText('The trial is ready', { timeout: 30_000 })
  await expect(finish(page, sheet.id)).toHaveText('Look at the trial')
  expect((await runOf(request, sheet.id))!.items.map((item) => item.id)).toEqual([second.id])
  expect(readdirSync(folder)).toHaveLength(1)
  // Large, the two beside each other, and back.
  await panel(page).locator('[data-look]').click()
  await expect(page.getByText('Side by side').first()).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(panel(page)).toContainText('The trial is ready')
  const { version } = (await runOf(request, sheet.id))!.items[0]
  await panel(page).locator('[data-accept]').click()
  await ended(request, sheet.id)
  const run = (await runOf(request, sheet.id))!
  expect(run.items).toHaveLength(3)
  expect(run.items.find((item) => item.id === second.id)!.version).toBe(version)
  expect((await (await request.get(`${BASE}/picture/versions?id=${second.id}`)).json()).versions).toHaveLength(2)
  expect(readdirSync(folder)).toHaveLength(3)
})

test('[PIPE-031] another export keeps the trial and writes its file anew; another Hires fix asks for a new trial', async ({ page, request }) => {
  const sheet = await batch(request, 'changed after', 2, [0, 1])
  const [first] = sheet.pictures
  await beginWith(page, steps({ hires: { on: true } }))
  await open(page)
  await results(page)
  await finish(page, sheet.id).click()
  await panel(page).locator('[data-trial]').click()
  await panel(page).locator('[data-change]').click({ timeout: 30_000 })
  await expect(panel(page).locator('[data-plan]')).toContainText('The trial counts: it is not made again.')
  await expect(panel(page).locator('[data-go]')).toHaveText('Finish the other 1')
  await expect(panel(page).locator('[data-trial]')).toHaveCount(0)
  // Another strength: the trial does not count, and nothing may be kept by it.
  await step(page, 'hires').locator('button[aria-expanded]').click()
  const strength = step(page, 'hires').getByRole('textbox', { name: 'Denoising strength', exact: true }).or(step(page, 'hires').getByRole('spinbutton', { name: 'Denoising strength', exact: true })).first()
  await strength.fill('0.5')
  await strength.press('Enter')
  await expect(panel(page).locator('[data-plan]')).toContainText('The trial had other settings')
  await expect(panel(page).locator('[data-go]')).toHaveText('Finish 2')
  await expect(panel(page).locator('[data-trial]')).toBeVisible()
  await strength.fill('0.35')
  await strength.press('Enter')
  // Another format alone: the picture is not made again.
  await step(page, 'export').locator('button[aria-expanded]').click()
  await step(page, 'export').getByRole('radio', { name: 'PNG' }).click()
  await expect(panel(page).locator('[data-plan]')).toContainText('The trial counts: only its file is written anew.')
  await panel(page).locator('[data-go]').click()
  await ended(request, sheet.id)
  expect((await (await request.get(`${BASE}/picture/versions?id=${first.id}`)).json()).versions).toHaveLength(2)
  // The first file is the user's by now and stays; the two others are as asked at last.
  expect(readdirSync(folder).map((name) => name.split('.').pop()).sort()).toEqual(['jpg', 'png', 'png'])
})

test('[PIPE-032] a trial given up leaves nothing to do, and the steps are there again', async ({ page, request }) => {
  const sheet = await batch(request, 'given up', 2, [0, 1])
  await request.post(`${BASE}/runs/start`, { data: { key: 'held', sheet: sheet.id, ids: [sheet.pictures[0].id], steps: steps({ hires: { on: true } }), trial: true, hold: 30 } })
  await beginWith(page, steps({ hires: { on: true } }))
  await open(page)
  await results(page)
  await finish(page, sheet.id).click()
  await expect(panel(page)).toContainText('Trial on one picture')
  await panel(page).locator('[data-cancel]').click()
  await expect(panel(page).locator('[data-go]')).toHaveText('Finish 2')
  expect(await runOf(request, sheet.id)).toBeUndefined()
  expect(readdirSync(folder)).toHaveLength(0)
})

const tile = (page: Page, sheet: string, at: number) => block(page, sheet).locator('.tile-box').nth(at)

test('[PIPE-033] T takes a draft and finishes it by the pinned pipeline, and T again takes it back as it was', async ({ page, request }) => {
  const sheet = await batch(request, 'taken by a key', 2, [1])
  await pipeline(request, 'Web', steps())
  await open(page)
  await results(page)
  await tile(page, sheet.id, 0).hover()
  await expect(tile(page, sheet.id, 0).getByRole('button', { name: 'Take and finish: Web' })).toBeVisible()
  await page.keyboard.press('t')
  await expect(tile(page, sheet.id, 0).locator('[data-run-mark="waits"]')).toBeVisible()
  await expect(tile(page, sheet.id, 0).locator('[data-tile]')).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('t')
  await expect(tile(page, sheet.id, 0).locator('[data-run-mark]')).toHaveCount(0)
  // It was not picked before, and is not now; the other one is as it was.
  await expect(tile(page, sheet.id, 0).locator('[data-tile]')).toHaveAttribute('aria-pressed', 'false')
  await expect(tile(page, sheet.id, 1).locator('[data-tile]')).toHaveAttribute('aria-pressed', 'true')
  expect(await runOf(request, sheet.id)).toBeUndefined()
  // By the button, and this time it is made: that one alone.
  await tile(page, sheet.id, 0).getByRole('button', { name: 'Take and finish: Web' }).click()
  await ended(request, sheet.id)
  expect((await runOf(request, sheet.id))!.items.map((item) => item.id)).toEqual([sheet.pictures[0].id])
  expect(readdirSync(folder)).toHaveLength(1)
  // Made already: said, and nothing begins.
  await tile(page, sheet.id, 0).hover()
  await page.keyboard.press('t')
  await expect(notice(page)).toContainText('This picture is finished already or being made.')
  expect((await runOf(request, sheet.id))!.state).toBe('ended')
})

test('[PIPE-034] a plain pick starts nothing, and without settings T opens the steps', async ({ page, request }) => {
  const sheet = await batch(request, 'picked by hand', 2, [])
  await page.route('**/nyxdiffusion/pipelines', (route) => route.fulfill({ json: { pipelines: [], last: null } }))
  await open(page)
  await results(page)
  await tile(page, sheet.id, 1).locator('[data-tile]').click()
  await expect(finish(page, sheet.id)).toHaveText('Finish 1…')
  expect(await runOf(request, sheet.id)).toBeUndefined()
  await expect(panel(page)).toHaveCount(0)
  await tile(page, sheet.id, 0).hover()
  await page.keyboard.press('t')
  await expect(panel(page).locator('[data-go]')).toHaveText('Finish 2')
  expect(await runOf(request, sheet.id)).toBeUndefined()
  // In a field it is a letter.
  await page.keyboard.press('Escape')
  await page.getByLabel('Prompt', { exact: true }).fill('')
  await page.getByLabel('Prompt', { exact: true }).press('t')
  await expect(page.getByLabel('Prompt', { exact: true })).toHaveValue('t')
  await expect(panel(page)).toHaveCount(0)
})

const versions = async (request: APIRequestContext, id: string) => (await (await request.get(`${BASE}/picture/versions?id=${id}`)).json()).versions as { id: string; made: string }[]

test('[PIPE-036] again on these files makes new ones beside the old, with the settings of now or of that time', async ({ page, request }) => {
  const sheet = await batch(request, 'made twice', 2, [0, 1])
  const ids = sheet.pictures.map((picture) => picture.id)
  await start(request, { key: 'first', sheet: sheet.id, ids, steps: steps({ adjust: { on: true, look: 'Evening' } }) })
  await ended(request, sheet.id)
  const old = readdirSync(folder)
  const first = (await runOf(request, sheet.id))!.id
  // The preset is another one since, and the format too.
  await request.post(`${BASE}/adjust/looks/save`, { data: { ...LOOK, stack: { ...LOOK.stack, steps: [{ op: 'saturation', saturation: 30 }] } } })
  const now = steps({ adjust: { on: true, look: 'Evening' } })
  await beginWith(page, { ...now, export: { ...now.export, settings: { ...now.export.settings, format: 'png' } } })
  await open(page)
  await results(page)
  await finish(page, sheet.id).click()
  await panel(page).locator('[data-again]').click()
  const dialog = page.getByRole('dialog', { name: 'Again on these files' })
  await expect(dialog.locator('[data-changed]')).toContainText('JPEG → PNG')
  await expect(dialog.locator('[data-changed]')).toContainText('Preset Evening')
  await expect(dialog.locator('[data-files]')).toContainText('.png')
  await dialog.getByRole('radio', { name: 'With the settings of that time' }).check()
  await expect(dialog.locator('[data-files]')).toContainText('.jpg')
  await expect(dialog.locator('[data-files]')).not.toContainText(old[0])
  await dialog.locator('[data-again-go]').click()
  await expect(dialog).toHaveCount(0)
  await expect.poll(async () => (await runOf(request, sheet.id))?.id).not.toBe(first)
  await ended(request, sheet.id)
  const all = readdirSync(folder)
  expect(all).toHaveLength(4)
  for (const name of old) expect(all).toContain(name)
  expect(all.every((name) => name.endsWith('.jpg'))).toBe(true)
  // The preset was the one of that time: grain, and no colour.
  const newest = (await runOf(request, sheet.id))!.items.find((item) => item.id === ids[0])!.version
  const { holds } = await (await request.post(`${BASE}/adjust/copy`, { data: { from: newest } })).json()
  expect(holds).toMatchObject({ colour: [], grain: ['grain'] })
})

test('[PIPE-037] colour and grain are copied to others over their own edits, and taken back in one press', async ({ page, request }) => {
  const sheet = await batch(request, 'one light for all', 3, [1])
  const [from, to, other] = sheet.pictures
  const keep = async (id: string, list: object[]) => {
    const answer = await request.post(`${BASE}/adjust/keep`, { data: { id, source: id, stack: { v: 1, steps: list, parts: [] } } })
    expect(answer.ok(), await answer.text()).toBe(true)
  }
  await request.post(`${BASE}/mark`, { data: { id: from.id, picked: true } })
  await keep(from.id, [{ op: 'saturation', saturation: 40 }, { op: 'vignette', amount: -50 }, { op: 'grain', amount: 30, size: 1 }])
  await keep(to.id, [{ op: 'clarity', amount: 25 }])
  await open(page)
  await results(page)
  await tile(page, sheet.id, 0).locator('[data-tile]').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Copy edits to others…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Copy edits to others' })
  await expect(dialog.locator('[data-parts]')).toContainText('Saturation')
  await expect(dialog.locator('[data-parts]')).toContainText('stay with their own picture')
  await expect(dialog.locator('[data-after]')).toBeVisible()
  // The picked one is chosen; nothing is kept by looking.
  await expect(dialog.locator('[data-copy-go]')).toHaveText('Copy to 1 picture')
  expect(await versions(request, to.id)).toHaveLength(2)
  await dialog.getByRole('checkbox', { name: /Grain/ }).uncheck()
  await dialog.locator('[data-copy-go]').click()
  await expect(notice(page)).toContainText('Copied to 1 picture: Colour.')
  expect(await versions(request, to.id)).toHaveLength(3)
  expect(await versions(request, other.id)).toHaveLength(1)
  const final = async () => ((await sheets(request)).find((one) => one.id === sheet.id)!.pictures.find((picture) => picture.id === to.id)! as unknown as { final: string }).final
  const look = await (await request.post(`${BASE}/adjust/copy`, { data: { from: await final(), to: other.id, parts: ['colour'], look: true } })).json()
  // Its own clarity is still there, the colour came, the vignette and the grain did not.
  expect(look.holds).toEqual({ colour: ['saturation'], grain: [], left: 1 })
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await expect.poll(async () => (await versions(request, to.id)).length).toBe(2)
})

test('[PIPE-038] a copy of edits with nothing to copy, or from or to a picture that is gone, is refused', async ({ request }) => {
  const sheet = await batch(request, 'nothing there', 2, [])
  const [from, to] = sheet.pictures
  const copy = (data: object) => request.post(`${BASE}/adjust/copy`, { data: { from: from.id, to: to.id, parts: ['colour', 'grain'], ...data } })
  expect((await copy({})).status()).toBe(400)
  expect((await copy({ from: 'gone' })).status()).toBe(404)
  expect((await copy({ to: 'gone' })).status()).toBe(404)
  expect(await versions(request, to.id)).toHaveLength(1)
  // A draft nobody adjusted is not a copy's to take back.
  expect(await (await request.post(`${BASE}/adjust/copy/undo`, { data: { versions: [to.id] } })).json()).toEqual({ taken: 0, left: 0 })
})
