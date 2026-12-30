import { expect, test, type Page } from '@playwright/test'

import { clearFrame, frameSlot, goTo, makeSheet, open, putFrame, results, settled, sheets } from './helpers'

// The Video station's middle: the first and last frame in the video's own shape, what the filled
// frames make, which part of a picture is kept, the sound, the time the last one took; and the
// tray, whose first actions follow the station on the page.
test.describe.configure({ mode: 'serial' })
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

const note = (page: Page) => page.getByRole('note', { name: 'What will be made' })
const asked = (page: Page) => page.waitForRequest((call) => call.url().endsWith('/nyxdiffusion/video') && call.method() === 'POST')

let ids: string[] = []

async function station(page: Page) {
  await page.addInitScript(() => localStorage.removeItem('nyxdiffusion.video.form'))
  await open(page)
  await goTo(page, 'Video')
  return page.getByRole('complementary', { name: 'Video to make' })
}

/** The tray's panel of a picture. */
async function panel(page: Page, id: string) {
  await page.mouse.move(5, 5)
  await expect(page.locator('[data-tray-panel]')).toHaveCount(0)
  await page.locator('footer').getByRole('button', { name: /^Seed \d+/ }).filter({ has: page.locator(`img[src*="${id}"]`) }).hover()
  return page.locator('[data-tray-panel]')
}

test('the frames say what will be made; swapped, dropped on, taken out', async ({ page, request }) => {
  await makeSheet(request, 'two lanterns', 2)
  ids = (await sheets(request))[0].pictures.map((picture) => picture.id)
  for (const id of ids) expect((await request.post('/nyxdiffusion/mark', { data: { id, picked: true } })).ok()).toBe(true)
  await station(page)
  await expect(note(page)).toContainText(/^Text to video · \d+ × \d+ · \d+\.\d s · 24 FPS · with sound$/)
  await expect(page.getByRole('button', { name: 'Swap the first and the last frame' })).toHaveCount(0)
  await putFrame(page, 'First frame', ids[0])
  await expect(note(page)).toContainText('Image to video')
  // The only frame swapped over: the video ends on it.
  await page.getByRole('button', { name: 'Swap the first and the last frame' }).click()
  await expect(frameSlot(page, 'Last frame').locator(`img[src*="${ids[0]}"]`)).toHaveCount(1)
  await expect(note(page)).toContainText('Video ending on a picture')
  // Dropped from the tray onto the empty one.
  await page.locator('footer').getByRole('button', { name: /^Seed \d+/ }).filter({ has: page.locator(`img[src*="${ids[1]}"]`) }).dragTo(frameSlot(page, 'First frame'))
  await expect(frameSlot(page, 'First frame').locator(`img[src*="${ids[1]}"]`)).toHaveCount(1)
  await expect(note(page)).toContainText('First and last frame to video')
  await clearFrame(page, 'Last frame')
  await expect(note(page)).toContainText('Image to video')
})

test('a picture is chosen from the whole library too, by its words', async ({ page, request }) => {
  await makeSheet(request, 'a quiet heron', 1)
  const heron = (await sheets(request))[0].pictures[0].id
  await station(page)
  await frameSlot(page, 'First frame').getByRole('button').click()
  const picker = page.getByRole('dialog', { name: 'First frame' })
  await picker.getByRole('radio', { name: 'Library' }).click()
  await picker.getByRole('searchbox', { name: 'Search the library' }).fill('no such words at all')
  await expect(picker).toContainText('Nothing in the library has these words.')
  await picker.getByRole('searchbox', { name: 'Search the library' }).fill('quiet heron')
  await expect(picker.getByRole('button', { name: /^Seed / })).toHaveCount(1)
  await picker.getByRole('button', { name: /^Seed / }).click()
  await expect(frameSlot(page, 'First frame').locator(`img[src*="${heron}"]`)).toHaveCount(1)
})

test('which part of a picture of another shape is kept is chosen here and sent', async ({ page, request }) => {
  await station(page)
  await putFrame(page, 'First frame', ids[0])
  const picture = frameSlot(page, 'First frame').locator('img')
  await expect(picture).toHaveCSS('object-position', '50% 50%')
  // An upright picture in a wide video: up and down only.
  const movable = frameSlot(page, 'First frame').getByRole('img', { name: /^Which part of the picture is kept/ })
  await movable.focus()
  await page.keyboard.press('ArrowRight')
  await expect(picture).toHaveCSS('object-position', '50% 50%')
  await page.keyboard.press('ArrowUp')
  await expect(picture).toHaveCSS('object-position', '50% 45%')
  // Dragged down as far as it goes: its top is kept.
  const box = (await picture.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + 20)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2, box.y + 2000, { steps: 4 })
  await page.mouse.up()
  await expect(picture).toHaveCSS('object-position', '50% 0%')
  const form = page.getByRole('complementary', { name: 'Video to make' })
  await form.getByLabel('Prompt', { exact: true }).fill('the lantern sways')
  const asking = asked(page)
  await form.getByRole('button', { name: 'Generate 1 video' }).click()
  const body = (await asking).postDataJSON()
  expect([body.first, body.first_crop, 'last_crop' in body]).toEqual([ids[0], [0.5, 0], false])
  await expect.poll(async () => (await (await request.get('/nyxdiffusion/videos')).json()).sheets[0]?.pictures[0]?.params.first_crop).toEqual([0.5, 0])
  await settled(request)
})

test('the sound: said in words of its own, or left out; the time the last one took', async ({ page, request }) => {
  const form = await station(page)
  await form.getByLabel('Prompt', { exact: true }).fill('a lantern by the sea')
  // A length of its own: another spec may have left a film of the usual one, in full.
  for (let step = 0; step < 3; step++) await form.getByRole('slider', { name: 'Duration' }).press('ArrowRight')
  await form.getByRole('textbox', { name: 'What is heard' }).fill('waves on stones')
  await form.getByRole('textbox', { name: 'Spoken words' }).fill('Good night')
  let asking = asked(page)
  await form.getByRole('button', { name: 'Generate 1 video' }).click()
  let body = (await asking).postDataJSON()
  expect([body.sound, body.sound_words, body.speech]).toEqual([true, 'waves on stones', 'Good night'])
  await settled(request)
  await expect(form).toContainText(/The last one like this took /)
  // The time is of the same settings: another quality has none yet.
  await form.getByRole('radio', { name: 'Full' }).click()
  await expect(form).not.toContainText(/The last one like this took /)
  await form.getByRole('switch', { name: 'Sound' }).click()
  await expect(form.getByRole('textbox', { name: 'What is heard' })).toHaveCount(0)
  await expect(note(page)).toContainText('no sound')
  asking = asked(page)
  await form.getByRole('button', { name: 'Generate 1 video' }).click()
  body = (await asking).postDataJSON()
  expect([body.sound, body.fast]).toEqual([false, false])
  await settled(request)
  // A model that makes no sound has no such settings.
  await form.getByRole('combobox', { name: 'Model' }).click()
  await page.getByRole('option', { name: 'fake-wan-flf2v.safetensors' }).click()
  await expect(form.getByRole('switch', { name: 'Sound' })).toHaveCount(0)
  await expect(note(page)).not.toContainText('sound')
})

test('more are asked for while one is being made, and as many as 64 at once', async ({ page }) => {
  let posts = 0
  await page.route('**/nyxdiffusion/video', (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    posts += 1
    return route.fulfill({ status: 400, json: { error: 'stopped here' } })
  })
  await page.route('**/nyxdiffusion/jobs', async (route) => {
    const answer = await (await route.fetch()).json()
    return route.fulfill({ json: { ...answer, jobs: [...answer.jobs, { id: 'busy', kind: 'video', state: 'running', done: 0, total: 1, label: 'a film', error: '' }] } })
  })
  const form = await station(page)
  await form.getByLabel('Prompt', { exact: true }).fill('a lantern')
  await form.getByRole('spinbutton', { name: 'Variants' }).fill('64')
  await form.getByRole('button', { name: 'Generate 64 videos' }).click()
  await expect.poll(() => posts).toBe(1)
  await expect(form.getByRole('alert')).toHaveText('stopped here')
  // The seed is empty for a new one each time.
  await expect(form.getByRole('textbox', { name: 'Seed' })).toHaveValue('')
})

test('the top bar names the model of the station, not the checkpoint', async ({ page }) => {
  const form = await station(page)
  await expect(page.locator('header').first()).toContainText('fake-video.safetensors')
  await form.getByRole('combobox', { name: 'Model' }).click()
  await page.getByRole('option', { name: 'fake-wan-i2v.safetensors' }).click()
  await expect(page.locator('header').first()).toContainText('fake-wan-i2v.safetensors')
  await results(page)
  await expect(page.locator('header').first()).not.toContainText('fake-wan-i2v.safetensors')
})

test('the tray offers what the station can do first, the rest behind More', async ({ page }) => {
  const form = await station(page)
  await expect(page.locator('footer').getByRole('button', { name: 'With these' })).toHaveCount(0)
  let tray = await panel(page, ids[0])
  await expect(tray.getByRole('button', { name: 'Fix', exact: true })).toHaveCount(0)
  await tray.getByRole('button', { name: 'Use as last frame' }).click()
  await expect(frameSlot(page, 'Last frame').locator(`img[src*="${ids[0]}"]`)).toHaveCount(1)
  tray = await panel(page, ids[1])
  await tray.getByRole('button', { name: 'Use as first frame' }).click()
  await expect(frameSlot(page, 'First frame').locator(`img[src*="${ids[1]}"]`)).toHaveCount(1)
  tray = await panel(page, ids[1])
  await tray.getByRole('button', { name: 'More', exact: true }).click()
  await expect(tray.getByRole('button', { name: 'Fix', exact: true })).toBeVisible()
  // A model with no last frame does not offer one.
  await form.getByRole('combobox', { name: 'Model' }).click()
  await page.getByRole('option', { name: 'fake-wan-i2v.safetensors' }).click()
  tray = await panel(page, ids[1])
  await expect(tray.getByRole('button', { name: 'Use as first frame' })).toBeVisible()
  await expect(tray.getByRole('button', { name: 'Use as last frame' })).toHaveCount(0)
  // Where nothing is the station's own, all are offered at once.
  await results(page)
  tray = await panel(page, ids[1])
  await expect(tray.getByRole('button', { name: 'Animate', exact: true })).toBeVisible()
  await expect(tray.getByRole('button', { name: 'More', exact: true })).toHaveCount(0)
})

test('[VIDEO-001] the newest video waits in the panel, a click plays another, the fold of a small window gives it room', async ({ page }) => {
  await station(page)
  const chosen = page.getByRole('complementary', { name: 'Chosen video' })
  const tiles = page.locator('[data-film]')
  await expect.poll(() => tiles.count()).toBeGreaterThan(1) // the list comes after the station
  // The newest one is there and does not play by itself.
  await expect(tiles.first()).toHaveAttribute('aria-pressed', 'true')
  expect(await chosen.locator('video').evaluate((one: HTMLVideoElement) => one.autoplay)).toBe(false)
  await tiles.last().click()
  await expect(tiles.last()).toHaveAttribute('aria-pressed', 'true')
  await expect(tiles.first()).toHaveAttribute('aria-pressed', 'false')
  const id = await tiles.last().getAttribute('data-film')
  await expect(chosen.locator('video')).toHaveAttribute('src', new RegExp(`/library/${id}/video$`))
  expect(await chosen.locator('video').evaluate((one: HTMLVideoElement) => one.autoplay)).toBe(true)
  // Large, and back to the same place.
  await tiles.last().dblclick()
  await expect(page.getByRole('dialog').locator('video')).toHaveAttribute('src', new RegExp(`/library/${id}/video$`))
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(tiles.last()).toHaveAttribute('aria-pressed', 'true')
  // In a small window the panel lies over the videos while one is chosen, and is put away.
  await page.setViewportSize({ width: 1000, height: 700 })
  await expect(chosen).toBeVisible()
  await chosen.getByRole('button', { name: 'Close' }).click()
  await expect(chosen).toBeHidden()
})
