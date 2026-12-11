import { expect, test } from '@playwright/test'

import { goTo, open, settled, sheets as pictureSheets } from './helpers'

// The Audio station on the fake host: a song asked with its words, a sheet of sounds with their
// players, and a sound put on a film of the Video station.
test.describe.configure({ mode: 'serial' })

const sounds = (page: import('@playwright/test').Page) => page.locator('[data-sound]')

test('a sheet of songs is made with their words and kept apart from pictures', async ({ page, request }) => {
  await page.addInitScript(() => localStorage.removeItem('nyxdiffusion.audio.form'))
  await open(page)
  await goTo(page, 'Audio')
  const form = page.getByRole('complementary', { name: 'The sound to make' })
  const make = form.getByRole('button', { name: 'Make 2 sounds' })
  await expect(make).toBeDisabled()
  await form.getByRole('combobox', { name: 'Model' }).click()
  await page.getByRole('option', { name: 'fake-song.safetensors' }).click()
  await form.getByLabel('Style', { exact: true }).fill('a calm folk song')
  await form.getByLabel('Words of the song').fill('[verse]\nla la')
  await form.getByRole('combobox', { name: 'Key' }).click()
  await page.getByRole('option', { name: 'E minor', exact: true }).click()
  await make.click()
  await settled(request)
  await expect(sounds(page)).toHaveCount(2)
  await expect(sounds(page).first().locator('audio')).toHaveAttribute('src', /\/library\/[0-9a-f]+\/sound$/)
  const { sheets } = await (await request.get('/nyxdiffusion/sounds')).json()
  const asked = sheets[0].pictures[0].params
  expect([asked.lyrics, asked.key, asked.family]).toEqual(['[verse]\nla la', 'E minor', 'ace_step15'])
  const played = await (await request.get(`/nyxdiffusion/library/${sheets[0].pictures[0].id}/sound`)).body()
  expect(played.subarray(0, 4).toString()).toBe('fLaC')

  // A sound model has no song settings.
  await form.getByRole('combobox', { name: 'Model' }).click()
  await page.getByRole('option', { name: 'fake-sounds.safetensors' }).click()
  await expect(form.getByLabel('Words of the song')).toHaveCount(0)
  await expect(form.getByLabel('What it sounds like')).toBeVisible()
  const pictures = (await pictureSheets(request)).flatMap((sheet) => sheet.pictures.map((one) => one.id))
  expect(pictures).not.toContain(sheets[0].pictures[0].id)
})

test('a sound is put on a film', async ({ page, request }) => {
  await page.addInitScript(() => localStorage.removeItem('nyxdiffusion.video.form'))
  await open(page)
  await goTo(page, 'Video')
  const form = page.getByRole('complementary', { name: 'The film to make' })
  await form.getByLabel('What happens').fill('circles drift')
  await form.getByRole('button', { name: /^Make \d+ films?$/ }).click()
  await settled(request)
  await page.locator('[data-film]').first().click()
  const player = page.getByRole('dialog')
  await expect(player.getByRole('combobox', { name: 'Sound for the film' })).toBeVisible()
  const was = await player.locator('video').getAttribute('src')
  await player.getByRole('button', { name: 'Use this sound' }).click()
  // The player shows the new film, the same pictures with the sound.
  await expect(player.locator('video')).not.toHaveAttribute('src', was ?? '')
  const { sheets } = await (await request.get('/nyxdiffusion/videos')).json()
  type Film = { params: { sound_of?: string }; video: { sound: boolean } }
  const made = (sheets as { pictures: Film[] }[]).flatMap((sheet) => sheet.pictures).find((film) => film.params.sound_of)!
  expect(made.video.sound).toBe(true)
})
