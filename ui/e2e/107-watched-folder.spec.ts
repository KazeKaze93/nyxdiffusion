import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { crc32, deflateSync } from 'node:zlib'

import { expect, test, type Page } from '@playwright/test'

import { choose, chooseFolder, current, goTo, inApp, makeSheet, open, ownSettings, results, settled, sheets, station, withTheModelInUse } from './helpers'

// The watched folder: new pictures of one folder go through Hires fix or a preset of Adjust.

const sign = (page: Page) => page.locator('[data-watched]')
const opener = (page: Page) => sign(page).getByRole('button', { name: /^Watched folder/ })
const block = (page: Page) => page.getByRole('dialog', { name: 'Watched folder' })
const count = (page: Page, key: 'waiting' | 'done' | 'failed') => block(page).locator(`[data-count="${key}"] dd`)
const field = (page: Page) => block(page).getByRole('group', { name: 'Folder', exact: true })

/** A small picture of one colour, unlike the others made here. */
function png(seed: number, side = 64, words = '') {
  const row = Buffer.alloc(1 + side * 3)
  for (let x = 0; x < side; x++) row.set([(seed * 53) % 256, (seed * 97 + x) % 256, 120], 1 + x * 3)
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
    const out = Buffer.alloc(8 + data.length + 4)
    out.writeUInt32BE(data.length, 0)
    body.copy(out, 4)
    out.writeUInt32BE(crc32(body), 8 + data.length)
    return out
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(side, 0)
  head.writeUInt32BE(side, 4)
  head.set([8, 2, 0, 0, 0], 8)
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), ...(words ? [chunk('tEXt', Buffer.from(`parameters\0${words}`, 'latin1'))] : []), chunk('IDAT', deflateSync(Buffer.concat(Array(side).fill(row)))), chunk('IEND', Buffer.alloc(0))])
}

// Outside the repository: its own folder and all in it are refused.
let folder = ''
let seed = 0
const put = (name: string) => writeFileSync(join(folder, name), png(++seed))
test.beforeEach(async ({ page, request }) => {
  await request.post('/nyxdiffusion/watching/end', { data: {} })
  folder = mkdtempSync(join(tmpdir(), 'nyx-watched-'))
  await ownSettings(page)
})
test.afterEach(async ({ page, request }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' })
  await request.post('/nyxdiffusion/watching/end', { data: {} })
  await settled(request)
  rmSync(folder, { recursive: true, force: true })
})

/** The block, opened by the quick search. */
async function setUp(page: Page) {
  await inApp(page) // a folder is chosen in the app's window only
  await page.keyboard.press('Control+k')
  await page.keyboard.type('watched')
  await page.getByRole('option', { name: /^Watched folder…/ }).click()
}

type Found = { total: number; pictures: { id: string }[] }
const watched = async (page: Page) => (await (await page.request.post('/nyxdiffusion/library/search', { data: { source: 'watched' } })).json()) as Found

test('from Hires fix for a folder: only new ones, the results in the Library alone, nothing else moves', async ({ page, request }) => {
  put('old one.png')
  put('old two.png')
  await makeSheet(request, 'a pier at dawn', 1)
  // The way in stands over the tray, which has something in it then.
  await request.post('/nyxdiffusion/mark', { data: { id: (await sheets(request))[0].pictures[0].id, picked: true } })
  const [drafts, before] = [(await sheets(request)).map((sheet) => sheet.id), (await watched(page)).total]
  await open(page)
  await results(page)
  // Nothing of it stands in the bar before it is asked for.
  await expect(sign(page)).toHaveCount(0)
  await page.getByRole('button', { name: /^Hires fix: / }).click()
  await inApp(page)
  await page.getByRole('button', { name: 'Hires fix for a folder…' }).click()
  await page.getByRole('button', { name: 'Watch the folder for new pictures…' }).click()
  await expect(block(page)).toBeVisible()
  await chooseFolder(page, field(page), folder)
  await expect(block(page)).toContainText('There are 2 pictures in it already.')
  await expect(block(page).getByRole('radio', { name: 'Only new ones' })).toBeChecked()
  await block(page).getByRole('button', { name: 'Turn on' }).click()
  await expect(sign(page)).toHaveAttribute('data-watched', 'on')
  await expect(block(page)).toContainText('Waiting for new pictures.')
  await expect(block(page).locator('[data-folder]')).toHaveAttribute('data-folder', folder)

  await page.keyboard.press('Escape')
  await expect(block(page)).toHaveCount(0)
  put('new one.png')
  await expect.poll(async () => (await watched(page)).total, { timeout: 30_000 }).toBe(before + 1)
  await opener(page).click()
  await expect(count(page, 'done')).toHaveText('1')
  await expect(count(page, 'waiting')).toHaveText('0')
  // The station, the drafts and the tray are as they were.
  await expect(current(page)).toHaveText('Generate')
  expect((await sheets(request)).map((sheet) => sheet.id)).toEqual(drafts)
  await expect(page.getByRole('status').filter({ hasText: /batch|Hires fix/ })).toHaveCount(0)

  await block(page).getByRole('button', { name: 'View in Library' }).click()
  await expect(current(page)).toHaveText('Library')
  await expect(page.locator('[data-found]')).toHaveCount(before + 1)
  // The next one comes in by itself while they are looked at.
  put('new two.png')
  await expect(page.locator('[data-found]')).toHaveCount(before + 2, { timeout: 30_000 })
})

test('those already there too, one that cannot be read named with its reason, and turning off', async ({ page }) => {
  put('a.png')
  writeFileSync(join(folder, 'broken.png'), 'not a picture')
  const before = (await watched(page)).total
  await open(page)
  await setUp(page)
  await chooseFolder(page, field(page), folder)
  await block(page).getByRole('radio', { name: 'These 2 too' }).click()
  await block(page).getByRole('button', { name: 'Turn on' }).click()
  await expect(count(page, 'done')).toHaveText('1', { timeout: 30_000 })
  // Waited for as one still being written, then said (watching.rs, PATIENCE).
  await expect(count(page, 'failed')).toHaveText('1', { timeout: 60_000 })
  const left = block(page).getByRole('list', { name: 'Left out' })
  await expect(left).toContainText('broken.png')
  await expect(left).toContainText('Cannot be opened as a picture')
  await block(page).getByRole('button', { name: 'Turn off' }).click()
  await expect(sign(page)).toHaveCount(0)
  // What is done stays.
  expect((await watched(page)).total).toBe(before + 1)
})

test('[GEN-081] a picture whose checkpoint is not here is done with the one of the watch, and that is said', async ({ page, request }) => {
  await withTheModelInUse(request)
  await open(page)
  await setUp(page)
  await chooseFolder(page, field(page), folder)
  await block(page).getByRole('button', { name: 'Turn on' }).click()
  await expect(sign(page)).toHaveAttribute('data-watched', 'on')
  writeFileSync(join(folder, 'theirs.png'), png(++seed, 64, 'a pier\nSteps: 20, Sampler: Euler a, CFG scale: 6, Seed: 5, Size: 64x64, Model: someones_xl'))
  await expect(count(page, 'done')).toHaveText('1', { timeout: 30_000 })
  const said = block(page).getByRole('region', { name: 'Done otherwise' })
  await expect(said).toContainText('theirs.png')
  await expect(said).toContainText('The checkpoint someones_xl is not here: fake-a was used.')
})

test('[GEN-118] the checkpoint chosen in Model is the one of the watch, though nothing was made with it, and is named before Turn on', async ({ page, request }) => {
  // The last picture is of another one: that is what the engine calls its model.
  await makeSheet(request, 'a pier before the watch', 1)
  await open(page)
  await choose(page, page.getByRole('combobox', { name: 'Model', exact: true }), /fake-b/)
  await setUp(page)
  await chooseFolder(page, field(page), folder)
  await expect(block(page)).toContainText('Pictures whose checkpoint is not here or not named are done with fake-b.')
  await block(page).getByRole('button', { name: 'Turn on' }).click()
  await expect(sign(page)).toHaveAttribute('data-watched', 'on')
  writeFileSync(join(folder, 'theirs.png'), png(++seed, 64, 'a pier\nSteps: 20, Sampler: Euler a, CFG scale: 6, Seed: 5, Size: 64x64, Model: someones_xl'))
  put('no data.png')
  writeFileSync(join(folder, 'own.png'), png(++seed, 64, 'a pier\nSteps: 20, Sampler: Euler a, CFG scale: 6, Seed: 5, Size: 64x64, Model: fake-a'))
  await expect(count(page, 'done')).toHaveText('3', { timeout: 60_000 })
  await expect(block(page).getByRole('region', { name: 'Done otherwise' })).toContainText('The checkpoint someones_xl is not here: fake-b was used.')
  const found = (await (await request.post('/nyxdiffusion/library/search', { data: { source: 'watched' } })).json()) as { pictures: { params: { model: string } }[] }
  // A picture taken in keeps the name it came with.
  const models = found.pictures.slice(0, 3).map((one) => one.params.model.replace('.safetensors', '')).sort()
  expect(models).toEqual(['fake-a', 'fake-b', 'someones_xl'])
})

test('[GEN-118] a checkpoint that went meanwhile is refused in words, and none is put in its place', async ({ page, request }) => {
  await open(page)
  await inApp(page)
  const answer = await request.post('/nyxdiffusion/watching/begin', { data: { folder, how: {}, prompt: '', model: 'gone.safetensors' } })
  expect([answer.status(), (await answer.json()).error]).toEqual([400, 'The checkpoint gone.safetensors is not here any more. Choose another one.'])
  expect((await (await request.get('/nyxdiffusion/watching')).json()).state).toBe('off')
})

test('a preset of Adjust; the pause is one press in the bar, and the watch goes on from there', async ({ page, request }) => {
  const stack = { v: 1, steps: [{ op: 'grain', amount: 40, size: 1 }], parts: [] }
  expect((await request.post('/nyxdiffusion/adjust/looks/save', { data: { name: 'Brighter 107', stack } })).ok()).toBe(true)
  const before = (await watched(page)).total
  await open(page)
  await setUp(page)
  await chooseFolder(page, field(page), folder)
  await block(page).getByRole('radio', { name: 'Preset of Adjust' }).click()
  // Why it cannot be switched on yet stands beside the button.
  await expect(block(page).getByRole('button', { name: 'Turn on' })).toBeDisabled()
  await expect(block(page)).toContainText('Choose a preset first.')
  await block(page).getByRole('combobox', { name: 'Preset' }).click()
  await page.getByRole('option', { name: 'Brighter 107' }).click()
  await block(page).getByRole('button', { name: 'Turn on' }).click()
  await expect(block(page)).toContainText('Preset “Brighter 107” of Adjust')
  await page.keyboard.press('Escape')
  await sign(page).getByRole('button', { name: 'Pause the watched folder' }).click()
  await expect(sign(page)).toHaveAttribute('data-watched', 'paused')
  put('while paused.png')
  await opener(page).click()
  await page.waitForTimeout(5_000) // two looks at the folder: none is taken
  await expect(count(page, 'done')).toHaveText('0')
  await block(page).getByRole('button', { name: 'Resume' }).click()
  await expect(count(page, 'done')).toHaveText('1', { timeout: 30_000 })
  expect((await watched(page)).total).toBe(before + 1)
  await request.post('/nyxdiffusion/adjust/looks/delete', { data: { name: 'Brighter 107' } })
})

test('a folder of the program and one that is not there are refused in words', async ({ page }) => {
  await open(page)
  await setUp(page)
  const on = block(page).getByRole('button', { name: 'Turn on' })
  await chooseFolder(page, field(page), resolve('e2e'))
  await expect(block(page).getByRole('alert')).toContainText('NyxDiffusion keeps its own files in this folder')
  await expect(on).toBeDisabled()
  await chooseFolder(page, field(page), join(folder, 'nowhere'))
  await expect(block(page).getByRole('alert')).toContainText('There is no such folder.')
  await expect(on).toBeDisabled()
  await chooseFolder(page, field(page), folder)
  await expect(block(page).getByRole('alert')).toHaveCount(0)
  await expect(on).toBeEnabled()
})

// How each state looks, the answers of the server being given here.
const TOLD = {
  state: 'on', why: '', folder: 'D:\\Pictures\\Incoming from the camera and the phone\\2026', kind: 'finish', look: '', how: { scale: 1.5, denoise: 0.35, upscaler: '', detail: false, steps: {} }, model: 'one.safetensors',
  waiting: 18, done: 42, failed: 0, left: [], leftAll: 0, now: { name: 'portrait_024.png', job: 'w-1', progress: 0.46 }, held: false, engine: true,
}
const FAILED = [
  { name: 'portrait_027.png', why: 'The engine ran out of memory on the graphics card.', failed: true },
  { name: 'portrait_026.png', why: 'unread', failed: true },
  { name: 'scan.tiff.png', why: 'large', failed: false },
  { name: 'portrait_001 copy.png', why: 'old', failed: false },
]
const NOTED = [
  { name: 'from another computer.png', notes: { gone: 'someones_model_xl.safetensors' } },
  { name: 'two people.png', notes: { why: ['The picture has regions, which cannot go in tiles.'] } },
  { name: 'three people.png', notes: { said: 'The engine ran out of memory on the graphics card.' } },
]
const STATES: [string, Record<string, unknown>, string, string[]][] = [
  ['work', {}, 'Watching', ['46%', 'portrait_024.png']],
  ['held', { now: null, held: true }, 'Watching', ['Your own job is running. The folder resumes when it ends.']],
  ['engine', { now: null, held: true, engine: false }, 'Watching', ['Waiting for the engine.']],
  ['pausing', { state: 'pausing' }, 'Pausing', ['This picture will be finished.']],
  ['restart', { state: 'paused', why: 'restart', now: null }, 'Paused', ['NyxDiffusion was started again. Go on with the folder?']],
  ['folder', { state: 'stopped', why: 'folder', now: null }, 'Stopped', ['The folder is not available', 'Then press Resume.']],
  ['own', { state: 'stopped', why: 'own', now: null }, 'Stopped', ['NyxDiffusion saves files into this folder', 'Settings › Storage']], // [STORAGE-023]
  ['disk', { state: 'stopped', why: 'disk', now: null }, 'Stopped', ['Not enough disk space']],
  ['model', { state: 'stopped', why: 'model', now: null }, 'Stopped', ['Hires fix has no model', 'one.safetensors is not here any more.']],
  ['noted', { noted: NOTED, notedAll: 3 }, 'Watching', ['Done otherwise', 'Hires fix is done, what follows it is not: The engine ran out of memory', 'The checkpoint someones_model_xl.safetensors is not here: one was used.', 'Not in tiles: regions.']], // [GEN-081]
  ['errors', { state: 'stopped', why: 'errors', now: null, failed: 2, left: FAILED, leftAll: 204 }, 'Stopped', ['Three pictures failed in a row', 'ran out of memory', 'Cannot be opened as a picture', 'Larger than 64 MB', 'A copy of a picture that was in the folder before', 'and 200 more']],
]
const answers = async (page: Page, told: Record<string, unknown>) => {
  const now = { ...TOLD, ...told }
  await page.route('**/nyxdiffusion/watching', (route) => route.fulfill({ json: now }))
  await page.route('**/nyxdiffusion/watching/*', (route) => {
    const what = route.request().url().split('/').pop()
    Object.assign(now, what === 'end' ? { state: 'off' } : what === 'pause' ? { state: 'paused', now: null, why: '' } : { state: 'on', why: '' })
    return route.fulfill({ json: now })
  })
}

for (const [name, told, word, said] of STATES)
  test(`how it stands: ${name}`, async ({ page }) => {
    await answers(page, told)
    await page.setViewportSize({ width: 960, height: 520 })
    await open(page)
    // At every station, the pause only while it is on.
    await goTo(page, 'Audio')
    await expect(opener(page)).toHaveAccessibleName(`Watched folder: ${word}`)
    await expect(sign(page).getByRole('button', { name: 'Pause the watched folder' })).toHaveCount(word === 'Watching' ? 1 : 0)
    await opener(page).click()
    for (const one of said) await expect(block(page)).toContainText(one)
    // All of it in the smallest window, the buttons reached.
    const box = (await block(page).boundingBox())!
    expect(box.x >= 0 && box.y >= 0 && box.x + box.width <= 960 && box.y + box.height <= 520).toBe(true)
    await expect(block(page).getByRole('button', { name: word === 'Watching' ? 'Pause' : 'Resume', exact: true })).toBeEnabled()
    if (process.env.SHOTS) await page.waitForTimeout(500).then(() => page.screenshot({ path: `${process.env.SHOTS}/small-${name}.png` }))
  })

test('[GEN-080] the checkpoint of a picture of the folder is not taken for the one in use', async ({ page, request }) => {
  await withTheModelInUse(request)
  // An older server told it so: the page keeps to its own.
  await answers(page, { loaded: 'fake-b.safetensors' })
  await open(page)
  const model = page.getByRole('combobox', { name: 'Model', exact: true })
  await expect(model).toContainText('fake-a')
  // Asked twice more with the page all there: the answers were taken in.
  for (const _ of [1, 2]) await page.waitForResponse('**/nyxdiffusion/watching')
  await opener(page).click()
  await expect(block(page)).toContainText('46%')
  await expect(model).toContainText('fake-a')
})

test('[GEN-162] the block says what is being done while there are no steps to count, and moves its line', async ({ page }) => {
  const now: Record<string, unknown> = { name: 'portrait_024.png', job: 'w-1', progress: 0, stage: 'load' }
  await answers(page, { now })
  await page.setViewportSize({ width: 960, height: 520 })
  await open(page)
  await opener(page).click()
  const line = block(page).getByRole('progressbar', { name: 'portrait_024.png' })
  // The model is read from disk: no share of that is known, and none is claimed.
  await expect(block(page).locator('[data-doing]')).toHaveText('loading the model')
  await expect(line).not.toHaveAttribute('aria-valuenow')
  await expect(line.locator('.nx-moving')).toHaveCount(1)
  await expect(block(page)).not.toContainText('0%')
  const height = (await block(page).boundingBox())!.height
  for (const [stage, share, said, much] of [['enlarge', 0.25, 'upscaling', '25%'], ['hires', 0.6, 'Hires fix', '60%'], ['detail', 0.5, 'ADetailer', '50%']] as const) {
    Object.assign(now, { stage, share })
    await expect(block(page).locator('[data-doing]')).toHaveText(said)
    await expect(line).toHaveAttribute('aria-valuenow', String(share * 100))
    await expect(block(page)).toContainText(much)
  }
  expect((await block(page).boundingBox())!.height, 'the block keeps its height').toBeCloseTo(height, 1)
})

test('[GEN-162] the server passes on what the engine says it is doing with the file', async ({ request }) => {
  put('one.png')
  const how = { scale: 1.5, denoise: 0.35, upscaler: '', detail: false }
  expect((await request.post('/nyxdiffusion/watching/begin', { data: { folder, old: true, how, prompt: 'a harbour' } })).ok()).toBe(true)
  const seen = new Set<string>()
  await expect.poll(async () => {
    const told = await (await request.get('/nyxdiffusion/watching')).json()
    if (told.now?.stage) seen.add(told.now.stage)
    return told.done + told.failed > 0 || seen.has('hires')
  }, { intervals: [30], timeout: 30_000 }).toBe(true)
  expect([...seen]).toContain('hires')
})

test('by the keyboard alone: opened, paused, gone on, closed with the focus back on its sign', async ({ page }) => {
  await answers(page, {})
  await open(page)
  await opener(page).focus()
  await page.keyboard.press('Enter')
  await expect(block(page)).toBeVisible()
  await block(page).getByRole('button', { name: 'Pause', exact: true }).focus()
  await page.keyboard.press('Enter')
  const resume = block(page).getByRole('button', { name: 'Resume', exact: true })
  await expect(resume).toBeVisible()
  // The focus did not fall out of the block with the button that went.
  await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'))).toBe(true)
  await resume.focus()
  await page.keyboard.press('Enter')
  await expect(sign(page)).toHaveAttribute('data-watched', 'on')
  await page.keyboard.press('Escape')
  await expect(block(page)).toHaveCount(0)
  await expect(opener(page)).toBeFocused()
})

test('the settings of Hires fix are reached from the block and what was chosen is kept', async ({ page }) => {
  await open(page)
  await station(page, 'Library').click()
  await setUp(page)
  await chooseFolder(page, field(page), folder)
  await block(page).getByRole('textbox', { name: 'Prompt for pictures with no prompt' }).fill('a harbour')
  await block(page).getByRole('button', { name: 'Hires fix settings' }).click()
  await expect(page.getByRole('dialog', { name: 'Hires fix', exact: true })).toBeVisible()
  // The sign stays while it is being set up: back to the block by it.
  await opener(page).click()
  await expect(field(page).locator('[data-folder]')).toHaveAttribute('data-folder', folder)
  await expect(block(page).getByRole('textbox', { name: 'Prompt for pictures with no prompt' })).toHaveValue('a harbour')
  // Cancelled: no sign is left.
  await block(page).getByRole('button', { name: 'Cancel' }).click()
  await expect(sign(page)).toHaveCount(0)
})

if (process.env.SHOTS)
  for (const theme of ['dark', 'light'] as const)
    for (const language of ['en', 'ru', 'zh-CN'])
      for (const [name, told] of [...STATES.map(([name, told]) => [name, told] as const), ['setup', { state: 'off' }] as const].filter(([name]) => ['work', 'errors', 'model', 'own', 'noted', 'setup'].includes(name)))
        test(`shot ${theme} ${language} ${name}`, async ({ page }) => {
          await page.addInitScript((theme) => localStorage.setItem('nyxdiffusion.theme', theme), theme)
          await page.addInitScript((language) => localStorage.setItem('nyxdiffusion.language', language), language)
          if (name !== 'setup') await answers(page, told)
          else {
            put('a.png')
            put('b.png')
            await page.addInitScript((folder) => localStorage.setItem('nyxdiffusion.finishFolder', folder), folder)
          }
          await open(page).catch(() => undefined)
          if (name === 'setup') {
            await inApp(page)
            await page.keyboard.press('Control+k')
            await page.keyboard.type({ en: 'Watched folder', ru: 'Папка под наблюдением', 'zh-CN': '监视文件夹' }[language]!)
            await page.getByRole('option').first().click()
          } else await sign(page).getByRole('button').first().click()
          await page.waitForTimeout(700)
          await page.screenshot({ path: `${process.env.SHOTS}/${theme}-${language}-${name}.png`, clip: { x: 760, y: 0, width: 840, height: 600 } })
        })

test('[UI-098] the picture being made can be stopped, and closing the program asks about it', async ({ page }) => {
  await page.addInitScript(() => {
    const told: unknown[] = []
    Object.assign(globalThis, { __told: told, __TAURI__: { core: { invoke: async (command: string, args: unknown) => void (command === 'page_state' && told.push(args)) } } })
  })
  const last = () => page.evaluate(() => (globalThis as unknown as { __told: { unkept: boolean; jobs: string[] }[] }).__told.at(-1))
  const watch = { state: 'on', why: '', folder, kind: 'finish', how: null, waiting: 1, done: 0, failed: 0, left: [], leftAll: 0, noted: [], notedAll: 0, now: { name: 'one.png', job: 'w-1', progress: 0.4 } as { name: string; job: string; progress: number } | null, held: false, engine: true }
  await page.route('**/nyxdiffusion/watching', (route) => route.fulfill({ json: watch }))
  const stopped: string[] = []
  await page.route('**/nyxdiffusion/jobs/cancel', (route) => {
    stopped.push(route.request().postDataJSON().job)
    Object.assign(watch, { state: 'paused', why: 'cancelled', now: null })
    return route.fulfill({ json: { job: { id: 'w-1', kind: 'finish', state: 'cancelled' } } })
  })
  await open(page)
  await expect(sign(page)).toHaveAttribute('data-watched', 'on')
  await expect.poll(last).toMatchObject({ unkept: false, jobs: ['watched'] })
  await opener(page).click()
  await block(page).getByRole('button', { name: 'Stop', exact: true }).click()
  await expect(block(page)).toContainText('The picture was stopped half-way. It is waiting again.')
  expect(stopped).toEqual(['w-1'])
  await expect.poll(last).toMatchObject({ unkept: false, jobs: [] })
})
