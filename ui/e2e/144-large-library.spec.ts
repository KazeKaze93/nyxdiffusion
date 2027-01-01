import { crc32, deflateSync } from 'node:zlib'

import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'

import { goTo, notice, open } from './helpers'

// A long list of the library and a long comic: counted in requests, not in time.

test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))
test.afterAll(async ({ request }) => {
  const mine = (await found(request, { ids: true, words: 'longlist' })).drafts as string[]
  for (let at = 0; at < mine.length; at += 100) await request.post('/nyxdiffusion/library/delete', { data: { ids: mine.slice(at, at + 100), sure: true, forever: true } })
})

const found = async (request: APIRequestContext, query = {}) => (await request.post('/nyxdiffusion/library/search', { data: { limit: 200, ...query } })).json()
const tile = (page: Page, id: string) => page.locator(`[data-found="${id}"]`)
const button = (page: Page, id: string) => tile(page, id).getByRole('button', { name: /press to open/ })
/** What a scroll brings near is drawn with the next frame. */
const frame = (page: Page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
/** Only those near the view are in the page, with the first and the last of all. */
const loadedNow = async (page: Page) => Number(await page.locator('[data-pictures]').getAttribute('data-pictures'))
/** Those in the page stand as in `all`, without a gap between the two ends. */
const inPlace = (page: Page, all: string[]) => expect(() => inPlaceNow(page, all)).toPass({ timeout: 30_000 })
/** The pictures well inside the view, once there are any: after a scroll they come when the page gets to it, on a slow
 * machine later than the next frame. */
async function wellInside(page: Page) {
  let inside: string[] = []
  await expect.poll(async () => {
    inside = await page.locator('[data-near]:not([style*="absolute"]) > [data-found]').evaluateAll((tiles) => tiles.filter((one) => { const at = one.getBoundingClientRect(); return at.top > 200 && at.bottom < innerHeight - 200 }).map((one) => (one as HTMLElement).dataset.found!))
    return inside.length
  }, { timeout: 30_000 }).toBeGreaterThan(0)
  return inside
}
async function inPlaceNow(page: Page, all: string[]) {
  const there = await shown(page)
  // Without those kept wherever one is: the ends, and the one that had the keys.
  const near = await page.locator('[data-near]:not([style*="absolute"]) > [data-found]').evaluateAll((tiles) => tiles.map((one) => (one as HTMLElement).dataset.found!))
  expect(near.length).toBeGreaterThan(5)
  expect(near).toEqual(all.slice(all.indexOf(near[0]), all.indexOf(near[0]) + near.length))
  expect([there[0], there.at(-1)]).toEqual([all[0], all.at(-1)])
}
const shown = (page: Page) => page.locator('[data-found]').evaluateAll((tiles) => tiles.map((one) => (one as HTMLElement).dataset.found!))

function png(seed: number) {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
    const out = Buffer.alloc(12 + data.length)
    out.writeUInt32BE(data.length, 0)
    body.copy(out, 4)
    out.writeUInt32BE(crc32(body), 8 + data.length)
    return out
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(16, 0)
  head.writeUInt32BE(16, 4)
  head.set([8, 2, 0, 0, 0], 8)
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array(16).fill([(seed * 7) % 256, (seed * 31) % 256, 120]).flat())])
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('tEXt', Buffer.from(`parameters\0longlist lamp ${seed}\nSteps: 20, Sampler: Euler, CFG scale: 7, Seed: ${seed}, Size: 16x16`, 'latin1')),
    chunk('IDAT', deflateSync(Buffer.concat(Array(16).fill(row)))), chunk('IEND', Buffer.alloc(0))])
}

test('[SPEED-004] one picture deleted far down a long list: the rest is not asked for again, nor for its Undo', async ({ page, request }) => {
  for (let seed = 0; seed < 330; seed++) expect((await request.post(`/nyxdiffusion/import?name=long-${seed}.png`, { data: png(seed) })).ok()).toBe(true)
  const all = (await found(request, { words: 'longlist', ids: true })).drafts as string[]
  expect(all).toHaveLength(330)
  await open(page)
  await goTo(page, 'Library')
  await page.getByRole('textbox', { name: 'Prompt', exact: true }).fill('longlist')
  await expect(page.getByText('330 pictures')).toBeVisible()
  const list = page.locator('.overflow-y-auto').filter({ has: page.locator('[data-found]') })
  // Down until 300 are loaded: more than one answer can hold.
  await expect(async () => {
    // No further once they are there: the end of the list would bring the last ones too.
    const there = await loadedNow(page)
    if (there < 300) await list.evaluate((box) => box.scrollTo({ top: box.scrollHeight }))
    expect(there).toBeGreaterThanOrEqual(300)
  }).toPass({ timeout: 60_000 })
  // Counted where the test stays: near the end the next ones are fetched by themselves.
  let loaded = 0
  await expect(async () => {
    loaded = await loadedNow(page)
    await list.evaluate((box, part) => box.scrollTo({ top: box.scrollHeight * part - box.clientHeight / 2 }), 200 / loaded)
    await page.waitForTimeout(1000)
    expect(await loadedNow(page)).toBe(loaded)
    await expect(tile(page, all[200])).toHaveCount(1)
  }).toPass({ timeout: 60_000 })
  await inPlace(page, all.slice(0, loaded))
  const at = 200
  await tile(page, all[at]).scrollIntoViewIfNeeded()
  await button(page, all[at - 12]).click({ modifiers: ['Control'] })
  const asked: { offset: number; limit?: number }[] = []
  page.on('request', (one) => one.url().endsWith('/library/search') && asked.push(one.postDataJSON()))

  // By the picture's own menu, with another one selected: that one stays selected.
  await tile(page, all[at]).click({ button: 'right' })
  // After the press, which brings the tile into view.
  const top = await list.evaluate((box) => box.scrollTop)
  await page.getByRole('menuitem', { name: /^Delete/ }).click()
  await expect(tile(page, all[at])).toHaveCount(0)
  await expect(page.getByText('329 pictures')).toBeVisible()
  const left = all.filter((id) => id !== all[at])
  await expect.poll(() => loadedNow(page)).toBe(loaded)
  await expect(async () => inPlaceNow(page, left.slice(0, loaded))).toPass()
  expect(asked).toHaveLength(1)
  expect([asked[0].offset, asked[0].limit]).toEqual([loaded - 1, 1])
  expect(Math.abs((await list.evaluate((box) => box.scrollTop)) - top)).toBeLessThan(5)
  await expect(page.getByRole('toolbar', { name: 'Selected pictures' })).toContainText('Delete (1)')

  asked.length = 0
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await expect(tile(page, all[at])).toHaveCount(1)
  await expect(page.getByText('330 pictures')).toBeVisible()
  await expect(async () => inPlaceNow(page, all.slice(0, await loadedNow(page)))).toPass()
  expect(asked).toHaveLength(1)
  expect(Math.abs((await list.evaluate((box) => box.scrollTop)) - top)).toBeLessThan(5)

  // What is loaded after it goes on without a gap and without one twice.
  await expect(async () => {
    await list.evaluate((box) => box.scrollTo({ top: box.scrollHeight }))
    expect(await loadedNow(page)).toBe(all.length)
  }).toPass({ timeout: 60_000 })
  const met = new Set<string>()
  for (let top = 0; top < (await list.evaluate((box) => box.scrollHeight)); top += 400) {
    await list.evaluate((box, to) => box.scrollTo({ top: to }), top)
    await frame(page)
    await inPlace(page, all)
    for (const id of await shown(page)) met.add(id)
  }
  expect(met.size).toBe(all.length)
})

test('[SPEED-008] a comic of many pages: only the pictures near the strip are loaded, and once', async ({ page, request }) => {
  // Letter opens only with a picture picked.
  expect((await request.post('/nyxdiffusion/import?name=for-letter.png', { data: png(999) })).ok()).toBe(true)
  const [id] = (await found(request, { words: 'longlist lamp 999', ids: true })).drafts as string[]
  expect((await request.post('/nyxdiffusion/mark', { data: { id, picked: true } })).ok()).toBe(true)
  // The comic a new page belongs to: its strip is there at once.
  const pages = Array.from({ length: 200 }, (_, at) => ({ project: 'comic', number: at + 1, mtime: 1000 - at, stands: String(at), drawn: `d${at}` }))
  await page.route('**/letter/page/saved', (route) => route.fulfill({ json: { pages } }))
  const thumbs: string[] = []
  await page.route('**/letter/comic/thumb?*', (route) => {
    thumbs.push(new URL(route.request().url()).searchParams.get('v')!)
    return route.fulfill({ contentType: 'image/png', headers: { 'cache-control': 'max-age=31536000, immutable' }, body: png(3) })
  })
  await open(page)
  await goTo(page, 'Letter')
  await page.getByRole('button', { name: 'Comic page', exact: true }).click()
  const strip = page.getByRole('region', { name: 'Pages of the comic' })
  await expect(strip.getByText('200 pages')).toBeVisible()
  await expect.poll(() => thumbs.length).toBeGreaterThan(3)
  await page.waitForTimeout(500)
  expect(thumbs.length).toBeLessThan(120)
  expect(new Set(thumbs).size).toBe(thumbs.length)
  // The last page is loaded once one goes there.
  expect(thumbs).not.toContain('d199')
  await strip.getByRole('button', { name: 'Page 200', exact: true }).scrollIntoViewIfNeeded()
  await expect.poll(() => thumbs).toContain('d199')
})

test('[SPEED-006] a wildcard list that is too large, and those past the last file read, are named by the prompt', async ({ page }) => {
  await page.route('**/nyxdiffusion/options', async (route) => {
    const answer = await (await route.fetch()).json()
    await route.fulfill({ json: { ...answer, wildcards: { folder: 'C:/lists', lists: { lamps: 3, 'trees/oak': 2 }, large: ['trees/pine'], more: 7, mostFiles: 50000, mostMB: 32 } } })
  })
  await open(page)
  const says = async (words: string) => {
    await page.getByRole('textbox', { name: 'Prompt', exact: true }).fill(words)
    return expect(page.getByRole('listitem').filter({ hasText: '__' }).first())
  }
  await (await says('__trees/pine__')).toHaveText(/__trees\/pine__ stays as written\. 1 list of that name is larger than 32 MB and is not read\./)
  await (await says('__trees/*__')).toHaveText(/one of 2 lines per picture\. 1 list of that name is larger than 32 MB and is not read\. Only the first 50.?000 files of lists are read, 7 more are left out\./)
  await (await says('__birds__')).toHaveText(/stays as written\. Only the first 50.?000 files of lists are read, 7 more are left out\./)
  await (await says('__lamps__')).toHaveCount(0)
})

const top = (one: Locator) => one.evaluate((box) => Math.round(box.getBoundingClientRect().top))

/** A library of so many made-up pictures, all in one answer. */
async function madeUp(page: Page, total: number) {
  const all = Array.from({ length: total }, (_, at) => ({
    id: at.toString(16).padStart(32, '0'), sheet: String(at >> 3), created: 1.79e9 - at * 3600, picked: false, rejected: false, kind: 'draft',
    width: at % 3 ? 832 : 1216, height: at % 3 ? 1216 : 832, final: '', made: [], params: { prompt: `a lamp ${at >> 3}`, seed: at, model: 'm.safetensors', width: 832, height: 1216 },
  }))
  await page.route('**/library/search', (route) => route.fulfill({ json: { pictures: all, total, gone: 0, offset: 0, choices: { models: [], loras: [], cards: [], first: 1, last: 2, sources: [], sizes: [], samplers: [] } } }))
  await page.route(/\/image\//, (route) => route.fulfill({ contentType: 'image/png', body: png(5) }))
  return all.map((one) => one.id)
}

test('[SPEED-011] of thousands of pictures only those near the view are in the page; selection, range, keys and place are those of the whole list', async ({ page }) => {
  const all = await madeUp(page, 3000)
  await open(page)
  await goTo(page, 'Library')
  const list = page.locator('[data-pictures]')
  await expect(list).toHaveAttribute('data-pictures', '3000')
  await inPlace(page, all)
  expect((await shown(page)).length).toBeLessThan(400)
  const jump = async (part: number) => {
    await list.evaluate((box, to) => box.scrollTo({ top: box.scrollHeight * to }), part)
    await frame(page)
  }

  // From one far up to one far down.
  await button(page, all[2]).click({ modifiers: ['Control'] })
  await jump(0.5)
  await inPlace(page, all)
  // The one with the keys is still there, or they would be lost.
  await expect(button(page, all[2])).toBeFocused()
  const near = await wellInside(page)
  const far = all.indexOf(near[0])
  expect(far).toBeGreaterThan(1000)
  await button(page, all[far]).click({ modifiers: ['Shift'] })
  await expect(page.getByRole('toolbar', { name: 'Selected pictures' })).toContainText(`Delete (${far - 1})`)
  await expect(tile(page, all[far]).getByRole('checkbox')).toBeChecked()
  await expect(tile(page, all[far + 1]).getByRole('checkbox')).not.toBeChecked()
  await jump(0.25)
  await inPlace(page, all)
  for (const one of await page.locator('[data-found]').filter({ has: page.getByRole('checkbox', { checked: false }) }).evaluateAll((tiles) => tiles.map((one) => (one as HTMLElement).dataset.found!))) expect(all.indexOf(one) < 2 || all.indexOf(one) > far).toBe(true)
  // Tab goes to the next of the list from where the keys were, though that is far away.
  await expect(button(page, all[far])).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(async () => {
    await page.keyboard.press('Tab')
    await expect(button(page, all[far + 1])).toBeFocused({ timeout: 50 })
  }).toPass({ timeout: 5_000, intervals: [0] })
  await expect(tile(page, all[far + 1])).toBeInViewport()

  // Opened and closed, a picture leaves the list where it was.
  await jump(0.7)
  await inPlace(page, all)
  const [one] = await wellInside(page)
  const was = await top(tile(page, one))
  await button(page, one).click()
  await expect(page.getByText(`${all.indexOf(one) + 1} / 3000`, { exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByText(`${all.indexOf(one) + 1} / 3000`, { exact: true })).toHaveCount(0)
  await expect.poll(() => top(tile(page, one))).toBe(was)
  await expect(button(page, one)).toBeFocused()

  // Another size of the window: what stood at the top of the view is still in sight.
  const lead = await page.evaluate(() => { const box = document.querySelector('[data-pictures]')!.getBoundingClientRect(); return [...document.querySelectorAll<HTMLElement>('[data-near]:not([style*="absolute"]) > [data-found]')].find((each) => each.getBoundingClientRect().bottom > box.top + 1)!.dataset.found! })
  await page.setViewportSize({ width: 960, height: 640 })
  await expect(tile(page, lead)).toBeInViewport()
  await inPlace(page, all)
})

test('[SPEED-012] the groups of a long library keep their heads, their numbers and their places', async ({ page }) => {
  const all = await madeUp(page, 1600)
  await page.addInitScript(() => localStorage.setItem('nyxdiffusion.libraryLook', JSON.stringify({ tiles: 'S', group: 'batch', caption: null, sort: 'newest', filters: false })))
  await open(page)
  await goTo(page, 'Library')
  await expect(page.getByRole('region', { name: 'a lamp 0', exact: true }).locator('[data-found]')).toHaveCount(8)
  await expect(page.getByRole('region', { name: /^a lamp/ })).toHaveCount(200)
  expect((await shown(page)).length).toBeLessThan(500)
  const last = page.getByRole('region', { name: 'a lamp 150', exact: true })
  await last.scrollIntoViewIfNeeded()
  await expect(last.locator('[data-found]')).toHaveCount(8)
  expect(await last.locator('[data-found]').evaluateAll((tiles) => tiles.map((one) => (one as HTMLElement).dataset.found!))).toEqual(all.slice(1200, 1208))
})

test('[SPEED-013] of thousands of LoRAs only those near the view are in the page, and the one chosen is brought into sight', async ({ page }) => {
  const models = Array.from({ length: 2000 }, (_, at) => ({
    kind: 'loras', name: `folder${at % 10}/${'long name '.repeat(at % 7)}style ${at}`, file: `folder${at % 10}/style_${at}.safetensors`, folder: `folder${at % 10}`, size: 2e8, modified: 1.7e9 + at, picture: at % 3 === 0,
    description: at % 5 ? '' : 'Words about it. '.repeat(at % 9), triggers: '', weight: null, notes: '', sha256: '', base: '', line: '', tags: [], title: '', mine: {}, use: { used: 0, picked: 0, last: 0 },
  }))
  await page.route(/\/models\?.*kind=loras/, (route) => route.fulfill({ json: { kind: 'loras', models } }))
  await page.route(/\/models\/picture/, (route) => route.fulfill({ contentType: 'image/png', body: png(5) }))
  await open(page)
  await page.locator('aside').getByRole('button', { name: 'Choose LoRAs' }).click()
  const tiles = page.locator('main [data-model-file]')
  await expect(tiles.first()).toBeVisible()
  expect(await tiles.count()).toBeLessThan(300)
  const order = [...models].sort((a, b) => Number(a.folder.slice(6)) - Number(b.folder.slice(6))).map((one) => one.file)
  const list = page.locator('.overflow-y-auto').filter({ has: page.locator('[data-model-file]') }).last()
  // Down by steps: their heights are learned on the way, and none is passed over or stands over another.
  const met = new Set<string>()
  for (let at = 0; at < 400; at++) {
    const near = await page.locator('main [data-near]').evaluateAll((all) => all.map((one) => { const at = one.getBoundingClientRect(); return { file: (one as HTMLElement).dataset.near!, kept: (one as HTMLElement).style.position === 'absolute', left: Math.round(at.left), top: at.top, bottom: at.bottom } }))
    const under = new Map<number, number>()
    for (const one of near.filter((each) => !each.kept)) {
      met.add(one.file)
      expect(one.top).toBeGreaterThanOrEqual(under.get(one.left) ?? -1e9)
      under.set(one.left, one.bottom)
    }
    const end = await list.evaluate((box) => { const was = box.scrollTop; box.scrollTop += box.clientHeight; return box.scrollTop - was < 1 })
    if (end) break
    await frame(page)
    // Down to the lower edge of the view, or to the last of all: on a slow machine they come later than the next frame.
    await expect.poll(() => list.evaluate((box) => {
      const there = [...box.querySelectorAll<HTMLElement>('[data-near]')].filter((one) => one.style.position !== 'absolute').map((one) => one.getBoundingClientRect())
      const view = box.getBoundingClientRect()
      return there.some((one) => one.top <= view.top + 1) && there.some((one) => one.bottom >= view.bottom - 1) || box.scrollTop + box.clientHeight >= box.scrollHeight - 1
    }), { timeout: 30_000 }).toBe(true)
  }
  expect(met.size).toBe(2000)
  expect(await tiles.last().getAttribute('data-model-file')).toBe(order.at(-1))

  // Chosen at the end, the details take a part of the width: it is still in sight.
  const chosen = page.locator(`[data-model-file="${order[1990]}"]`)
  await chosen.click()
  await expect(page.getByRole('complementary', { name: 'The chosen model' })).toBeVisible()
  await expect(chosen).toBeInViewport()
})
