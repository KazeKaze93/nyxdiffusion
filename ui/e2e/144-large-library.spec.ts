import { crc32, deflateSync } from 'node:zlib'

import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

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
    const there = (await shown(page)).length
    if (there < 300) await list.evaluate((box) => box.scrollTo({ top: box.scrollHeight }))
    expect(there).toBeGreaterThanOrEqual(300)
  }).toPass({ timeout: 60_000 })
  // Counted where the test stays: near the end the next ones are fetched by themselves.
  await tile(page, all[200]).scrollIntoViewIfNeeded()
  let loaded = 0
  await expect(async () => {
    loaded = (await shown(page)).length
    await page.waitForTimeout(1000)
    expect((await shown(page)).length).toBe(loaded)
  }).toPass({ timeout: 60_000 })
  expect(await shown(page)).toEqual(all.slice(0, loaded))
  const at = 200
  await tile(page, all[at]).scrollIntoViewIfNeeded()
  await button(page, all[at - 30]).click({ modifiers: ['Control'] })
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
  await expect.poll(() => shown(page)).toEqual(left.slice(0, loaded))
  expect(asked).toHaveLength(1)
  expect([asked[0].offset, asked[0].limit]).toEqual([loaded - 1, 1])
  expect(Math.abs((await list.evaluate((box) => box.scrollTop)) - top)).toBeLessThan(5)
  await expect(page.getByRole('toolbar', { name: 'Selected pictures' })).toContainText('Delete (1)')

  asked.length = 0
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await expect(tile(page, all[at])).toHaveCount(1)
  await expect(page.getByText('330 pictures')).toBeVisible()
  await expect.poll(async () => (await shown(page)).slice(0, loaded)).toEqual(all.slice(0, loaded))
  expect(asked).toHaveLength(1)
  expect(Math.abs((await list.evaluate((box) => box.scrollTop)) - top)).toBeLessThan(5)

  // What is loaded after it goes on without a gap and without one twice.
  await expect(async () => {
    await list.evaluate((box) => box.scrollTo({ top: box.scrollHeight }))
    expect(await shown(page)).toEqual(all)
  }).toPass({ timeout: 60_000 })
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
