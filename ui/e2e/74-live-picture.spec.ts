import { deflateSync } from 'node:zlib'

import { expect, test, type Page } from '@playwright/test'

import { after, frameAt, wanted, type LiveWork } from '../src/lib/liveFrames'
import { makeSheet, open, results, settled, sheets } from './helpers'

const list = (page: Page) => page.locator('main .scroll-thin').first()
const frames = (page: Page) => list(page).locator('[data-live-frame]')

test.afterEach(async ({ page, request }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' })
  await settled(request)
})

const work = (more: Partial<LiveWork>): LiveWork => ({ seq: 1, job: 'j', unit: 1, at: 0, count: 1, source: '', stage: '', name: '', box: null, step: 1, steps: 4, dropped: [], frames: [], ...more })

test('which frame stands on which tile: a new picture, one skipped, another job', () => {
  const none = { work: null, job: '', frames: {} }
  let live = after(none, work({ count: 2, frames: ['a0', 'b0'] }))
  expect(live.frames).toEqual({ 0: 'a0', 1: 'b0' })
  // Its frame not on the page yet: the ones before stay.
  live = after(live, work({ count: 2, step: 2 }))
  expect(live.frames).toEqual({ 0: 'a0', 1: 'b0' })
  // The first of two skipped: the second moves into its place, and nothing stays in its own.
  live = after(live, work({ count: 2, dropped: [0], frames: ['a1', 'b1'] }))
  expect(wanted(live.work!)).toEqual([1])
  expect(live.frames).toEqual({ 0: 'b1' })
  // The next pass: the picture made keeps its last frame until its file is there.
  live = after(live, work({ unit: 2, at: 1 }))
  expect(live.frames).toEqual({ 0: 'b1' })
  // Skipped before its file: the next one begins with nothing in the same place.
  live = after(live, work({ unit: 2, at: 1, frames: ['c0'] }))
  live = after(live, work({ unit: 3, at: 1 }))
  expect(live.frames).toEqual({ 0: 'b1' })
  // Between jobs the last ones stay; another job begins anew.
  live = after(live, { seq: 9, job: '' } as LiveWork)
  expect(live).toEqual({ work: null, job: 'j', frames: { 0: 'b1' } })
  expect(after(live, work({ job: 'k' })).frames).toEqual({})
})

test('the way across a tile: the first step at the left, the picture itself at the right', () => {
  expect(frameAt(0, 25)).toBe(0)
  expect(frameAt(-0.1, 25)).toBe(0)
  expect(frameAt(0.849, 25)).toBe(24)
  expect(frameAt(0.851, 25)).toBeNull()
  expect(frameAt(1, 25)).toBeNull()
  expect(frameAt(0, 1)).toBe(0)
  expect(frameAt(0, 0)).toBeNull()
})

/** Ask for a batch on the page. */
async function generate(page: Page, prompt: string, count: number) {
  await page.locator('aside textarea').first().fill(prompt)
  await page.locator('aside input[type=number]').last().fill(String(count))
  await page.locator('aside').getByRole('button', { name: /^(Generate|Add) \d+/ }).click()
}

test('the tile being made shows its steps, one picture is skipped and the rest are made', async ({ page, request }) => {
  await makeSheet(request, 'before it', 1)
  await open(page)
  await results(page)
  await generate(page, 'a lighthouse seen while it is made', 8)
  await expect(frames(page).first()).toBeVisible()
  await expect(frames(page).first()).toHaveAttribute('src', /^data:image\/jpeg/)
  // How far it is stays said, over the picture; the ones waiting stand still with their numbers.
  await expect(list(page).locator('[data-live-tile]').getByText(/^\d of 8/)).toBeVisible()
  await expect(list(page).getByRole('button', { name: 'Skip this one' })).toHaveCount(1)
  // Pressed just as the picture is made it is too late: then the next one is pressed.
  await expect(async () => {
    const answer = page.waitForResponse('**/live/skip', { timeout: 3000 })
    await list(page).getByRole('button', { name: 'Skip this one' }).click({ timeout: 2000 })
    expect(await (await answer).json()).toEqual({ skipped: true })
  }).toPass({ timeout: 15_000, intervals: [0] })
  await settled(request)
  const [sheet] = await sheets(request)
  expect(sheet.pictures).toHaveLength(7)
  await expect(list(page).locator('section').first().locator('.tile-box')).toHaveCount(7)
  await expect(frames(page)).toHaveCount(0)
  await expect(list(page).getByRole('button', { name: 'Skip this one' })).toHaveCount(0)
})

test('with the steps off the tile only says how far it is', async ({ page, request }) => {
  await makeSheet(request, 'before it', 1)
  await page.addInitScript(() => localStorage.setItem('nyxdiffusion.livePicture', '0'))
  await open(page)
  await results(page)
  const seen: number[] = []
  page.on('response', (answer) => answer.url().includes('/live?') && seen.push(answer.status()))
  await generate(page, 'nothing shown', 3)
  await expect(list(page).getByRole('button', { name: 'Skip this one' })).toBeVisible()
  await expect(list(page).getByText(/^[1-3] of 3/)).toBeVisible()
  expect(await frames(page).count()).toBe(0)
  await settled(request)
  // Nothing is asked for when nothing is made.
  await page.waitForTimeout(800)
  const asked = seen.length
  expect(asked).toBeGreaterThan(0)
  await page.waitForTimeout(900)
  expect(seen.length).toBe(asked)
})

test('the mouse runs through the steps of a finished picture; its buttons and passing over do not', async ({ page, request }) => {
  await makeSheet(request, 'to run back', 2)
  await open(page)
  await results(page)
  const tile = list(page).locator('section').first().locator('.tile-box').first()
  const rewind = tile.locator('[data-rewind]')
  const box = (await tile.boundingBox())!
  const at = (share: number, down = 0.4) => page.mouse.move(box.x + box.width * share, box.y + box.height * down)
  await at(0.5)
  await at(0.4)
  expect(await rewind.count(), 'passing over does nothing').toBe(0)
  await page.waitForTimeout(400)
  await at(0.02)
  await expect(rewind).toHaveAttribute('data-rewind', '1')
  await expect(rewind).toHaveText('1 / 4')
  await at(0.8)
  await expect(rewind).toHaveAttribute('data-rewind', '4')
  await at(0.95)
  await expect(rewind).toHaveCount(0)
  await at(0.1)
  await expect(rewind).toHaveCount(1)
  await tile.getByRole('button', { name: /view large/ }).hover()
  await expect(rewind).toHaveCount(0)
  await at(0.1)
  await expect(rewind).toHaveCount(1)
  await page.mouse.move(2, 2)
  await expect(rewind).toHaveCount(0)
  // Turned off in Settings.
  await page.evaluate(() => localStorage.setItem('nyxdiffusion.livePath', '0'))
  await at(0.5)
  await page.waitForTimeout(400)
  await at(0.1)
  await page.waitForTimeout(200)
  await expect(rewind).toHaveCount(0)
})

/** A flat picture as a data URL. */
function flat(grey: number) {
  const chunk = (name: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(name), data])
    let crc = -1
    for (const byte of body) {
      crc ^= byte
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
    }
    const out = Buffer.alloc(body.length + 8)
    out.writeUInt32BE(data.length)
    body.copy(out, 4)
    out.writeInt32BE(~crc, body.length + 4)
    return out
  }
  const head = Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 0, 0, 0, 0])
  return `data:image/png;base64,${Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(Buffer.from([0, grey]))), chunk('IEND', Buffer.alloc(0))]).toString('base64')}`
}

/** The jobs and the live picture as given, whatever the engine is at. */
async function given(page: Page, job: Record<string, unknown>, live: () => Partial<LiveWork>) {
  await page.route('**/nyxdiffusion/jobs', async (route) => {
    const answer = await route.fetch()
    const plain = { kind: 'finish', state: 'running', total: 2, done: 0, progress: 0.1, error: '', pictures: [], sheet: '', label: '', notes: {}, id: 'given' }
    await route.fulfill({ response: answer, json: { ...(await answer.json()), jobs: [{ ...plain, ...job }] } })
  })
  let seq = 1
  await page.route('**/nyxdiffusion/live?*', (route) => route.fulfill({ json: work({ job: 'given', ...live(), seq: ++seq }) }))
}

test('a finish puts brackets round the spot the detailer is on and says which it is', async ({ page, request }) => {
  await makeSheet(request, 'its face is gone over', 2)
  const [sheet] = await sheets(request)
  const [first] = sheet.pictures
  let box: LiveWork['box'] = [0.25, 0.1, 0.5, 0.3]
  await given(page, {}, () => ({ source: first.id, stage: 'detail', name: 'face', box, step: 3, steps: 10 }))
  const skipped: unknown[] = []
  await page.route('**/nyxdiffusion/live/skip', (route) => {
    skipped.push(route.request().postDataJSON())
    return route.fulfill({ json: { skipped: false } })
  })
  await open(page)
  await results(page)
  const corners = list(page).locator('[data-live-box]')
  await expect(corners).toHaveCount(1)
  await expect(list(page).getByText(/^ADetailer: .+ · step 3 of 10$/)).toBeVisible()
  const tile = (await list(page).locator('.tile-box').filter({ has: page.locator('[data-live-box]') }).boundingBox())!
  await expect.poll(async () => Math.round(((await corners.boundingBox())!.width / tile.width) * 100)).toBe(50)
  expect(Math.round((((await corners.boundingBox())!.y - tile.y) / tile.height) * 100)).toBe(10)
  // Nothing found yet: no brackets, still said.
  box = null
  await expect(corners).toHaveCount(0)
  // Too late to skip it is said.
  await list(page).getByRole('button', { name: 'Skip this one' }).click()
  await expect(page.getByText('Too late to skip it')).toBeVisible()
  expect(skipped).toEqual([{ unit: 1, place: 0 }])
})

test('a picture on its own has no skip, one of two has', async ({ page, request }) => {
  await makeSheet(request, 'before it', 1)
  const job = { kind: 'sheet', sheet: 'not-here-yet', total: 1 }
  await given(page, job, () => ({ frames: [flat(90)] }))
  await open(page)
  await results(page)
  await expect(frames(page)).toBeVisible()
  await expect(list(page).getByText(/^1 of 1/)).toBeVisible()
  await expect(list(page).getByRole('button', { name: 'Skip this one' })).toHaveCount(0)
  job.total = 2
  await expect(list(page).getByRole('button', { name: 'Skip this one' })).toHaveCount(1)
})

test('with no motion the frames are stills, none sooner than 0.8 s after another', async ({ page, request }) => {
  await makeSheet(request, 'before it', 1)
  await page.addInitScript(() => localStorage.setItem('nyxdiffusion.motion', 'none'))
  let grey = 0
  await given(page, { kind: 'sheet', sheet: 'not-here-yet' }, () => ({ frames: [flat((grey += 5) % 250)] }))
  await open(page)
  await results(page)
  await expect(frames(page)).toHaveCount(1)
  const changes = (await page.evaluate(`new Promise((done) => {
    const at = []
    let was = ''
    const timer = setInterval(() => {
      const now = document.querySelector('[data-live-frame]')?.src ?? ''
      if (now !== was) at.push(performance.now())
      was = now
      if (at.length === 5) {
        clearInterval(timer)
        done(at)
      }
    }, 10)
  })`)) as number[]
  const gaps = changes.slice(2).map((time, place) => time - changes[place + 1])
  expect(Math.min(...gaps)).toBeGreaterThan(750)
})

test('Settings: both switches are kept', async ({ page }) => {
  await open(page)
  await page.getByRole('navigation', { name: 'Stations' }).getByRole('button', { name: 'Settings' }).click()
  await page.getByRole('searchbox').or(page.getByPlaceholder(/setting/i)).first().fill('live preview')
  await page.getByRole('button', { name: /Live preview/ }).first().click()
  const area = page.locator('[data-setting="live"]')
  for (const [name, key] of [['Show each step on the tile', 'livePicture'], ['Replay the steps under the mouse', 'livePath']]) {
    const toggle = area.locator('label', { hasText: name }).getByRole('switch')
    await expect(toggle).toBeChecked()
    await toggle.click()
    await expect(toggle).not.toBeChecked()
    expect(await page.evaluate((id) => localStorage.getItem(`nyxdiffusion.${id}`), key)).toBe('0')
  }
})
