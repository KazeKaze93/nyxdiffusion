import { expect, test } from '@playwright/test'

import { clearFrame, current, frameSlot, goTo, keptCount, makeSheet, open, results, settled, sheets } from './helpers'

// The Video station on the fake host: a sheet of films, a film finished, a frame taken to Fix,
// and a film started on a picture in work. The fake host's films are a few frames without sound.
test.describe.configure({ mode: 'serial' })

const films = (page: import('@playwright/test').Page) => page.locator('[data-film]')

test('a sheet of films is made, finished, and a frame of it goes to Fix', async ({ page, request }) => {
  await page.addInitScript(() => localStorage.removeItem('nyxdiffusion.video.form'))
  await open(page)
  await goTo(page, 'Video')
  const form = page.getByRole('complementary', { name: 'Video to make' })
  // Another file of the same run may have made films here before.
  const earlier: number = (await (await request.get('/nyxdiffusion/videos')).json()).sheets.flatMap((sheet: { pictures: unknown[] }) => sheet.pictures).length
  await expect(form.getByRole('button', { name: 'Generate 1 video' })).toBeVisible() // one, unless asked for more
  await form.getByRole('button', { name: 'Variants: more' }).click()
  const make = form.getByRole('button', { name: 'Generate 2 videos' })
  await expect(make).toBeDisabled()
  await form.getByLabel('Prompt', { exact: true }).fill('circles drift across the frame')
  await expect(form.getByRole('radio', { name: 'Draft' })).toBeChecked()
  // The job is asked for before it is waited for: else settled() may look before it is there.
  const making = page.waitForResponse((answer) => answer.url().endsWith('/nyxdiffusion/video') && answer.request().method() === 'POST')
  await make.click()
  expect((await making).ok()).toBe(true)
  await settled(request)
  await expect(films(page)).toHaveCount(earlier + 2)
  await expect(films(page).first()).toContainText('draft')

  // Shown with its sound and finished: the same seed again, with all the steps.
  await films(page).first().click()
  const player = page.getByRole('complementary', { name: 'Chosen video' })
  await expect(player.locator('video')).toHaveAttribute('src', /\/library\/[0-9a-f]+\/video$/)
  const askedMake = page.waitForResponse((answer) => /\/nyxdiffusion\/video/.test(answer.url()) && answer.request().method() === 'POST')
  await player.getByRole('button', { name: 'Regenerate with all steps', exact: true }).click()
  await askedMake
  await expect(player).toBeVisible() // the panel stays
  await settled(request)
  await expect(films(page).first()).toContainText('finished')
  await films(page).first().click()
  await expect(player.getByRole('radio', { name: 'Full steps', exact: true })).toBeChecked()
  await player.getByRole('radio', { name: 'Draft', exact: true }).click()
  await expect(player.getByRole('radio', { name: 'Draft', exact: true })).toBeChecked()

  // A frame taken out: a picture of its own, in work, open in Fix.
  const before = (await (await request.get('/nyxdiffusion/library')).json()).tray.length
  // The moment in the middle of the film, and what the film shows there and a frame before and after (24 in a second).
  const looked = await player.locator('video').evaluate(async (film: HTMLVideoElement) => {
    // Its length and first frame are read a moment after it is shown.
    if (film.readyState < 2) await new Promise((done) => film.addEventListener('loadeddata', done, { once: true }))
    const seen = async (at: number) => {
      const there = new Promise((done) => film.addEventListener('seeked', done, { once: true }))
      film.pause()
      film.currentTime = at
      await there
      const canvas = Object.assign(document.createElement('canvas'), { width: 128, height: 128 })
      canvas.getContext('2d')!.drawImage(film, 0, 0, 128, 128)
      return [...canvas.getContext('2d')!.getImageData(0, 0, 128, 128).data]
    }
    const others = [await seen(film.duration / 2 - 0.5 / 24), await seen(film.duration / 2 + 1.5 / 24)]
    const middle = await seen(film.duration / 2)
    return { id: film.src.match(/library\/([0-9a-f]+)\/video/)![1], at: film.currentTime, others, middle }
  })
  expect(looked.at).toBeGreaterThan(0)
  const askedFrame = page.waitForRequest((one) => one.url().endsWith('/video/frame'))
  await player.getByRole('button', { name: 'Send this frame to Fix' }).click()
  const { id: ofFilm, at } = (await askedFrame).postDataJSON()
  expect(ofFilm).toBe(looked.id)
  expect(at).toBeCloseTo(looked.at, 2)
  await expect(current(page)).toHaveText('Fix')
  const { tray } = await (await request.get('/nyxdiffusion/library')).json()
  expect(tray.length).toBe(before + 1)
  const frame = tray[tray.length - 1]
  expect(frame.params.frame_of).toEqual({ id: looked.id, at: expect.closeTo(looked.at, 2) })
  // The picture is that frame, and no other of the film.
  const kept = await page.evaluate(async (address) => {
    const picture = await createImageBitmap(await (await fetch(address)).blob())
    const canvas = Object.assign(document.createElement('canvas'), { width: 128, height: 128 })
    canvas.getContext('2d')!.drawImage(picture, 0, 0, 128, 128)
    return [...canvas.getContext('2d')!.getImageData(0, 0, 128, 128).data]
  }, `/nyxdiffusion/image/${frame.id}/full`)
  const apart = (other: number[]) => kept.reduce((sum, value, index) => sum + Math.abs(value - other[index]), 0) / kept.length
  for (const other of looked.others) expect(apart(looked.middle)).toBeLessThan(apart(other))

  // The films are not on Pick's sheets.
  const ids = (await sheets(request)).flatMap((sheet) => sheet.pictures.map((picture) => picture.id))
  const { sheets: filmSheets } = await (await request.get('/nyxdiffusion/videos')).json()
  expect(filmSheets[0].pictures.every((film: { id: string }) => !ids.includes(film.id))).toBe(true)
})

test('a film made into a seamless loop, and saved as a GIF', async ({ page, request }) => {
  await page.addInitScript(() => {
    if (sessionStorage.getItem('loop-cleared')) return
    sessionStorage.setItem('loop-cleared', '1')
    localStorage.removeItem('nyxdiffusion.video.loop')
  })
  await open(page)
  await goTo(page, 'Video')
  await expect(films(page)).not.toHaveCount(0) // counted once the list is read
  const before = await films(page).count()
  // The newest is of the test above; the oldest may be a film another file left.
  await films(page).first().click()
  const player = page.getByRole('complementary', { name: 'Chosen video' })
  const maker = player.getByRole('region', { name: 'Make a loop' })
  await expect(maker.getByRole('radio', { name: 'Blend' })).toHaveAttribute('aria-checked', 'true')
  await expect(maker.getByRole('switch', { name: 'Find the best end' })).toBeChecked()

  // The fake host's films are 6 frames: too short to blend; the reason is said.
  let asked: unknown = null
  page.on('request', (sent) => { if (sent.url().endsWith('/video/loop')) asked = sent.postDataJSON() })
  await maker.getByRole('button', { name: 'Make a loop' }).click()
  await expect(maker.getByRole('alert')).toHaveText('This video is too short to loop with a blend that long.')
  expect(asked).toMatchObject({ loop: { how: 'blend', blend: 0.5, trim: true } })

  // Back and forth: no blend to set; a new film beside it, opened, with no loop to make of it.
  await maker.getByRole('radio', { name: 'Back and forth' }).click()
  await expect(maker.getByRole('switch', { name: 'Find the best end' })).toHaveCount(0)
  await maker.getByRole('button', { name: 'Make a loop' }).click()
  // Encoding takes its time when the computer is busy.
  await expect(player.getByRole('region', { name: 'Make a loop' })).toHaveCount(0, { timeout: 60_000 })
  expect(asked).toMatchObject({ loop: { how: 'bounce' } })
  await expect(films(page)).toHaveCount(before + 1)
  const { sheets: all } = await (await request.get('/nyxdiffusion/videos')).json()
  const loop = all.flatMap((sheet: { pictures: { id: string; params: { loop?: unknown; seed: number }; video: { frames: number } }[] }) => sheet.pictures)
    .find((film: { params: { loop?: unknown } }) => film.params.loop)
  expect(loop.params.loop).toEqual({ how: 'bounce', blend: 0.5, trim: true })
  expect(loop.video.frames).toBe(10)
  await expect(player.locator('video')).toHaveAttribute('src', new RegExp(`/library/${loop.id}/video$`))

  // Saved as a GIF named by the seed.
  const saving = page.waitForEvent('download')
  await player.getByRole('link', { name: 'Save as GIF' }).click()
  const saved = await saving
  expect(saved.suggestedFilename()).toBe(`film-${loop.params.seed}.gif`)
  const gif = Buffer.concat(await (await saved.createReadStream()).toArray())
  expect(gif.subarray(0, 6).toString('latin1')).toBe('GIF89a')

  // The choice is kept for next time.
  await page.reload()
  await goTo(page, 'Video')
  await films(page).first().click()
  await expect(page.getByRole('complementary', { name: 'Chosen video' }).getByRole('region', { name: 'Make a loop' }).getByRole('radio', { name: 'Back and forth' }))
    .toHaveAttribute('aria-checked', 'true')
})

test('a picture in work starts a film, and Settings can hide the station', async ({ page, request }) => {
  await makeSheet(request, 'a teapot', 1)
  const id = (await sheets(request))[0].pictures[0].id
  expect((await request.post('/nyxdiffusion/mark', { data: { id, picked: true } })).ok()).toBe(true)
  await open(page)
  await results(page)
  await page.locator('footer').getByRole('button', { name: /^Seed \d+/ }).last().hover()
  await page.locator('[data-tray-panel]').getByRole('button', { name: 'Animate', exact: true }).click()
  await expect(current(page)).toHaveText('Video')
  await expect(frameSlot(page, 'First frame').locator('img')).toHaveCount(1)
  await clearFrame(page, 'First frame')
  await expect(frameSlot(page, 'First frame').locator('img')).toHaveCount(0)

  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Stations', exact: true }).click()
  const kept = page.waitForResponse((one) => one.url().endsWith('/nyxdiffusion/setup') && one.request().method() === 'POST')
  await page.locator('li[data-part="video"]').getByRole('switch', { name: 'Show Video' }).click()
  await expect(page.locator('nav[aria-label="Stations"]').getByRole('button', { name: 'Video', exact: true })).toHaveCount(0)
  // The page's own save first: one that came after this would hide the station from every test that follows.
  await kept
  await request.post('/nyxdiffusion/setup', { data: { setup: null } })
})

test('EasyCache is offered in full quality alone, asked for, kept and written on the film', async ({ page, request }) => {
  await page.addInitScript(() => {
    if (sessionStorage.getItem('cache-cleared')) return
    sessionStorage.setItem('cache-cleared', '1')
    localStorage.removeItem('nyxdiffusion.video.form')
  })
  await open(page)
  await goTo(page, 'Video')
  const form = page.getByRole('complementary', { name: 'Video to make' })
  const cache = form.getByRole('switch', { name: 'EasyCache' })
  // Not on MiniMax H3, whose films it spoils.
  await form.getByRole('radio', { name: 'Full' }).click()
  await expect(cache).toHaveCount(0)
  await form.getByRole('radio', { name: 'Draft' }).click()
  await form.getByRole('combobox', { name: 'Model' }).click()
  await page.getByRole('option', { name: 'fake-wan-t2v.safetensors', exact: true }).click()
  await expect(form.getByRole('radio', { name: 'Draft' })).toBeChecked()
  await expect(cache).toHaveCount(0) // the few steps of a fast LoRA leave none to skip
  await form.getByRole('radio', { name: 'Full' }).click()
  await expect(cache).not.toBeChecked()
  await expect(form.getByRole('slider', { name: 'EasyCache threshold' })).toHaveCount(0)
  await cache.click()
  const threshold = form.getByRole('slider', { name: 'EasyCache threshold' })
  const usual = Number(await threshold.getAttribute('aria-valuenow'))
  await threshold.press('ArrowLeft')
  const before = await keptCount(request, 'videos')
  await form.getByLabel('Prompt', { exact: true }).fill('circles skip some steps')
  const making = page.waitForRequest((sent) => sent.url().endsWith('/nyxdiffusion/video') && sent.method() === 'POST')
  await form.getByRole('button', { name: 'Generate 1 video' }).click()
  const asked = (await making).postDataJSON()
  expect(asked.fast).toBe(false)
  expect(asked.sampling.easycache.reuse_threshold).toBeCloseTo(usual - 0.05, 4)
  await settled(request)
  await expect(films(page)).toHaveCount(before + 1)
  await films(page).first().click()
  await expect(page.getByRole('complementary', { name: 'Chosen video' })).toContainText('7 of 30 steps skipped')

  // Kept over a reload; in Draft it is neither shown nor sent.
  await page.reload()
  await goTo(page, 'Video')
  await expect(cache).toBeChecked()
  await form.getByRole('radio', { name: 'Draft' }).click()
  await expect(cache).toHaveCount(0)
  const fast = page.waitForRequest((sent) => sent.url().endsWith('/nyxdiffusion/video') && sent.method() === 'POST')
  await form.getByRole('button', { name: 'Generate 1 video' }).click()
  expect((await fast).postDataJSON().sampling).toBeUndefined()
  await settled(request)
})

test('[VIDEO-047] only a film made with fewer steps can be made in full', async ({ page }) => {
  const made = async (params: object) => {
    await page.route('**/nyxdiffusion/videos', async (route) => {
      const answer = await (await route.fetch()).json()
      const film = answer.sheets[0].pictures[0]
      answer.sheets = [{ ...answer.sheets[0], pictures: [{ ...film, finished: '', params: { ...film.params, fast: false, sampling: undefined, motion: undefined, edit: undefined, warp_loop: undefined, ...params } }] }]
      await route.fulfill({ json: answer })
    })
    await open(page)
    await goTo(page, 'Video')
    await films(page).first().click()
    await expect(page.getByRole('complementary', { name: 'Chosen video' }).getByRole('button', { name: 'Send this frame to Fix' })).toBeVisible()
    const count = await page.getByRole('button', { name: 'Regenerate with all steps', exact: true }).count()
    await page.unroute('**/nyxdiffusion/videos')
    return count
  }
  expect(await made({})).toBe(0) // the same steps and seed again: the same film
  expect(await made({ fast: true })).toBe(1)
  expect(await made({ sampling: { easycache: { reuse_threshold: 0.1 } } })).toBe(1)
})

test('[VIDEO-056] a model with sizes and steps of its own: they follow the model, and come back with the other', async ({ page }) => {
  await open(page)
  await goTo(page, 'Video')
  const form = page.getByRole('complementary', { name: 'Video to make' })
  const pick = async (label: string, name: string | RegExp) => {
    await form.getByRole('combobox', { name: label, exact: true }).click()
    await page.getByRole('option', { name, exact: typeof name === 'string' }).click()
  }
  const size = form.getByRole('combobox', { name: 'Resolution', exact: true })
  await pick('Model', 'fake-wan-t2v.safetensors')
  await pick('Resolution', /^480×864/)
  await pick('Model', 'ltx-2.5-fake.safetensors')
  await expect(size).toHaveText(/512×960/) // the nearest upright one
  await size.click()
  for (const text of await page.getByRole('option').allTextContents()) for (const side of text.match(/\d+/g)!) expect(Number(side) % 64, text).toBe(0)
  await page.keyboard.press('Escape')
  await expect(page.getByText('11 steps.')).toBeVisible()
  const asked = page.waitForRequest((one) => one.method() === 'POST' && one.url().endsWith('/nyxdiffusion/video'))
  await page.getByRole('textbox', { name: 'Prompt', exact: true }).fill('rain on a roof')
  await page.getByRole('button', { name: /^Generate 1 video/ }).click()
  expect((await asked).postDataJSON()).toMatchObject({ model: 'ltx-2.5-fake.safetensors', width: 512, height: 960, sound: true })
  await pick('Model', 'fake-wan-t2v.safetensors')
  await expect(size).toHaveText(/480×864/)
})

for (const others of [true, false]) {
  test(`[VIDEO-034] a video model not supported yet is named, ${others ? 'beside the ones there are' : 'and alone'}`, async ({ page }) => {
    await page.route('**/nyxdiffusion/options', async (route) => {
      const answer = await (await route.fetch()).json()
      answer.video = { ...answer.video, ...(others ? {} : { models: [], families: {} }), later: [
        { name: 'humo_17B.safetensors', is: 'HuMo' },
        { name: 'wan2.2_i2v_high_noise_14B.safetensors', is: 'Wan 2.2 14B, high noise', missing: 'wan2.2_i2v_low_noise_14B.safetensors' },
        { name: 'renamed.safetensors', is: 'Wan 2.2 14B' }] }
      await route.fulfill({ json: answer })
    })
    await open(page)
    await goTo(page, 'Video')
    await expect(page.locator('[data-later] p')).toHaveText([
      'wan2.2_i2v_high_noise_14B.safetensors is one of the two files of Wan 2.2 14B. The other one is missing: wan2.2_i2v_low_noise_14B.safetensors',
      'renamed.safetensors is one of the two files of Wan 2.2 14B, but its name does not say which: it needs high_noise or low_noise in it.',
      'Not supported yet: humo_17B.safetensors (HuMo)',
    ])
    // Where there is no model at all, the sets to download are offered in its place.
    await expect(page.locator('[data-kit="video-words"], [data-kit="video-picture"], [data-kit="video-ltx"]')).toHaveCount(others ? 0 : 3)
  })
}

for (const [code, make, says] of [
  ['en', /^Generate 1 video/, 'The model wan_high_noise.safetensors is one of the two files of Wan 2.2 14B. The other one is missing: wan_low_noise.safetensors.'],
  ['ru', /^Создать 1 видео/, 'wan_high_noise.safetensors — один из двух файлов Wan 2.2 14B. Не хватает второго: wan_low_noise.safetensors.'],
  ['zh-CN', /^生成 1 个视频/, 'wan_high_noise.safetensors 是 Wan 2.2 14B 两个文件之一，缺少另一个：wan_low_noise.safetensors。'],
] as const)
  test(`[VIDEO-036] the file of a pair that vanished is named: ${code}`, async ({ page }) => {
    await page.addInitScript((code) => {
      localStorage.setItem('nyxdiffusion.language', code)
      sessionStorage.setItem('nyxdiffusion.begun', '1'); localStorage.setItem('nyxdiffusion.station', JSON.stringify({ station: 'video' }))
      localStorage.setItem('nyxdiffusion.video.form', JSON.stringify({ model: 'fake-wan-t2v.safetensors', prompt: 'a boat' }))
    }, code)
    await page.route((url) => url.pathname.endsWith('/nyxdiffusion/video'), (route) => route.fulfill({
      status: 400, json: { error: 'The model wan_high_noise.safetensors is one of the two files of Wan 2.2 14B. The other one is missing: wan_low_noise.safetensors.' } }))
    await page.goto('/nyxdiffusion/ui')
    await page.getByRole('button', { name: make }).click()
    await expect(page.getByText(says, { exact: true })).toBeVisible()
  })

test('[VIDEO-037] a film being made says how far it is', async ({ page }) => {
  let share = 0
  await page.route('**/nyxdiffusion/jobs', (route) => route.fulfill({ json: { jobs: [
    { id: 'film', kind: 'video', state: 'running', total: 2, done: share ? 1 : 0, progress: share, error: '', pictures: [], sheet: '', label: '' }] } }))
  await open(page)
  await goTo(page, 'Video')
  const line = page.getByRole('main', { name: 'Videos' }).getByRole('status').first()
  await expect(line).toContainText('getting ready')
  // Nothing counted yet: the line only moves, and no share is claimed.
  await expect(line.getByRole('progressbar')).not.toHaveAttribute('aria-valuenow')
  share = 0.62
  await expect(line.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '62', { timeout: 15_000 })
  await expect(line).toContainText('62%')
  if (process.env.NYXD_SHOT) for (const [w, h] of [[1280, 800], [960, 520]]) {
    await page.setViewportSize({ width: w, height: h })
    await page.screenshot({ path: `${process.env.NYXD_SHOT}/bar-${w}.png` })
  }
})

test('[VIDEO-198] a video being enlarged names the model being loaded, then the share of it', async ({ page }) => {
  let now: Record<string, unknown> = { stage: 'load' }
  await page.route('**/nyxdiffusion/jobs', (route) => route.fulfill({ json: { jobs: [
    { id: 'film', kind: 'video_upscale', state: 'running', total: 1, done: 0, progress: 0, error: '', pictures: [], sheet: '', label: '', ...now }] } }))
  await open(page)
  await goTo(page, 'Video')
  const line = page.getByRole('main', { name: 'Videos' }).getByRole('status').first()
  await expect(line).toContainText('loading the model')
  await expect(line.getByRole('progressbar')).not.toHaveAttribute('aria-valuenow')
  await page.getByRole('button', { name: /^Queue/ }).click()
  await expect(page.getByRole('dialog').getByText(/1 of 1 · loading the model/)).toBeVisible()
  now = { stage: 'enlarge', share: 0.4 }
  await expect(line).toContainText('upscaling · 40%', { timeout: 15_000 })
  await expect(line.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '40')
})

test('[UI-132] why nothing can be generated is told to the keyboard and to a screen reader', async ({ page }) => {
  await page.addInitScript(() => { for (const one of ['video', 'audio']) localStorage.removeItem(`nyxdiffusion.${one}.form`) })
  await open(page)
  for (const [station, make, why] of [
    ['Video', /^Generate \d+ videos?$/, 'Write what the video should show.'],
    ['Audio', /^Generate \d+ sounds?$/, 'Write what the sound should be.'],
    ['3D', /^Generate \d+ 3D models?$/, 'Choose a picture to make the model from.'],
  ] as const) {
    await goTo(page, station)
    const button = page.getByRole('button', { name: make })
    await expect(button).toHaveAccessibleDescription(why)
    await button.focus()
    await expect(button).toBeFocused()
    await expect(page.getByText(why, { exact: true })).toBeVisible()
  }
})

test('[VIDEO-085] the length named is the one the model makes: MiniMax H3 takes set numbers of frames', async ({ page }) => {
  await page.addInitScript(() => localStorage.removeItem('nyxdiffusion.video.form'))
  await page.route('**/nyxdiffusion/options', async (route) => {
    const answer = await route.fetch()
    const options = await answer.json()
    options.video.models = [{ name: 'minimax-fake.safetensors', family: 'minimax_h3' }]
    options.video.families.minimax_h3 = { ...Object.values(options.video.families as Record<string, object>)[0], fps: 24, grid: [17, 5], voiceNeeded: false, pictureNeeded: false }
    await route.fulfill({ response: answer, json: options })
  })
  await open(page)
  await goTo(page, 'Video')
  const form = page.getByRole('complementary', { name: 'Video to make' })
  const slider = form.getByRole('slider', { name: 'Duration' })
  // 24 frames asked for are 39 made; 120 are 124.
  for (const [seconds, made] of [['1', '1.6 s'], ['5', '5.2 s']]) {
    await slider.focus()
    await page.keyboard.press('Home')
    while ((await slider.getAttribute('aria-valuenow')) !== seconds) await page.keyboard.press('ArrowRight')
    await expect(form).toContainText(made)
    await expect(page.getByText(new RegExp(`· ${made.replace('.', '\\.')} · 24 FPS`))).toBeVisible()
  }
})
