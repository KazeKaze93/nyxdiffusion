import { expect, test, type Page } from '@playwright/test'

import { current, open, settled, sheets } from './helpers'

// Face, a tool of Fix: a film of the picture whose face moves as the face in another film moves
// (LivePortrait). On the fake host the face is only nudged, a frame for each of the film's. The
// leading film is one of the library's or the user's own, taken in at once; the film made goes to
// the Video station on a sheet of its own.
test.describe.configure({ mode: 'serial' })

const panel = (page: Page) => page.locator('aside').filter({ hasText: 'Face video' })

test('Face: a film of one\'s own leads, the film made goes to Video', async ({ page, request }) => {
  const { settings } = await (await request.get('/nyxdiffusion/options')).json()
  const made = await request.post('/nyxdiffusion/sheet', {
    data: { request: { ...settings, prompt: 'a face looking ahead', count: 1, width: 512, height: 640, seed: 480480, cards: [], refs: [] } },
  })
  expect(made.ok()).toBe(true)
  await settled(request)
  const picture = (await sheets(request))[0].pictures[0]
  expect((await request.post('/nyxdiffusion/mark', { data: { id: picture.id, picked: true } })).ok()).toBe(true)

  // A film of the fake video model, read back as a file of one's own.
  const leading = await request.post('/nyxdiffusion/video', {
    data: { prompt: 'a head turning', model: 'fake-video.safetensors', count: 1, seed: 48, seconds: 1, width: 256, height: 256 },
  })
  expect(leading.ok()).toBe(true)
  await settled(request)
  const film = (await (await request.get('/nyxdiffusion/videos')).json()).sheets.flatMap((sheet: { pictures: { id: string; params: { seed?: number } }[] }) => sheet.pictures)
    .find((one: { params: { seed?: number } }) => one.params.seed === 48)
  const bytes = await (await request.get(`/nyxdiffusion/library/${film.id}/video`)).body()

  // The server's own refusals.
  expect(await (await request.get('/nyxdiffusion/portrait')).json()).toEqual({ missing: '' })
  const noFilm = await request.post('/nyxdiffusion/portrait', { data: { id: picture.id, source: picture.id } })
  expect([noFilm.status(), (await noFilm.json()).error]).toEqual([404, 'Choose a face video.'])
  const still = await request.post('/nyxdiffusion/videos/import?name=still.png', { data: Buffer.from('not a film') })
  expect([still.status(), (await still.json()).error]).toEqual([400, 'That file is not a readable video.'])

  await page.addInitScript(`sessionStorage.setItem('nyxdiffusion.begun', '1'); window.localStorage.setItem('nyxdiffusion.station', JSON.stringify({ station: 'fix', fixing: '${picture.id}' }))`)
  await open(page)
  await expect(current(page)).toHaveText('Fix')
  await page.getByRole('group', { name: 'Tool of the Fix station' }).getByRole('button', { name: 'LivePortrait', exact: true }).click()

  const make = panel(page).getByRole('button', { name: 'Make video' })
  await expect(make).toBeDisabled()
  await expect(page.getByRole('img', { name: 'The picture' })).toBeVisible()
  // The library's films are offered, the films Face made are not.
  await panel(page).getByRole('combobox', { name: 'Face video' }).click()
  await expect(page.getByRole('option', { name: /a head turning/ })).toBeVisible()
  await page.keyboard.press('Escape')

  // A film of one's own: taken in, chosen, shown, and the switch for its sound only when it has one.
  const taking = page.waitForResponse((answer) => answer.url().includes('/nyxdiffusion/videos/import') && answer.request().method() === 'POST')
  await panel(page).locator('[data-face-file]').setInputFiles({ name: 'my face.mp4', mimeType: 'video/mp4', buffer: bytes })
  expect((await taking).ok()).toBe(true)
  expect((await taking).url()).toContain('seconds=60') // a face is moved by a minute at most
  await expect(panel(page).getByRole('combobox', { name: 'Face video' })).toContainText('my face')
  await expect(panel(page).getByLabel('Source video')).toBeVisible()
  await expect(panel(page).getByRole('switch', { name: 'Video sound' })).toHaveCount(0)

  // Expressions at 150%: asked for as 1.5.
  const slider = panel(page).getByRole('slider')
  await slider.focus()
  for (let step = 0; step < 10; step++) await page.keyboard.press('ArrowRight')
  await expect(panel(page)).toContainText('150%')
  const asked = page.waitForRequest((sent) => sent.url().endsWith('/nyxdiffusion/portrait') && sent.method() === 'POST')
  await make.click()
  const body = (await asked).postDataJSON()
  expect([body.id, body.source, body.strength, body.sound]).toEqual([picture.id, picture.id, 1.5, false])
  await settled(request)

  // The film made plays in place of the picture; it is kept in Video, captioned as Face's.
  const playing = page.locator('[data-face-made]')
  await expect(playing).toBeVisible()
  const id = await playing.getAttribute('data-face-made')
  await expect(panel(page)).toContainText('Kept in Video.')
  const kept = (await (await request.get('/nyxdiffusion/videos')).json()).sheets
    .flatMap((sheet: { pictures: { id: string; width: number; height: number; params: { portrait?: { picture: string; strength: number } } }[] }) => sheet.pictures)
    .find((one: { id: string }) => one.id === id)
  expect([kept.width, kept.height, kept.params.portrait.picture, kept.params.portrait.strength]).toEqual([512, 640, picture.id, 1.5])
  await panel(page).getByRole('button', { name: 'Open the Video station' }).click()
  await expect(current(page)).toHaveText('Video')
  await expect(page.getByText('Made from a still by Face, a tool of Fix')).toBeVisible()
})
