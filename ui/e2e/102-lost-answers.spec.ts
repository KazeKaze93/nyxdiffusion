import { crc32 } from 'node:zlib'

import { expect, test, type Page, type Route } from '@playwright/test'

import { clearTray, goTo, makeSheet, notice, open, results, settled, sheets, tab } from './helpers'

// The page when an answer is lost, comes late or comes twice, and keys and presses held or doubled.
const main = (page: Page) => page.locator('main')
const words = (page: Page) => page.locator('aside').last().getByLabel('Prompt', { exact: true })
const batch = (page: Page) => main(page).locator('section[data-sheet]').first()
const menu = (page: Page, item: string) => batch(page).getByRole('button', { name: /^Batch: / }).click().then(() => page.getByRole('menuitem', { name: item }).click())
const tiles = (page: Page) => batch(page).locator('[data-tile]')
const dialog = (page: Page) => page.getByRole('dialog', { name: /^Export/ })
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAIAAAACUFjqAAAAEklEQVR4nGP4z8CAB+GTG8HSALfKY52fTcuYAAAAAElFTkSuQmCC'
/** The first `times` answers of an address are lost; what comes after is the server's. */
const lose = async (page: Page, address: string | RegExp, times = 1) => {
  let left = times
  await page.route(address, (route: Route) => (left-- > 0 ? route.fulfill({ status: 500, json: { error: 'The server is busy.' } }) : route.continue()))
}

test.beforeEach(async ({ page, request }) => {
  await settled(request)
  await page.addInitScript(() => localStorage.removeItem('nyxdiffusion.export'))
})

test('[UI-059] a batch still comes when one question about the jobs got no answer', async ({ page, request }) => {
  await open(page)
  await goTo(page, 'Generate')
  await words(page).fill('a boat after a lost answer')
  await lose(page, '**/nyxdiffusion/jobs')
  await page.getByRole('button', { name: /^Generate / }).click()
  await settled(request)
  await expect(batch(page)).toContainText('a boat after a lost answer')
  await expect(tiles(page).first()).toBeVisible()
})

test('[UI-060] keys pressed in the Export window stay out of the large view behind it', async ({ page, request }) => {
  await makeSheet(request, 'a quiet harbour', 2)
  await open(page)
  await results(page)
  let marks = 0
  await page.route('**/nyxdiffusion/mark', (route: Route) => ((marks += 1), route.continue()))
  await tiles(page).first().dblclick()
  // The double click marks and takes it back, the second once the first is answered: not of the keys below.
  await expect.poll(() => marks).toBe(2)
  marks = 0
  await page.getByRole('button', { name: 'Export…' }).click()
  const names = dialog(page).getByRole('textbox', { name: 'File names' })
  await names.fill('')
  await names.pressSequentially('px-v')
  await expect(names).toHaveValue('px-v')
  expect(marks).toBe(0)
  await expect(page.locator('[aria-label="Picture, large"]')).toBeVisible()
})

test('[EXPORT-005] an export goes on after a lost answer, is started once by two presses, and again when it did not start', async ({ page, request }) => {
  await makeSheet(request, 'a harbour to export', 1)
  await open(page)
  await results(page)
  await tiles(page).first().dblclick()
  await page.getByRole('button', { name: 'Export…' }).click()
  await dialog(page).getByRole('radio', { name: 'Remove them' }).click()
  const go = dialog(page).getByRole('button', { name: 'Export', exact: true })
  await expect(dialog(page).locator('[data-export-size]')).toContainText('px')
  let started = 0
  await page.route('**/nyxdiffusion/export/start', async (route: Route) => {
    started += 1
    if (started === 1) return route.fulfill({ status: 500, json: { error: 'The disk is asleep.' } })
    await new Promise((done) => setTimeout(done, 300))
    return route.continue()
  })
  await go.click()
  await expect(dialog(page)).toContainText('The disk is asleep.')
  await lose(page, /export\/run\/[^/]+$/)
  const saved = page.waitForEvent('download')
  await go.dblclick()
  await saved
  await expect(dialog(page).getByRole('status')).toContainText('1 file exported.')
  expect(started).toBe(2)
})

test('[EXPORT-006] the window of Export opens where the browser keeps nothing', async ({ page, request }) => {
  await makeSheet(request, 'a harbour in private', 1)
  await open(page)
  await results(page)
  await page.evaluate(() => {
    Storage.prototype.setItem = () => {
      throw new DOMException('full', 'QuotaExceededError')
    }
  })
  await tiles(page).first().dblclick()
  await page.getByRole('button', { name: 'Export…' }).click()
  await expect(dialog(page)).toBeVisible()
})

test('[EXPORT-001] an export says how many pictures could not be read', async ({ page, request }) => {
  await makeSheet(request, 'a harbour half gone', 1)
  await open(page)
  await results(page)
  await page.route(/export\/run\/[^/]+$/, async (route: Route) => {
    const answer = await (await route.fetch()).json()
    return route.fulfill({ json: { run: { ...answer.run, unread: 2 } } })
  })
  await tiles(page).first().dblclick()
  await page.getByRole('button', { name: 'Export…' }).click()
  await dialog(page).getByRole('radio', { name: 'Remove them' }).click()
  await dialog(page).getByRole('button', { name: 'Export', exact: true }).click()
  await expect(dialog(page).getByRole('status')).toContainText('2 pictures could not be read and were left out.')
})

test('[UI-061] a key held down asks for more like it once', async ({ page, request }) => {
  await makeSheet(request, 'a single boat', 1)
  await open(page)
  await results(page)
  let asked = 0
  await page.route('**/nyxdiffusion/sheet', (route: Route) => ((asked += 1), route.fulfill({ status: 400, json: { error: 'Counted.' } })))
  await tiles(page).first().hover()
  for (let press = 0; press < 5; press += 1) await page.keyboard.down('m')
  await page.keyboard.up('m')
  await expect(page.getByText('Counted.').first()).toBeVisible()
  expect(asked).toBe(1)
  // The same in the large view.
  await tiles(page).first().dblclick()
  for (let press = 0; press < 5; press += 1) await page.keyboard.down('m')
  await page.keyboard.up('m')
  await expect.poll(() => asked).toBe(2)
})

test('[UI-062] Generate again makes the batch as it was, not with what the form has switched on since', async ({ page, request }) => {
  await makeSheet(request, 'a plain boat', 1)
  // The form as a last session left it: a seamless tile, several at once.
  await page.route('**/nyxdiffusion/options', async (route: Route) => {
    const answer = await (await route.fetch()).json()
    return route.fulfill({ json: { ...answer, settings: { ...answer.settings, seamless: true, transparent: true, batch: 4 } } })
  })
  await page.addInitScript(() => localStorage.removeItem('nyxdiffusion.session'))
  await open(page)
  await results(page)
  const sent = page.waitForRequest((asking) => asking.url().endsWith('/nyxdiffusion/sheet') && asking.method() === 'POST')
  await menu(page, 'Generate again with new seeds')
  const { request: made } = (await sent).postDataJSON() as { request: { seamless?: unknown; transparent?: unknown; batch?: number } }
  expect(!!made.seamless).toBe(false)
  expect(!!made.transparent).toBe(false)
  expect(made.batch ?? 1).toBe(1)
})

test('[UI-063] Undo of settings taken keeps the words typed since', async ({ page, request }) => {
  await makeSheet(request, 'a boat of the batch', 1)
  await open(page)
  await results(page)
  await words(page).fill('my own words')
  await menu(page, 'Use its prompt and settings')
  await expect(words(page)).toHaveValue('a boat of the batch')
  await words(page).fill('a boat of the batch, at dusk')
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await expect(words(page)).toHaveValue('my own words, at dusk')
})

test('[UI-064] of several files added to the library one that cannot be read keeps none of the others out', async ({ page, request }) => {
  await open(page)
  await results(page)
  const before = (await sheets(request))[0]?.id
  await page.route('**/nyxdiffusion/import?name=two.png*', (route: Route) => route.fulfill({ status: 400, json: { error: 'This file is not a picture.' } }))
  await page.evaluate((bytes) => {
    const data = new DataTransfer()
    for (const name of ['one.png', 'two.png', 'three.png']) data.items.add(new File([Uint8Array.from(atob(bytes), (one) => one.charCodeAt(0))], name, { type: 'image/png' }))
    for (const kind of ['dragenter', 'dragover', 'drop']) document.querySelector('main')!.dispatchEvent(new DragEvent(kind, { bubbles: true, cancelable: true, dataTransfer: data }))
  }, PNG)
  const reading = page.getByRole('dialog', { name: 'File details' })
  await reading.getByRole('button', { name: /^Add all/ }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'two.png' }).first()).toBeVisible()
  await expect.poll(async () => (await sheets(request))[0].id).not.toBe(before)
  expect((await sheets(request))[0].pictures).toHaveLength(2)
  // The one left out is still in the window: trying again does not add the others twice.
  await expect(reading).toContainText('two.png')
  await expect(reading).not.toContainText('one.png')
})

test('[UI-131] a file nothing here opens is named, the others dropped with it are taken', async ({ page }) => {
  await open(page)
  const drop = (names: [string, string][]) => page.evaluate(([bytes, files]) => {
    const data = new DataTransfer()
    for (const [name, type] of files as [string, string][]) data.items.add(new File([Uint8Array.from(atob(bytes as string), (one) => one.charCodeAt(0))], name, { type }))
    for (const kind of ['dragenter', 'dragover', 'drop']) document.querySelector('main')!.dispatchEvent(new DragEvent(kind, { bubbles: true, cancelable: true, dataTransfer: data }))
  }, [PNG, names] as const)
  await drop([['holiday.vob', '']])
  await expect(page.getByRole('alert').filter({ hasText: 'Not opened: holiday.vob.' }).first()).toBeVisible()
  await drop([['notes.docx', ''], ['one.png', 'image/png']])
  await expect(page.getByRole('alert').filter({ hasText: 'Not opened: notes.docx.' }).first()).toBeVisible()
  await expect(page.getByRole('dialog', { name: 'File details' })).toContainText('one.png')
})

test('[CN-011] words copied with a picture of them go into the prompt, ControlNet open or not', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  await page.locator('aside').last().getByRole('button', { name: 'Add a ControlNet' }).click()
  await words(page).focus()
  const taken = await page.evaluate((bytes) => {
    const data = new DataTransfer()
    data.items.add(new File([Uint8Array.from(atob(bytes), (one) => one.charCodeAt(0))], 'cells.png', { type: 'image/png' }))
    data.setData('text/plain', 'a red barn')
    return !document.activeElement!.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }))
  }, PNG)
  expect(taken).toBe(false)
})

test('[UI-065] a style taken from the suggestions a second time stays in', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  await words(page).fill('')
  const chosen = page.locator('aside').last().getByRole('button', { name: 'Remove Red Coat' })
  for (let time = 0; time < 2; time += 1) {
    await words(page).press('Control+End')
    await words(page).pressSequentially(time ? ', red' : 'red')
    await page.getByRole('listbox', { name: 'Tags to put in' }).getByRole('option', { name: /^Red Coat/ }).click()
    await expect(chosen).toBeVisible()
  }
  await page.waitForTimeout(300)
  await expect(chosen).toBeVisible()
  await chosen.click()
})

test('[UI-066] the full prompt shows the newest words, whichever answer comes last', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  await page.route('**/nyxdiffusion/cards/compose', async (route: Route) => {
    const { prompt } = route.request().postDataJSON() as { prompt?: string }
    if (prompt === 'the slow words') await new Promise((done) => setTimeout(done, 1500))
    return route.continue().catch(() => undefined)
  })
  const line = page.locator('aside').last().getByRole('button', { name: /^Full prompt/ }).first()
  if ((await line.getAttribute('aria-expanded')) === 'false') await line.click()
  const asked = page.waitForRequest((asking) => asking.url().endsWith('/cards/compose') && !!asking.postData()?.includes('the slow words'))
  await words(page).fill('the slow words')
  await asked
  await words(page).fill('the quick words')
  await page.waitForTimeout(2000)
  await expect(page.locator('aside').last().getByText('the slow words')).toHaveCount(0)
})

test('[MODEL-027] the progress of a download goes on after a lost answer', async ({ page }) => {
  let asked = 0
  await page.route('**/nyxdiffusion/civitai/downloads', (route: Route) => {
    asked += 1
    if (asked === 2) return route.fulfill({ status: 500, json: { error: 'busy' } })
    return route.fulfill({ json: { jobs: [{ id: 'd1', state: asked > 3 ? 'done' : 'running', error: '', version: 12, model: 1, name: 'Look', file: 'v2.safetensors', kind: 'loras', folder: 'loras', size: 1000, done: 100 * asked, path: '' }] } })
  })
  await page.route('**/nyxdiffusion/civitai/search?*', (route: Route) => route.fulfill({ json: { items: [], next: null } }))
  await page.route('**/nyxdiffusion/civitai/key', (route: Route) => route.fulfill({ json: { set: false, from: '', end: '' } }))
  await open(page)
  await goTo(page, 'Catalog')
  await expect.poll(() => asked, { timeout: 12_000 }).toBeGreaterThan(3)
})

test('[MODEL-028] a post written is still there after its key was set', async ({ page, request }) => {
  await makeSheet(request, 'a boat to post', 1)
  const [{ pictures }] = await sheets(request)
  await request.post('/nyxdiffusion/mark', { data: { id: pictures[0].id, picked: true } })
  await page.route('**/nyxdiffusion/civitai/post/preview', (route: Route) => route.fulfill({ status: 400, json: { error: 'Civitai needs an API key for this.' } }))
  await page.route('**/nyxdiffusion/civitai/search?*', (route: Route) => route.fulfill({ json: { items: [], next: null } }))
  await page.route('**/nyxdiffusion/civitai/key', (route: Route) => route.fulfill({ json: { set: false, from: '', end: '' } }))
  await open(page)
  await results(page)
  const post = async () => {
    await page.locator('footer').getByRole('button', { name: 'With these' }).click()
    await page.getByRole('menuitem', { name: /^Post a draft/ }).click()
  }
  await post()
  const window = page.getByRole('dialog')
  await window.getByLabel('Title').fill('Boats at dusk')
  await window.getByRole('group', { name: 'Tray pictures' }).getByRole('checkbox').first().click()
  await window.getByRole('button', { name: 'See exactly what will be sent' }).click()
  await window.getByRole('button', { name: 'Set the key' }).click()
  await page.keyboard.press('Escape')
  await tab(page, 'Results').or(page.getByRole('navigation', { name: 'Stations' })).first().waitFor()
  await results(page)
  await post()
  // It opens where it was left: at what will be sent.
  await window.getByRole('button', { name: 'Back' }).click()
  await expect(window.getByLabel('Title')).toHaveValue('Boats at dusk')
  await page.keyboard.press('Escape')
  await request.post('/nyxdiffusion/mark', { data: { id: pictures[0].id, picked: false } })
})

test('[UI-067] many marks at once: the tray is what the library holds, whichever answer comes last', async ({ page, request }) => {
  // The row shows as many as fit, the rest behind +N: what other files left there would hide these.
  await clearTray(request)
  await makeSheet(request, 'four boats', 4)
  await open(page)
  await results(page)
  let first = true
  await page.route('**/nyxdiffusion/mark', async (route: Route) => {
    const mine = first
    first = false
    const answer = await route.fetch()
    // The answer to the first, with the tray of that moment, comes after all the others.
    if (mine) await new Promise((done) => setTimeout(done, 1200))
    return route.fulfill({ response: answer })
  })
  await menu(page, 'Pick all pictures')
  await page.waitForTimeout(1800)
  const { tray } = await (await request.get('/nyxdiffusion/library')).json()
  await expect(page.locator('footer').getByRole('button', { name: /^Seed / })).toHaveCount(tray.length)
  expect(tray.length).toBeGreaterThanOrEqual(4)
  await page.unroute('**/nyxdiffusion/mark')
  for (const { id } of tray) await request.post('/nyxdiffusion/mark', { data: { id, picked: false } })
})

test('[LIB-014] pictures added take no place among the kept batches, and the one the next generation empties stays the same', async ({ page, request }) => {
  // The limit is a rule one chooses: a new library keeps every draft.
  await request.post('/nyxdiffusion/storage/keep', { data: { batches: 12 } })
  const { keep } = await (await request.get('/nyxdiffusion/library')).json()
  // Plots and comparisons are counted apart, and another file may have left some.
  const here = async () => (await sheets(request)).filter((sheet) => !sheet.taken && !sheet.trial)
  while ((await here()).length < keep) await makeSheet(request, 'a kept batch')
  const before = await here()
  await open(page)
  await results(page)
  const history = page.getByRole('button', { name: /^Batch history/ })
  const said = `Batch history · ${keep}/${keep} · the next generation deletes ${before.at(-1)!.deletable} draft`
  await expect(history).toHaveAccessibleName(new RegExp(`^${said}`))
  // A picture whose text names a sampler nobody knows: kept, and told.
  const text = Buffer.from('tEXtparameters\0a barn\nSteps: 9, Sampler: Own Thing, Seed: 4', 'latin1')
  const number = (value: number) => Buffer.from([value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, value & 255])
  const whole = Buffer.from(PNG, 'base64')
  const file = Buffer.concat([whole.subarray(0, 33), number(text.length - 4), text, number(crc32(text)), whole.subarray(33)])
  await page.evaluate((bytes) => {
    const data = new DataTransfer()
    data.items.add(new File([Uint8Array.from(atob(bytes), (one) => one.charCodeAt(0))], 'barn.png', { type: 'image/png' }))
    for (const kind of ['dragenter', 'dragover', 'drop']) document.querySelector('main')!.dispatchEvent(new DragEvent(kind, { bubbles: true, cancelable: true, dataTransfer: data }))
  }, file.toString('base64'))
  await page.getByRole('dialog', { name: 'File details' }).getByRole('button', { name: 'Add it to the library' }).click()
  await expect(notice(page)).toContainText('Sampler or schedule type not available here. Its name is kept as written: Own Thing.')
  await expect.poll(async () => (await sheets(request))[0].taken).toBe(true)
  const after = await here()
  expect(after.map((sheet) => sheet.id)).toEqual(before.map((sheet) => sheet.id))
  expect(after.map((sheet) => sheet.pictures.length)).toEqual(before.map((sheet) => sheet.pictures.length))
  await expect(history).toHaveAccessibleName(new RegExp(`^${said}`))
  // One more made here empties the oldest made here, and nothing that was added.
  await makeSheet(request, 'one more')
  const now = await sheets(request)
  expect(now.filter((sheet) => !sheet.taken && !sheet.trial).map((sheet) => sheet.id).slice(1)).toEqual(before.map((sheet) => sheet.id).slice(0, -1))
  expect(now.filter((sheet) => sheet.taken).length).toBeGreaterThan(0)
  await request.post('/nyxdiffusion/storage/keep', { data: { batches: 0 } })
})
