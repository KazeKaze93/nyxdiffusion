import { expect, test } from '@playwright/test'

import { choose, goTo, newestFilm, open, settled, sheets as pictureSheets } from './helpers'

// The Audio station on the fake host: a song asked with its words, a sheet of sounds with their
// players, and a sound put on a film of the Video station.
test.describe.configure({ mode: 'serial' })

const sounds = (page: import('@playwright/test').Page) => page.locator('[data-sound]')

test('a sheet of songs is made with their words and kept apart from pictures', async ({ page, request }) => {
  // The files before this one may have left sounds of their own.
  const before = (await (await request.get('/nyxdiffusion/sounds')).json()).sheets.flatMap((sheet: { pictures: unknown[] }) => sheet.pictures).length
  await page.addInitScript(() => localStorage.removeItem('nyxdiffusion.audio.form'))
  await open(page)
  await goTo(page, 'Audio')
  const form = page.getByRole('complementary', { name: 'The sound to make' })
  await form.getByRole('button', { name: 'Variants: more' }).click()
  const make = form.getByRole('button', { name: 'Generate 2 sounds' })
  await expect(make).toBeDisabled()
  await form.getByRole('combobox', { name: 'Model' }).click()
  await page.getByRole('option', { name: 'fake-song.safetensors' }).click()
  await form.getByLabel('Music style', { exact: true }).fill('a calm folk song')
  await form.getByLabel('Words of the song').fill('[verse]\nla la')
  await form.getByRole('combobox', { name: 'Key' }).click()
  await page.getByRole('option', { name: 'E minor', exact: true }).click()
  await make.click()
  await settled(request)
  await expect(sounds(page)).toHaveCount(before + 2)
  // One player for all: starting the second stops the first.
  const audio = page.locator('main audio')
  await sounds(page).first().getByRole('button', { name: 'Play' }).click()
  await expect(audio).toHaveAttribute('src', new RegExp(`/library/${await sounds(page).first().getAttribute('data-sound')}/sound$`))
  await sounds(page).nth(1).getByRole('button', { name: 'Play' }).click()
  await expect(audio).toHaveAttribute('src', new RegExp(`/library/${await sounds(page).nth(1).getAttribute('data-sound')}/sound$`))
  await expect(sounds(page).nth(1)).toHaveAttribute('aria-current', 'true')
  await expect(sounds(page).first()).not.toHaveAttribute('aria-current', 'true')
  // Over: it can be played again.
  await expect(sounds(page).nth(1).getByRole('button', { name: 'Play' })).toBeVisible()
  const { sheets } = await (await request.get('/nyxdiffusion/sounds')).json()
  const asked = sheets[0].pictures[0].params
  expect([asked.lyrics, asked.key, asked.family]).toEqual(['[verse]\nla la', 'E minor', 'ace_step15'])
  const played = await (await request.get(`/nyxdiffusion/library/${sheets[0].pictures[0].id}/sound`)).body()
  expect(played.subarray(0, 4).toString()).toBe('fLaC')

  // A sound model has no song settings.
  await form.getByRole('combobox', { name: 'Model' }).click()
  await page.getByRole('option', { name: 'fake-sounds.safetensors' }).click()
  await expect(form.getByLabel('Words of the song')).toHaveCount(0)
  await expect(form.getByLabel('Describe the sound')).toBeVisible()
  const pictures = (await pictureSheets(request)).flatMap((sheet) => sheet.pictures.map((one) => one.id))
  expect(pictures).not.toContain(sheets[0].pictures[0].id)
})

test('[AUDIO-030] a song model tells which languages it sings best in, one that sings in all does not', async ({ page }) => {
  await page.route('**/nyxdiffusion/options*', async (route) => {
    const response = await route.fetch()
    const body = await response.json()
    const song = body.audio.families.ace_step15
    body.audio.families.yue2 = { ...song, tune: false, sings: ['en', 'zh'], alwaysSings: true, seconds: [10, 360] }
    body.audio.models = [{ name: 'yue2.safetensors', family: 'yue2' }, ...body.audio.models]
    await route.fulfill({ response, json: body })
  })
  await page.addInitScript(() => localStorage.removeItem('nyxdiffusion.audio.form'))
  await open(page)
  await goTo(page, 'Audio')
  const form = page.getByRole('complementary', { name: 'The sound to make' })
  await form.getByRole('combobox', { name: 'Model' }).click()
  await page.getByRole('option', { name: 'yue2.safetensors' }).click()
  await expect(form.getByTitle('Sings best in: English, Chinese.')).toBeVisible()
  // [AUDIO-035] No instrumental is promised where the model gives none.
  await expect(form.getByText('This model always sings: without words it makes up its own.')).toBeVisible()
  await expect(form.getByTitle('Empty: an instrumental.')).toHaveCount(0)
  await expect(form.getByText('Beats per minute')).toHaveCount(0)
  // [AUDIO-041] Asked for 60 s such a model gave 23: said at the length, only where the model plans the song itself.
  await expect(form.getByText('The song may end before this length.')).toBeVisible()
  await form.getByRole('combobox', { name: 'Model' }).click()
  await page.getByRole('option', { name: 'fake-song.safetensors' }).click()
  await expect(form.getByTitle('Sings best in')).toHaveCount(0)
  await expect(form.getByText('This model always sings')).toHaveCount(0)
  await expect(form.getByText('The song may end before this length.')).toHaveCount(0)
  await expect(form.getByTitle('Empty: an instrumental.')).toBeVisible()
  await expect(form.getByText('Beats per minute')).toBeVisible()
})

test('[AUDIO-020] a text too long is told before the start, whole and not cut', async ({ page }) => {
  await page.addInitScript(() => localStorage.removeItem('nyxdiffusion.audio.form'))
  await open(page)
  await goTo(page, 'Audio')
  const form = page.getByRole('complementary', { name: 'The sound to make' })
  await form.getByRole('combobox', { name: 'Model' }).click()
  await page.getByRole('option', { name: 'fake-song.safetensors' }).click()
  const [style, words, make] = [form.getByLabel('Music style', { exact: true }), form.getByLabel('Words of the song'), form.getByRole('button', { name: /^Generate/ })]
  await style.fill('a calm folk song')
  await words.fill('a'.repeat(4000))
  await expect(make).toBeEnabled()
  await words.fill('a'.repeat(4001))
  await expect(form.getByText('4001 characters, 4000 at most: shorten it.')).toBeVisible()
  await expect(make).toBeDisabled()
  await words.fill('la')
  await expect(make).toBeEnabled()
  await style.fill('a'.repeat(4010))
  await expect(form.getByText('4010 characters, 4000 at most: shorten it.')).toBeVisible()
  await expect(make).toBeDisabled()
  // A text to say too: what is over its limit was dropped as it was pasted.
  await form.getByRole('radio', { name: 'Speech' }).click()
  const text = form.getByLabel('Text', { exact: true })
  await text.fill('a'.repeat(10003))
  await expect(text).toHaveValue('a'.repeat(10003))
  await expect(form.getByText('10003 characters, 10000 at most: shorten it.')).toBeVisible()
  await expect(make).toBeDisabled()
})

test('a Flash song plans its own tune: words and length are sent, no key, tempo, meter or language', async ({ page, request }) => {
  await page.addInitScript(() => localStorage.removeItem('nyxdiffusion.audio.form'))
  await open(page)
  await goTo(page, 'Audio')
  const form = page.getByRole('complementary', { name: 'The sound to make' })
  await form.getByRole('combobox', { name: 'Model' }).click()
  await page.getByRole('option', { name: 'flash-song.safetensors' }).click()
  await expect(form.getByLabel('Words of the song')).toBeVisible()
  await expect(form.getByText('Music style', { exact: true })).toHaveAttribute('title', /the tempo, key and language too/)
  for (const name of ['Key', 'Beats per bar', 'Language']) await expect(form.getByRole('combobox', { name })).toHaveCount(0)
  await expect(form.getByText('Beats per minute')).toHaveCount(0)
  // Its length reaches ten minutes; it starts at a minute.
  await expect(form.getByText('60 s', { exact: true })).toBeVisible()
  await form.getByLabel('Music style', { exact: true }).fill('j-rock, 172 bpm, japanese vocals')
  const asked = page.waitForResponse((one) => one.url().endsWith('/nyxdiffusion/audio') && one.request().method() === 'POST')
  await form.getByRole('button', { name: 'Variants: more' }).click()
  await form.getByRole('button', { name: 'Generate 2 sounds' }).click()
  const answer = await asked
  expect(Object.keys(answer.request().postDataJSON()).sort()).toEqual(['count', 'lyrics', 'model', 'prompt', 'seconds', 'seed'])
  const { sheet } = await answer.json()
  await settled(request)
  const { sheets } = await (await request.get('/nyxdiffusion/sounds')).json()
  const made = sheets.find((one: { id: string }) => one.id === sheet).pictures[0].params
  // Empty words are an instrumental: nothing is sung, not a word "[Instrumental]".
  expect([made.family, made.lyrics, made.seconds, made.steps, made.bpm]).toEqual(['ace_music_flash', '', 60, 15, undefined])
})

test('a sound is put on a film', async ({ page, request }) => {
  await page.addInitScript(() => localStorage.removeItem('nyxdiffusion.video.form'))
  await open(page)
  await goTo(page, 'Video')
  const form = page.getByRole('complementary', { name: 'Video to make' })
  await form.getByLabel('Prompt', { exact: true }).fill('circles drift')
  await form.getByRole('button', { name: /^Generate \d+ videos?$/ }).click()
  await settled(request)
  await (await newestFilm(page, request)).click()
  const player = page.getByRole('complementary', { name: 'Chosen video' })
  await expect(player.getByRole('combobox', { name: 'Video sound' })).toBeVisible()
  const was = await player.locator('video').getAttribute('src')
  await player.getByRole('button', { name: 'Use this sound' }).click()
  // The player shows the new film, the same pictures with the sound.
  await expect(player.locator('video')).not.toHaveAttribute('src', was ?? '')
  const { sheets } = await (await request.get('/nyxdiffusion/videos')).json()
  type Film = { params: { sound_of?: string }; video: { sound: boolean } }
  const made = (sheets as { pictures: Film[] }[]).flatMap((sheet) => sheet.pictures).find((film) => film.params.sound_of)!
  expect(made.video.sound).toBe(true)
})

/** A second of nothing, then a tone for as long: what the wave has to show. */
function wav(seconds: number) {
  const rate = 8000
  const data = Buffer.alloc(rate * seconds * 2)
  for (let at = 0; at < rate * seconds; at += 1) data.writeInt16LE(at < (rate * seconds) / 2 ? 0 : Math.round(20000 * Math.sin(at / 3)), at * 2)
  const head = Buffer.alloc(44)
  head.write('RIFF', 0); head.writeUInt32LE(36 + data.length, 4); head.write('WAVEfmt ', 8); head.writeUInt32LE(16, 16)
  head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22); head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28)
  head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write('data', 36); head.writeUInt32LE(data.length, 40)
  return Buffer.concat([head, data])
}

test('[AUDIO-001] the wave is the sound, a click on it goes there, the keys move it, the volume is kept', async ({ page }) => {
  await open(page)
  await goTo(page, 'Audio')
  await page.getByLabel('A sound file').setInputFiles({ name: 'half a tone.wav', mimeType: 'audio/wav', buffer: wav(12) })
  const row = page.getByRole('listitem', { name: 'Sound half a tone.wav' })
  await expect(row).toContainText('0:12')
  // Silent in its first half, loud in its second.
  const path = await row.getByRole('slider').locator('svg path').first().getAttribute('d')
  const half = path!.split('M').slice(1).map((bar) => Number(bar.match(/v([\d.]+)/)![1]))
  expect(Math.max(...half.slice(0, 100))).toBeLessThan(5)
  expect(Math.min(...half.slice(120, 215))).toBeGreaterThan(50)

  const place = row.getByRole('slider', { name: 'Place in the sound' })
  const box = (await place.boundingBox())!
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await expect(row.getByRole('button', { name: 'Pause' })).toBeVisible()
  await row.getByRole('button', { name: 'Pause' }).click()
  const at = Number(await place.getAttribute('aria-valuenow'))
  expect(at).toBeGreaterThanOrEqual(6)
  expect(at).toBeLessThan(9)
  await place.focus()
  await page.keyboard.press('ArrowLeft')
  await expect.poll(async () => Number(await place.getAttribute('aria-valuenow'))).toBeLessThan(at)

  await page.getByRole('slider', { name: 'Volume' }).focus()
  await page.keyboard.press('Home')
  expect(await page.locator('main audio').evaluate((one: HTMLAudioElement) => one.volume)).toBe(0)
  await page.reload()
  await goTo(page, 'Audio')
  await expect(page.getByRole('slider', { name: 'Volume' })).toHaveAttribute('aria-valuenow', '0')
  expect(await page.locator('main audio').evaluate((one: HTMLAudioElement) => one.volume)).toBe(0)
})

test('[AUDIO-002] a text is said aloud: no song settings, the voice in words, then in the voice of a sound', async ({ page, request }) => {
  await page.addInitScript(() => { if (!sessionStorage.getItem('kept')) { localStorage.removeItem('nyxdiffusion.audio.form'); sessionStorage.setItem('kept', '1') } })
  await open(page)
  await goTo(page, 'Audio')
  const form = page.getByRole('complementary', { name: 'The sound to make' })
  await form.getByLabel('Describe the sound').or(form.getByLabel('Music style', { exact: true })).fill('rain on a roof')
  await form.getByRole('radio', { name: 'Speech' }).click()
  await expect(form.getByRole('combobox', { name: 'Model' })).toContainText('VoxCPM2')
  await expect(form.getByText('Duration')).toHaveCount(0)
  const make = form.getByRole('button', { name: /^Generate \d+ sounds?$/ })
  // The words of a sound are not a text to say.
  await expect(make).toBeDisabled()
  await form.getByLabel('Text', { exact: true }).fill('Good evening. It never ends.')
  await form.getByLabel('Voice description', { exact: true }).fill('an old man, warm')
  const said = async () => {
    const asked = page.waitForResponse((one) => one.url().endsWith('/nyxdiffusion/audio') && one.request().method() === 'POST')
    await make.click()
    const answer = await asked
    expect(answer.ok()).toBe(true)
    await settled(request)
    const { sheet } = await answer.json()
    const { sheets } = await (await request.get('/nyxdiffusion/sounds')).json()
    return { sent: answer.request().postDataJSON(), made: sheets.find((one: { id: string }) => one.id === sheet).pictures[0] }
  }
  const first = await said()
  expect(Object.keys(first.sent).sort()).toEqual(['count', 'model', 'prompt', 'sample', 'seed', 'voice'])
  expect([first.made.params.family, first.made.params.voice, first.made.params.sample]).toEqual(['voxcpm2', 'an old man, warm', undefined])
  await expect(page.getByText('Voice: an old man, warm')).toBeVisible()
  // A phrase the model did not end is said so by the sound.
  await expect(page.getByText(/did not finish a phrase cleanly/).first()).toBeVisible()

  // The voice of a sound, from its row; it is kept over a reload with the text.
  await page.locator(`[data-sound="${first.made.id}"]`).getByRole('button', { name: 'Speak in this voice' }).click()
  await expect(form.getByRole('combobox', { name: 'Voice sample' })).toContainText('Good evening')
  await page.reload()
  await goTo(page, 'Audio')
  await expect(form.getByRole('combobox', { name: 'Voice sample' })).toContainText('Good evening')
  await expect(form.getByLabel('Text', { exact: true })).toHaveValue('Good evening. It never ends.')
  await form.getByLabel('How to speak').fill('')
  const second = await said()
  expect(second.made.params.sample).toBe(first.made.id)
  await expect(page.getByText(/^Voice from: Good evening/)).toBeVisible()
  // The other mode has its own words and model.
  await form.getByRole('radio', { name: 'Sounds and music' }).click()
  await expect(form.getByLabel('Describe the sound').or(form.getByLabel('Music style', { exact: true }))).toHaveValue('rain on a roof')
})

test('[AUDIO-003] a voice file is taken in and chosen; without the model the station offers to install it', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('nyxdiffusion.audio.form', JSON.stringify({ mode: 'speech' })))
  await open(page)
  await goTo(page, 'Audio')
  const form = page.getByRole('complementary', { name: 'The sound to make' })
  await form.getByLabel('A voice file').setInputFiles({ name: 'my voice.wav', mimeType: 'audio/wav', buffer: wav(3) })
  await expect(form.getByRole('combobox', { name: 'Voice sample' })).toContainText('File: my voice')

  await page.route('**/nyxdiffusion/options', async (route) => {
    const answer = await route.fetch()
    const options = await answer.json()
    options.audio.models = options.audio.models.filter((one: { family: string }) => !options.audio.families[one.family].speech)
    await route.fulfill({ response: answer, json: options })
  })
  await page.reload()
  await goTo(page, 'Audio')
  await expect(form.getByRole('region', { name: 'Say a text aloud', exact: true })).toBeVisible()
  await expect(form.getByRole('region', { name: 'Say a text aloud: fast' })).toBeVisible()
  await expect(form.getByRole('button', { name: /^Generate/ })).toHaveCount(0)
  // Nothing here can speak: the sounds do not offer it.
  await expect(page.getByRole('button', { name: 'Speak in this voice' })).toHaveCount(0)
  await form.getByRole('radio', { name: 'Sounds and music' }).click()
  await expect(form.getByRole('button', { name: /^Generate/ })).toBeVisible()
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})

test('[AUDIO-007] a voice is picked by its traits; the words of a sample are asked for where they are not known', async ({ page, request }) => {
  await page.addInitScript(() => localStorage.removeItem('nyxdiffusion.audio.form'))
  await open(page)
  await goTo(page, 'Audio')
  const form = page.getByRole('complementary', { name: 'The sound to make' })
  await form.getByRole('radio', { name: 'Speech' }).click()
  const model = form.getByRole('combobox', { name: 'Model' })
  // The usual engine is one that asks for no words.
  await expect(model).toContainText('VoxCPM2')
  await choose(page, model, 'OmniVoice')
  await choose(page, form.getByRole('combobox', { name: 'Pitch' }), 'Low')
  await choose(page, form.getByRole('combobox', { name: 'Voice type', exact: true }), 'Female')
  await choose(page, form.getByRole('combobox', { name: 'Age' }), 'Elderly')
  await choose(page, form.getByRole('combobox', { name: 'Age' }), 'Any')
  await form.getByLabel('Text', { exact: true }).fill('The lamp is lit.')
  const sent = async () => {
    const asked = page.waitForRequest((one) => one.url().endsWith('/nyxdiffusion/audio') && one.method() === 'POST')
    await form.getByRole('button', { name: /^Generate \d+ sounds?$/ }).click()
    return (await asked).postDataJSON()
  }
  expect((await sent()).voice).toBe('female, low pitch')
  await settled(request)
  // A sample said here: its words are known, and the traits are its own.
  await choose(page, form.getByRole('combobox', { name: 'Voice sample' }), /The lamp is lit/)
  await expect(form.getByLabel('Words of the sample')).toHaveCount(0)
  await expect(form.getByRole('combobox', { name: 'Pitch' })).toHaveCount(0)
  await sent()
  await settled(request)
  // A file: they are asked for, and said to be missing.
  await choose(page, form.getByRole('combobox', { name: 'Voice sample' }), /File: my voice/)
  await sent()
  await expect(form.getByRole('alert')).toContainText('Write what is said in the voice sample')
  await form.getByLabel('Words of the sample').fill('la la')
  expect((await sent()).words).toBe('la la')
  await expect(form.getByRole('alert')).toHaveCount(0)
  await settled(request)
})

test('[AUDIO-042] words of a voice sample longer than 30 seconds: said that they are not used, not dropped in silence', async ({ page }) => {
  await page.addInitScript(() => localStorage.removeItem('nyxdiffusion.audio.form'))
  // One sound of a file of 41 seconds among the sounds.
  await page.route((url) => url.pathname.endsWith('/nyxdiffusion/sounds') || url.pathname.endsWith('/nyxdiffusion/audio'), async (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    const answer = await route.fetch()
    const body = await answer.json()
    for (const sheet of body.sheets ?? []) for (const one of sheet.pictures) if (one.audio) { one.audio.seconds = 41; one.params.family = 'file' }
    await route.fulfill({ response: answer, json: body })
  })
  // One of the engines can do without the words, as Qwen3-TTS.
  await page.route('**/nyxdiffusion/options', async (route) => {
    const answer = await route.fetch()
    const body = await answer.json()
    body.audio.families.chatterbox.words = 'may'
    await route.fulfill({ response: answer, json: body })
  })
  await open(page)
  await goTo(page, 'Audio')
  const form = page.getByRole('complementary', { name: 'The sound to make' })
  await form.getByRole('radio', { name: 'Speech' }).click()
  await form.getByLabel('Text', { exact: true }).fill('The lamp is lit.')
  const note = form.locator('[data-wordless]')
  const make = form.getByRole('button', { name: /^Generate \d+ sounds?$/ })
  const model = form.getByRole('combobox', { name: 'Model' })
  const seen = { used: 0, must: 0 }
  await model.click()
  const engines = await page.getByRole('option').allTextContents()
  await page.keyboard.press('Escape')
  for (const engine of engines) {
    await choose(page, model, engine)
    const sample = form.getByRole('combobox', { name: 'Voice sample' })
    if (!(await sample.count())) continue
    await sample.click()
    await page.getByRole('option').last().click()
    await expect(form.getByLabel('Words of the sample')).toHaveCount(0)
    if (await note.count()) {
      seen.used++
      await expect(note).toContainText('longer than 30 seconds')
      await expect(make).not.toHaveAttribute('aria-disabled')
    } else if (await make.getAttribute('aria-disabled')) {
      seen.must++
      await expect(make).toHaveAccessibleDescription('This engine takes a voice sample of 30 seconds at most: choose a shorter one.')
    }
  }
  expect(seen.used).toBeGreaterThan(0)
  expect(seen.must).toBeGreaterThan(0)
})

test('[AUDIO-006] an engine with ready voices asks for one of them alone; the voice of a sound goes to an engine that listens', async ({ page, request }) => {
  await page.addInitScript(() => { if (!sessionStorage.getItem('kept')) { localStorage.removeItem('nyxdiffusion.audio.form'); sessionStorage.setItem('kept', '1') } })
  await open(page)
  await goTo(page, 'Audio')
  const form = page.getByRole('complementary', { name: 'The sound to make' })
  await form.getByRole('radio', { name: 'Speech' }).click()
  const model = form.getByRole('combobox', { name: 'Model' })
  await choose(page, model, 'Supertonic 3')
  await expect(form.getByRole('combobox', { name: 'Voice sample' })).toHaveCount(0)
  await expect(form.getByText('How to speak')).toHaveCount(0)
  await choose(page, form.getByRole('combobox', { name: 'Voice preset', exact: true }), 'Male 2')
  await form.getByLabel('Text', { exact: true }).fill('The ferry leaves at nine.')
  const asked = page.waitForRequest((one) => one.url().endsWith('/nyxdiffusion/audio') && one.method() === 'POST')
  await form.getByRole('button', { name: /^Generate \d+ sounds?$/ }).click()
  const sent = (await asked).postDataJSON()
  expect(Object.keys(sent).sort()).toEqual(['count', 'model', 'prompt', 'seed', 'speaker'])
  expect(sent.speaker).toBe('M2')
  await settled(request)
  await expect(page.getByText('Voice: Male 2')).toBeVisible()
  // Kept over a reload.
  await page.reload()
  await goTo(page, 'Audio')
  await expect(form.getByRole('combobox', { name: 'Voice preset', exact: true })).toContainText('Male 2')
  await page.getByRole('button', { name: 'Speak in this voice' }).first().click()
  await expect(model).toContainText('VoxCPM2')
  await expect(form.getByRole('combobox', { name: 'Voice sample' })).toContainText('The ferry leaves')
  await form.getByRole('button', { name: 'More speech engines' }).click()
  await expect(page.getByRole('region', { name: 'Say a text aloud: fast' })).toBeVisible()
})

test('[AUDIO-012] the words of a sample are written down from its speech; a sound by words is told what languages it knows', async ({ page, request }) => {
  await page.addInitScript(() => localStorage.removeItem('nyxdiffusion.audio.form'))
  await open(page)
  await goTo(page, 'Audio')
  const form = page.getByRole('complementary', { name: 'The sound to make' })
  await choose(page, form.getByRole('combobox', { name: 'Model' }), 'MOSS-SoundEffect v2')
  await expect(form).toContainText('Describe the sound, in English or Chinese')
  await form.getByLabel('Describe the sound').fill('шаги по снегу')
  await form.getByRole('button', { name: /^Generate \d+ sounds?$/ }).click()
  await expect(form.getByRole('alert')).toContainText('English and Chinese only')
  await form.getByLabel('Describe the sound').fill('steps in snow')
  await form.getByRole('button', { name: /^Generate \d+ sounds?$/ }).click()
  await settled(request)
  await expect(form.getByRole('alert')).toHaveCount(0)

  await form.getByRole('radio', { name: 'Speech' }).click()
  await choose(page, form.getByRole('combobox', { name: 'Model' }), 'OmniVoice')
  await choose(page, form.getByRole('combobox', { name: 'Voice sample' }), /steps in snow/)
  await form.getByRole('button', { name: 'Write down what is said' }).click()
  await expect(form.getByLabel(/^Words of the sample/)).toHaveValue('The ferry leaves at nine. Bring a warm coat.')
})

test('[AUDIO-008] a voice bound to a language is found by it; an engine told the language is told it; what it cannot read is said', async ({ page, request }) => {
  await page.addInitScript(() => localStorage.removeItem('nyxdiffusion.audio.form'))
  await open(page)
  await goTo(page, 'Audio')
  const form = page.getByRole('complementary', { name: 'The sound to make' })
  await form.getByRole('radio', { name: 'Speech' }).click()
  const model = form.getByRole('combobox', { name: 'Model' })
  const language = form.getByRole('combobox', { name: 'Language' })
  const voice = form.getByRole('combobox', { name: 'Voice preset', exact: true })
  const text = form.getByLabel('Text', { exact: true })
  const sent = async () => {
    const asked = page.waitForRequest((one) => one.url().endsWith('/nyxdiffusion/audio') && one.method() === 'POST')
    await form.getByRole('button', { name: /^Generate \d+ sounds?$/ }).click()
    return (await asked).postDataJSON()
  }
  await choose(page, model, 'KittenTTS 2 Mini')
  await expect(language).toContainText('English')
  await expect(voice).toContainText('Eleanor')
  await choose(page, language, 'Russian')
  await expect(voice).toContainText('Anastasia')
  await voice.click()
  await expect(page.getByRole('option')).toHaveText(['Anastasia', 'Natasha', 'Dmitri', 'Ivan'])
  await page.getByRole('option', { name: 'Ivan' }).click()
  await text.fill('Паром уходит в девять.')
  const made = await sent()
  expect([made.speaker, made.language]).toEqual(['Ivan', undefined])
  await settled(request)
  await text.fill('今天天气很好。')
  await sent()
  await expect(form.getByRole('alert')).toContainText('The chosen voice speaks another language')

  // Told by the text until one is named; without a sample it says nothing, and asks for one.
  await choose(page, model, 'Chatterbox')
  await expect(voice).toHaveCount(0)
  await expect(language).toContainText('By the text')
  await expect(form.getByRole('combobox', { name: 'Voice sample' })).toContainText('Choose a sound')
  await text.fill('Der Abend ist ruhig.')
  await expect(form.getByRole('button', { name: /^Generate \d+ sounds?$/ })).toHaveAccessibleDescription('Choose a voice sample: this engine speaks in the voice of a sound.')
  await choose(page, form.getByRole('combobox', { name: 'Voice sample' }), /Паром уходит/)
  expect((await sent()).language).toBeUndefined()
  await choose(page, language, 'German')
  expect((await sent()).language).toBe('de')
  await expect(form.getByRole('alert')).toHaveCount(0)
  await settled(request)

  // A ready voice gives way to a sample.
  await choose(page, model, 'PocketTTS')
  await expect(voice).toHaveCount(0)
  await choose(page, form.getByRole('combobox', { name: 'Voice sample' }), 'None: a ready voice')
  await expect(voice).toContainText('Alba')
  await expect(language).toHaveCount(0)
})
