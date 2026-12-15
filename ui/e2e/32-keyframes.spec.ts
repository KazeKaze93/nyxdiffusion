import { expect, test } from '@playwright/test'

import { goTo, makeSheet, open, settled, sheets } from './helpers'

// A film through keyframes in the Video station (web.py answer_video with "between"): one stretch
// from each picture to the next, on the fake host whose films blend the first picture into the
// last; the stretches then joined into one film by the film editor's route (/video/edit).
test.describe.configure({ mode: 'serial' })

test('a film through keyframes: pictures to pass through, stretches made and joined', async ({ page, request }) => {
  await makeSheet(request, 'four squares', 4)
  const ids = (await sheets(request))[0].pictures.map((picture) => picture.id)
  for (const id of ids) expect((await request.post('/nyxdiffusion/mark', { data: { id, picked: true } })).ok()).toBe(true)
  const { tray } = await (await request.get('/nyxdiffusion/library')).json()
  const seeds = ids.map((id) => String(tray.find((one: { id: string }) => one.id === id).params.seed))
  await page.addInitScript(() => localStorage.removeItem('nyxdiffusion.video.form'))
  await open(page)
  await goTo(page, 'Video')
  const form = page.getByRole('complementary', { name: 'The film to make' })
  const add = form.getByRole('button', { name: 'Add a picture to pass through' })
  await form.getByLabel('What happens').fill('the squares turn into one another')
  // Only between a first and a last picture.
  await expect(add).toHaveCount(0)
  await form.getByRole('group', { name: 'Start on' }).getByRole('button', { name: `Seed ${seeds[0]}`, exact: true }).click()
  await expect(add).toHaveCount(0)
  await form.getByRole('group', { name: 'End on' }).getByRole('button', { name: `Seed ${seeds[3]}`, exact: true }).click()
  await expect(add).toHaveCount(1)
  await form.getByRole('group', { name: 'Start on' }).getByRole('button', { name: 'None', exact: true }).click()
  await expect(add).toHaveCount(0)
  await form.getByRole('group', { name: 'Start on' }).getByRole('button', { name: `Seed ${seeds[0]}`, exact: true }).click()
  await expect(form.getByText('Length', { exact: true })).toBeVisible()
  await add.click()
  await form.getByRole('group', { name: 'Pass through 1' }).getByRole('button', { name: `Seed ${seeds[1]}`, exact: true }).click()
  await add.click()
  await form.getByRole('group', { name: 'Pass through 2' }).getByRole('button', { name: `Seed ${seeds[2]}`, exact: true }).click()
  await expect(form.getByText('Length of each stretch')).toBeVisible()
  // At most four; one taken out and put back.
  await add.click()
  await add.click()
  await expect(add).toHaveCount(0)
  await form.getByRole('button', { name: 'Take out picture 4 to pass through' }).click()
  await form.getByRole('button', { name: 'Take out picture 3 to pass through' }).click()
  await expect(form.getByRole('group', { name: /^Pass through \d$/ })).toHaveCount(2)
  await form.getByRole('slider').nth(1).focus() // Films: one
  await page.keyboard.press('Home')
  const make = form.getByRole('button', { name: 'Make 1 film' })

  const making = page.waitForRequest((call) => call.url().endsWith('/nyxdiffusion/video') && call.method() === 'POST')
  const made = page.waitForResponse((answer) => answer.url().endsWith('/nyxdiffusion/video') && answer.request().method() === 'POST')
  const joined = page.waitForResponse((answer) => answer.url().endsWith('/nyxdiffusion/video/edit'), { timeout: 60_000 })
  await make.click()
  const body = (await making).postDataJSON()
  expect([body.first, body.between, body.last]).toEqual([ids[0], [ids[1], ids[2]], ids[3]])
  expect((await made).ok()).toBe(true)
  await settled(request)

  // Three stretches on the sheet, from each picture to the next; joined into one film at once.
  const answer = await joined
  expect(answer.ok()).toBe(true)
  const sent = answer.request().postDataJSON().edit
  const { sheets: filmSheets } = await (await request.get('/nyxdiffusion/videos')).json()
  const stretches = filmSheets.find((sheet: { pictures: { params: { keys?: unknown } }[] }) => sheet.pictures.some((film) => film.params.keys)).pictures
  expect(stretches.map((film: { params: { first: string; last: string } }) => [film.params.first, film.params.last]).sort())
    .toEqual([[ids[0], ids[1]], [ids[1], ids[2]], [ids[2], ids[3]]].sort())
  const ordered = [...stretches].sort((a, b) => a.params.keys.part - b.params.keys.part)
  expect(sent.clips.map((clip: { id: string }) => clip.id)).toEqual(ordered.map((film: { id: string }) => film.id))
  expect(sent.clips[0].from).toBe(0)
  expect(sent.clips[1].from).toBeCloseTo(1 / 24, 5)
  expect(sent.clips.every((clip: { speed: number; fade: number }) => clip.speed === 1 && clip.fade === 0)).toBe(true)
  const film = (await answer.json()).film
  expect(film.params.edit.clips).toHaveLength(3)
  // The joined film is on a sheet of its own; the stretches can be joined again by hand.
  await expect(page.locator(`[data-film="${film.id}"]`)).toHaveCount(1)
  const again = page.waitForResponse((reply) => reply.url().endsWith('/nyxdiffusion/video/edit'))
  await page.getByRole('button', { name: 'Join the stretches' }).click()
  expect((await again).ok()).toBe(true)
})
