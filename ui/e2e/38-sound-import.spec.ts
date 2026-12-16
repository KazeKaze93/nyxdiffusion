import { expect, test } from '@playwright/test'

import { goTo, makeSheet, open, sheets } from './helpers'

// A sound file of one's own (POST /sounds/import, app/server/src/sound_import.rs): kept as a
// sound of the library, shown by the Audio station under its file's name, and taken as a voice
// by the Video station.
test.describe.configure({ mode: 'serial' })

/** A wav of `seconds` of a 440 Hz tone, mono 16-bit at 8000 Hz. */
function wav(seconds: number): Buffer {
  const rate = 8000
  const count = Math.round(seconds * rate)
  const data = Buffer.alloc(count * 2)
  for (let at = 0; at < count; at++) data.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * at) / rate) * 12000), at * 2)
  const head = Buffer.alloc(44)
  head.write('RIFF', 0)
  head.writeUInt32LE(36 + data.length, 4)
  head.write('WAVEfmt ', 8)
  head.writeUInt32LE(16, 16)
  head.writeUInt16LE(1, 20)
  head.writeUInt16LE(1, 22)
  head.writeUInt32LE(rate, 24)
  head.writeUInt32LE(rate * 2, 28)
  head.writeUInt16LE(2, 32)
  head.writeUInt16LE(16, 34)
  head.write('data', 36)
  head.writeUInt32LE(data.length, 40)
  return Buffer.concat([head, data])
}

const NOT_SOUND = 'That file has no sound that can be read.'

test('a sound file is kept as a sound of the library', async ({ request }) => {
  const taken = await request.post('/nyxdiffusion/sounds/import?name=a%20tone.wav', { data: wav(1.5) })
  expect(taken.ok()).toBe(true)
  const { sound } = await taken.json()
  expect([sound.params.prompt, sound.params.imported, sound.audio.seconds, sound.audio.rate, sound.audio.channels]).toEqual(['a tone', 'a tone.wav', 1.5, 8000, 1])
  const file = await request.get(`/nyxdiffusion/library/${sound.id}/sound`)
  expect((await file.body()).subarray(0, 4).toString()).toBe('fLaC')
  const { sheets: found } = await (await request.get('/nyxdiffusion/sounds')).json()
  expect(found.some((sheet: { pictures: { id: string }[] }) => sheet.pictures.some((one) => one.id === sound.id))).toBe(true)
  // Not a sound, and nothing at all: refused with words for the page.
  for (const data of [Buffer.from('plain words, no sound'), Buffer.alloc(0)]) {
    const refused = await request.post('/nyxdiffusion/sounds/import?name=x.txt', { data })
    expect(refused.status()).toBe(400)
    expect((await refused.json()).error).toBe(NOT_SOUND)
  }
})

test('the Audio station adds a sound file and says when a file has none', async ({ page }) => {
  await page.addInitScript(() => localStorage.removeItem('nyxdiffusion.audio.form'))
  await open(page)
  await goTo(page, 'Audio')
  const input = page.locator('input[type=file][aria-label="A sound file"]')
  await input.setInputFiles({ name: 'my humming.wav', mimeType: 'audio/wav', buffer: wav(1) })
  const row = page.locator('[data-sound]', { has: page.getByLabel('Sound my humming.wav') })
  await expect(row).toHaveCount(1)
  await expect(row).toContainText('my humming.wav')
  await expect(row).toContainText('1.0 s')
  await expect(row.getByRole('link', { name: 'Save the file' })).toHaveAttribute('download', 'my humming.flac')
  await expect(input).toHaveValue('') // the same file may be chosen again
  await input.setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('no sound here') })
  await expect(page.getByRole('alert')).toHaveText(NOT_SOUND)
})

test('the Video station takes a voice from a file and sends it', async ({ page, request }) => {
  await makeSheet(request, 'a calm face', 1)
  const picture = (await sheets(request))[0].pictures[0].id
  expect((await request.post('/nyxdiffusion/mark', { data: { id: picture, picked: true } })).ok()).toBe(true)
  const { tray } = await (await request.get('/nyxdiffusion/library')).json()
  const seed = String(tray.find((one: { id: string }) => one.id === picture).params.seed)

  await page.addInitScript(() => localStorage.removeItem('nyxdiffusion.video.form'))
  await open(page)
  await goTo(page, 'Video')
  const form = page.getByRole('complementary', { name: 'The film to make' })
  await expect(form.getByRole('button', { name: 'A voice from a file…' })).toHaveCount(0)
  await form.getByRole('combobox', { name: 'Model' }).click()
  await page.getByRole('option', { name: 'fake-wan-i2v.safetensors', exact: true }).click()
  await form.getByLabel('What happens').fill('she sings')
  await form.getByRole('slider').nth(1).focus() // Films: one
  await page.keyboard.press('Home')
  const taking = page.waitForResponse((answer) => answer.url().includes('/nyxdiffusion/sounds/import'))
  await form.locator('input[type=file][aria-label="A voice file"]').setInputFiles({ name: 'my song.wav', mimeType: 'audio/wav', buffer: wav(1) })
  const { sound } = await (await taking).json()
  await expect(form.getByRole('combobox', { name: 'Voice', exact: true })).toHaveText('File: my song')
  await expect(form.locator('input[type=file][aria-label="A voice file"]')).toHaveValue('')
  await form.getByRole('group', { name: 'The picture that speaks' }).getByRole('button', { name: `Seed ${seed}`, exact: true }).click()
  const asking = page.waitForRequest((call) => call.url().endsWith('/nyxdiffusion/video') && call.method() === 'POST')
  await form.getByRole('button', { name: 'Make 1 film' }).click()
  expect((await asking).postDataJSON().voice).toBe(sound.id)
  // A file with no sound leaves the voice as it was and says why.
  await form.locator('input[type=file][aria-label="A voice file"]').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('no sound') })
  await expect(form.getByRole('alert')).toHaveText(NOT_SOUND)
  await expect(form.getByRole('combobox', { name: 'Voice', exact: true })).toHaveText('File: my song')
})
