import { expect, test } from '@playwright/test'

import { current, goTo, makeSheet, open, settled, sheets } from './helpers'

// The Video station on the fake host: a sheet of films, a film finished, a frame taken to Fix,
// and a film started on a picture in work. The fake host's films are a few frames without sound.
test.describe.configure({ mode: 'serial' })

const films = (page: import('@playwright/test').Page) => page.locator('[data-film]')

test('a sheet of films is made, finished, and a frame of it goes to Fix', async ({ page, request }) => {
  await page.addInitScript(() => localStorage.removeItem('nyxdiffusion.video.form'))
  await open(page)
  await goTo(page, 'Video')
  const form = page.getByRole('complementary', { name: 'The film to make' })
  const make = form.getByRole('button', { name: 'Make 2 films' })
  await expect(make).toBeDisabled()
  await form.getByLabel('What happens').fill('circles drift across the frame')
  await expect(form.getByRole('switch', { name: 'Fast drafts' })).toBeChecked()
  await make.click()
  await settled(request)
  await expect(films(page)).toHaveCount(2)
  await expect(films(page).first()).toContainText('draft')

  // Shown with its sound and finished: the same seed again, with all the steps.
  await films(page).first().click()
  const player = page.getByRole('dialog')
  await expect(player.locator('video')).toHaveAttribute('src', /\/library\/[0-9a-f]+\/video$/)
  await player.getByRole('button', { name: 'Finish', exact: true }).click()
  await expect(player).toHaveCount(0)
  await settled(request)
  await expect(films(page).first()).toContainText('finished')
  await films(page).first().click()
  await expect(player.getByRole('button', { name: 'Finished', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await player.getByRole('button', { name: 'Draft', exact: true }).click()
  await expect(player.getByRole('button', { name: 'Draft', exact: true })).toHaveAttribute('aria-pressed', 'true')

  // A frame taken out: a picture of its own, in work, open in Fix.
  const before = (await (await request.get('/nyxdiffusion/library')).json()).tray.length
  await player.getByRole('button', { name: 'Take this frame to Fix' }).click()
  await expect(current(page)).toHaveText('Fix')
  const { tray } = await (await request.get('/nyxdiffusion/library')).json()
  expect(tray.length).toBe(before + 1)
  expect(tray[tray.length - 1].params.frame_of.at).toBeGreaterThanOrEqual(0)

  // The films are not on Pick's sheets.
  const ids = (await sheets(request)).flatMap((sheet) => sheet.pictures.map((picture) => picture.id))
  const { sheets: filmSheets } = await (await request.get('/nyxdiffusion/videos')).json()
  expect(filmSheets[0].pictures.every((film: { id: string }) => !ids.includes(film.id))).toBe(true)
})

test('a picture in work starts a film, and Settings can hide the station', async ({ page, request }) => {
  await makeSheet(request, 'a teapot', 1)
  const id = (await sheets(request))[0].pictures[0].id
  expect((await request.post('/nyxdiffusion/mark', { data: { id, picked: true } })).ok()).toBe(true)
  await open(page)
  await goTo(page, 'Pick')
  await page.locator('footer').getByRole('button', { name: /^Seed \d+/ }).last().hover()
  await page.locator('[data-tray-panel]').getByRole('button', { name: 'Animate', exact: true }).click()
  await expect(current(page)).toHaveText('Video')
  const start = page.getByRole('group', { name: 'Start on' })
  await expect(start.getByRole('button', { pressed: true })).not.toHaveText('None')
  await start.getByRole('button', { name: 'None' }).click()
  await expect(start.getByRole('button', { name: 'None' })).toHaveAttribute('aria-pressed', 'true')

  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.locator('li[data-part="video"]').getByRole('switch', { name: 'Show Video' }).click()
  await expect(page.locator('header nav[aria-label="Stations"]').getByRole('button', { name: 'Video', exact: true })).toHaveCount(0)
  await request.post('/nyxdiffusion/setup', { data: { setup: null } })
})
