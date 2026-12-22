import { expect, test } from '@playwright/test'

import { goTo, makeSheet, open, settled, sheets } from './helpers'

// A film carried on from the end of another (web.py answer_video with "after"): the new film
// starts on the last frame of the one before, and the two are joined by the film editor's route.
// Both films end on a picture, so the fake host's films say their true length (6 frames).
test.describe.configure({ mode: 'serial' })

const films = (page: import('@playwright/test').Page) => page.locator('[data-film]')

test('a film carried on from its end, and the two joined into one', async ({ page, request }) => {
  await makeSheet(request, 'three squares', 3)
  const ids = (await sheets(request))[0].pictures.map((picture) => picture.id)
  for (const id of ids) expect((await request.post('/nyxdiffusion/mark', { data: { id, picked: true } })).ok()).toBe(true)
  const { tray } = await (await request.get('/nyxdiffusion/library')).json()
  const seed = (id: string) => String(tray.find((one: { id: string }) => one.id === id).params.seed)
  await page.addInitScript(() => localStorage.removeItem('nyxdiffusion.video.form'))
  await open(page)
  await goTo(page, 'Video')
  const form = page.getByRole('complementary', { name: 'Video to make' })
  await form.getByLabel('What happens').fill('the squares turn into one another')
  await form.getByRole('slider').nth(1).focus() // Films: one
  await page.keyboard.press('Home')
  await form.getByRole('group', { name: 'Start on' }).getByRole('button', { name: `Seed ${seed(ids[0])}`, exact: true }).click()
  await form.getByRole('group', { name: 'End on' }).getByRole('button', { name: `Seed ${seed(ids[1])}`, exact: true }).click()
  const made = page.waitForResponse((answer) => answer.url().endsWith('/nyxdiffusion/video') && answer.request().method() === 'POST')
  await form.getByRole('button', { name: 'Make 1 video' }).click()
  const { sheet } = await (await made).json()
  await settled(request)
  const { sheets: before } = await (await request.get('/nyxdiffusion/videos')).json()
  const first = before.find((one: { id: string }) => one.id === sheet).pictures[0]
  const tile = page.locator(`[data-film="${first.id}"]`)
  await expect(tile).toHaveCount(1)

  // A film that carries nothing on has nothing to join with.
  await tile.click()
  const player = page.getByRole('dialog')
  await expect(player.getByRole('button', { name: 'Join with preceding videos' })).toHaveCount(0)
  await player.getByRole('button', { name: 'Carry on from its end' }).click()
  await expect(player).toHaveCount(0)
  // It starts on the film's end in place of a picture; that can be undone and done again.
  const carries = form.getByRole('group', { name: 'Continues a video' })
  await expect(carries).toBeVisible()
  await expect(form.getByRole('group', { name: 'Start on' })).toHaveCount(0)
  await carries.getByRole('button', { name: 'Start on a picture instead' }).click()
  await expect(form.getByRole('group', { name: 'Start on' })).toBeVisible()
  // No picture to start on: the film's end alone is the start.
  await form.getByRole('group', { name: 'Start on' }).getByRole('button', { name: 'None', exact: true }).click()
  await expect(form.getByRole('button', { name: 'Add a picture to pass through' })).toHaveCount(0)
  await tile.click()
  await player.getByRole('button', { name: 'Carry on from its end' }).click()
  await expect(carries).toBeVisible()
  // Pictures to pass through are offered with an end: the film's end counts as a start.
  await expect(form.getByRole('button', { name: 'Add a picture to pass through' })).toHaveCount(1)
  await form.getByRole('group', { name: 'End on' }).getByRole('button', { name: `Seed ${seed(ids[2])}`, exact: true }).click()

  const asking = page.waitForRequest((call) => call.url().endsWith('/nyxdiffusion/video') && call.method() === 'POST')
  const making = page.waitForResponse((answer) => answer.url().endsWith('/nyxdiffusion/video') && answer.request().method() === 'POST')
  await form.getByRole('button', { name: 'Make 1 video' }).click()
  const body = (await asking).postDataJSON()
  expect([body.after, body.first, body.last, body.between]).toEqual([first.id, '', ids[2], []])
  const second = (await (await making).json()).sheet
  await settled(request)
  const { sheets: after } = await (await request.get('/nyxdiffusion/videos')).json()
  const carried = after.find((one: { id: string }) => one.id === second).pictures[0]
  expect(carried.params.after).toBe(first.id)

  // Joined: the film before first, the carried one a frame in.
  await page.locator(`[data-film="${carried.id}"]`).click()
  const joined = page.waitForResponse((answer) => answer.url().endsWith('/nyxdiffusion/video/edit'))
  await player.getByRole('button', { name: 'Join with preceding videos' }).click()
  const answer = await joined
  expect(answer.ok()).toBe(true)
  const clips = answer.request().postDataJSON().edit.clips
  expect(clips.map((clip: { id: string }) => clip.id)).toEqual([first.id, carried.id])
  expect(clips[0].from).toBe(0)
  expect(clips[1].from).toBeCloseTo(1 / 24, 5)
  const film = (await answer.json()).film
  await expect(page.locator(`[data-film="${film.id}"]`)).toHaveCount(1)
  await expect(films(page).first()).toHaveAttribute('data-film', film.id)

  // The carried film finished, and carried on from its finished version: three films in a chain.
  await page.locator(`[data-film="${carried.id}"]`).click()
  const finishing = page.waitForResponse((reply) => reply.url().endsWith('/nyxdiffusion/video/finish'))
  await player.getByRole('button', { name: 'Make in full', exact: true }).click()
  expect((await finishing).ok()).toBe(true)
  // Opened before the page has heard of the full version: it comes into the open window.
  let release = () => {}
  const held = new Promise<void>((done) => (release = done))
  await page.route('**/nyxdiffusion/videos', async (route) => {
    await held
    await route.continue()
  })
  await settled(request)
  await page.locator(`[data-film="${carried.id}"]`).click()
  await expect(player.getByRole('button', { name: 'Carry on from its end' })).toBeVisible()
  release()
  await expect(player.getByRole('button', { name: 'Full steps', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await player.getByRole('button', { name: 'Close' }).click()
  const { sheets: later } = await (await request.get('/nyxdiffusion/videos')).json()
  const finished = later.find((one: { id: string }) => one.id === second).pictures[0].finished
  expect(finished).toBeTruthy()
  await page.locator(`[data-film="${carried.id}"]`).click()
  await expect(player.getByRole('button', { name: 'Full steps', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await player.getByRole('button', { name: 'Carry on from its end' }).click()
  await form.getByRole('group', { name: 'End on' }).getByRole('button', { name: `Seed ${seed(ids[0])}`, exact: true }).click()
  const third = page.waitForResponse((reply) => reply.url().endsWith('/nyxdiffusion/video') && reply.request().method() === 'POST')
  await form.getByRole('button', { name: 'Make 1 video' }).click()
  const thirdSheet = (await (await third).json()).sheet
  await settled(request)
  const { sheets: last } = await (await request.get('/nyxdiffusion/videos')).json()
  const ending = last.find((one: { id: string }) => one.id === thirdSheet).pictures[0]
  expect(ending.params.after).toBe(finished)
  await page.locator(`[data-film="${ending.id}"]`).click()
  const chained = page.waitForResponse((reply) => reply.url().endsWith('/nyxdiffusion/video/edit'))
  await player.getByRole('button', { name: 'Join with preceding videos' }).click()
  const all = await chained
  expect(all.ok()).toBe(true)
  const three = all.request().postDataJSON().edit.clips
  expect(three.map((clip: { id: string }) => clip.id)).toEqual([first.id, finished, ending.id])
  expect(three.map((clip: { from: number }) => clip.from > 0)).toEqual([false, true, true])
})
