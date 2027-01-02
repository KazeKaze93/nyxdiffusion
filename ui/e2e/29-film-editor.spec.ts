import { expect, test } from '@playwright/test'

import { titlesOf } from '../src/lib/subtitles'
import { goTo, notice, open, settled } from './helpers'

// The film editor of the Video station (server cutting.rs): films of the library on a line,
// trimmed, slowed, joined by a crossfade, with a title, in the 9:16 shape; looked at in a small
// preview, then made and kept as a new film, saved as a WebM. The fake host's films are six
// frames (a quarter of a second) though their records say more: the server reads the files.
test.describe.configure({ mode: 'serial' })

const films = (page: import('@playwright/test').Page) => page.locator('[data-film]')

/** The films of the library, as the editor offers them (a finished one by its finished version). */
async function filmIds(request: import('@playwright/test').APIRequestContext) {
  const { sheets } = await (await request.get('/nyxdiffusion/videos')).json()
  return (sheets as { pictures: { id: string; finished?: string }[] }[]).flatMap((sheet) => sheet.pictures.map((film) => film.finished || film.id))
}

test('films are edited into one, previewed, kept and saved', async ({ page, request }) => {
  await page.addInitScript(() => {
    if (sessionStorage.getItem('edit-cleared')) return
    sessionStorage.setItem('edit-cleared', '1')
    localStorage.removeItem('nyxdiffusion.video.edit')
    localStorage.removeItem('nyxdiffusion.video.form')
  })
  await open(page)
  await goTo(page, 'Video')
  const earlier = await filmIds(request)
  const form = page.getByRole('complementary', { name: 'Video to make' })
  await form.getByLabel('Prompt', { exact: true }).fill('colours drift slowly')
  // The job is asked for before it is waited for: else settled() may look before it is there.
  const making = page.waitForResponse((answer) => answer.url().endsWith('/nyxdiffusion/video') && answer.request().method() === 'POST')
  await form.getByRole('button', { name: 'Variants: more' }).click()
  await form.getByRole('button', { name: 'Generate 2 videos' }).click()
  expect((await making).ok()).toBe(true)
  await settled(request)
  await expect(films(page).first()).toBeVisible()
  // Counted on the server, which the page catches up with: its tiles may come in one by one.
  const stored = async () => (await (await request.get('/nyxdiffusion/videos')).json()).sheets.flatMap((sheet: { pictures: unknown[] }) => sheet.pictures)
  const before = (await stored()).length
  await expect(films(page)).toHaveCount(before)

  await page.getByRole('button', { name: 'Edit video' }).click()
  const editor = page.getByRole('main', { name: 'Video editor' })
  const line = editor.getByRole('region', { name: 'Timeline' })
  await expect(line).toContainText('The timeline is empty.')
  // The two films just made (other films of earlier tests may be there too).
  const ours = (await filmIds(request)).filter((id) => !earlier.includes(id))
  expect(ours).toHaveLength(2)
  for (const id of ours) await editor.locator(`[data-add="${id}"]`).click()
  const clips = line.locator('[data-clip]')
  await expect(clips).toHaveCount(2)

  // The records say the films are longer than they are: the trim is refused, and why is said.
  await editor.getByRole('button', { name: 'Make video' }).click()
  await expect(editor.getByRole('alert')).toHaveText(/^Clip 1: the trim must stay inside the video, 0 to 0\.[23] seconds\.$/)

  // Each clip trimmed to 0.2 s and slowed to a quarter: 0.8 s each.
  for (const at of [0, 1]) {
    const clip = clips.nth(at)
    const [, end, speed] = await clip.getByRole('slider').all()
    await end.focus()
    await page.keyboard.press('Home')
    await page.keyboard.press('ArrowRight')
    await speed.focus()
    await page.keyboard.press('Home')
    await expect(clip).toContainText('0.8 s')
  }
  // Reordered by the buttons and back.
  const firstId = await clips.nth(0).locator('video').getAttribute('src')
  await clips.nth(0).getByRole('button', { name: 'Move later' }).click()
  await expect(clips.nth(1).locator('video')).toHaveAttribute('src', firstId!)
  await clips.nth(1).getByRole('button', { name: 'Move earlier' }).click()
  await expect(clips.nth(0).locator('video')).toHaveAttribute('src', firstId!)

  // A crossfade between them, as long as it may be: half a clip.
  const join = line.getByRole('listitem', { name: 'Between clips 1 and 2' })
  await join.getByRole('radio', { name: 'Crossfade' }).click()
  await expect(join).toContainText('0.4 s')
  await expect(line).toContainText('2 clips · 1.2 s')

  // A title at the top; the tall shape with bars.
  const titles = editor.getByRole('region', { name: 'Titles' })
  await titles.getByRole('button', { name: 'Add a title' }).click()
  await titles.getByLabel('Words of title 1').fill('Hello there')
  await titles.getByRole('radio', { name: 'Top' }).click()
  const shape = editor.getByRole('region', { name: 'Shape' })
  await shape.getByRole('radio', { name: '9:16 Shorts, Reels' }).click()
  await shape.getByRole('radio', { name: 'Fit with bars' }).click()

  // A small preview keeps nothing. Encoding takes its time when the computer is busy.
  await editor.getByRole('button', { name: 'Preview', exact: true }).click()
  await expect(editor.getByRole('region', { name: 'Preview' }).locator('video')).toHaveAttribute('src', /^blob:/, { timeout: 60_000 })
  expect(await stored()).toHaveLength(before)

  // Made: the edit is sent as set, and kept as a new film.
  let asked: { edit: Record<string, unknown> } | null = null
  page.on('request', (sent) => { if (sent.url().endsWith('/video/edit')) asked = sent.postDataJSON() })
  await editor.getByRole('button', { name: 'Make video' }).click()
  const made = editor.getByRole('region', { name: 'Output video' })
  // Encoding takes its time when the computer is busy.
  await expect(made.locator('video')).toHaveAttribute('src', /\/library\/[0-9a-f]+\/video$/, { timeout: 60_000 })
  expect(asked!.edit).toMatchObject({
    clips: [{ from: 0, to: 0.2, speed: 0.25, fade: 0 }, { from: 0, to: 0.2, speed: 0.25, fade: 0.4 }],
    music: null, sound: true, titles: [{ text: 'Hello there', from: 0, to: 1.2, place: 'top', size: 'medium' }], shape: '9:16', fit: 'bars',
  })
  const { sheets } = await (await request.get('/nyxdiffusion/videos')).json()
  const edited = sheets[0].pictures[0]
  expect(edited.params.edit.shape).toBe('9:16')
  expect(edited.video.seconds).toBe(1.21)
  expect(edited.height).toBeGreaterThan(edited.width)

  // Saved as a WebM.
  const saving = page.waitForEvent('download')
  await made.getByRole('link', { name: 'Save as WebM' }).click()
  const saved = await saving
  expect(saved.suggestedFilename()).toMatch(/\.webm$/)
  const webm = Buffer.concat(await (await saved.createReadStream()).toArray())
  expect([...webm.subarray(0, 4)]).toEqual([0x1a, 0x45, 0xdf, 0xa3])

  // Back among the films: the new one is there, said to be edited, with no Finish; the line is kept.
  await editor.getByRole('button', { name: 'Back to videos' }).click()
  await expect(films(page)).toHaveCount(before + 1)
  await expect(page.getByText('Made in the video editor')).toBeVisible()
  await films(page).first().click()
  const player = page.getByRole('complementary', { name: 'Chosen video' })
  await expect(player.getByRole('heading', { name: 'Edited video' })).toBeVisible()
  await expect(player.getByRole('button', { name: 'Regenerate with all steps', exact: true })).toHaveCount(0)
  await page.reload()
  await goTo(page, 'Video')
  await page.getByRole('button', { name: 'Edit video' }).click()
  await expect(page.getByRole('main', { name: 'Video editor' }).locator('[data-clip]')).toHaveCount(2)
})

test('[VIDEO-020] subtitles are written from what is said, laid by the clips; own titles stay; they are saved as .srt', async ({ page, request }) => {
  await page.addInitScript(() => localStorage.removeItem('nyxdiffusion.video.edit'))
  await open(page)
  await goTo(page, 'Video')
  await page.getByRole('button', { name: 'Edit video' }).click()
  const editor = page.getByRole('main', { name: 'Video editor' })
  const [film] = await filmIds(request)
  const titles = editor.getByRole('region', { name: 'Titles' })
  const listen = titles.getByRole('button', { name: 'Subtitles from speech' })
  await expect(listen).toBeDisabled()
  await editor.locator(`[data-add="${film}"]`).click()
  // Slowed to a quarter: a line of four hundredths of a second stays for 0.16.
  await editor.locator('[data-clip]').getByRole('slider').nth(2).focus()
  await page.keyboard.press('Home')
  await titles.getByRole('button', { name: 'Add a title' }).click()
  await titles.getByLabel('Words of title 1').fill('My own')

  // Refused by the server: why is said, and nothing is lost.
  await page.route('**/nyxdiffusion/audio/words', (route) => route.fulfill({ status: 400, json: { error: 'Nothing is said in this sound.' } }))
  await listen.click()
  await expect(editor.getByRole('alert')).toHaveText('Nothing is said in this sound.')
  await expect(titles.getByRole('listitem')).toHaveCount(1)

  await page.route('**/nyxdiffusion/audio/words', (route) => route.fulfill({ json: { text: '', language: 'English', lines: [{ from: 900, to: 902, text: 'cut off' }] } }))
  await listen.click()
  await expect(editor.getByRole('alert')).toHaveText('Nothing is said in the parts of the videos that are kept.')

  // [VIDEO-197] A video longer than what is listened to: said, when the part kept goes beyond it.
  await page.route('**/nyxdiffusion/audio/words', (route) => route.fulfill({ json: { text: '', language: 'English', lines: [{ from: 0, to: 0.04, text: 'heard' }], upTo: 0.06 } }))
  await listen.click()
  await expect(editor.getByRole('alert')).toHaveText(/^Only the first 0 minutes of a video are listened to/)

  // Twelve lines, a few hundredths of a second each: rows, of which one opens to be set.
  const lines = Array.from({ length: 12 }, (_, n) => ({ from: n * 0.04, to: n * 0.04 + 0.04, text: `Line ${n + 1}` }))
  await page.route('**/nyxdiffusion/audio/words', (route) => route.fulfill({ json: { text: '', language: 'English', lines } }))
  await listen.click()
  await expect(titles.getByRole('listitem')).toHaveCount(13)
  await expect(titles.getByLabel('Words of title 1', { exact: true })).toHaveValue('My own')
  await expect(titles.getByLabel('Words of title 13')).toHaveValue('Line 12')
  // Asked again, they are written anew, not twice.
  await listen.click()
  await expect(titles.getByRole('listitem')).toHaveCount(13)
  await titles.getByLabel('Words of title 3').fill('Line two, mended')
  const saving = page.waitForEvent('download')
  await titles.getByRole('button', { name: 'Save as .srt' }).click()
  const saved = await saving
  expect(saved.suggestedFilename()).toBe('subtitles.srt')
  const srt = Buffer.concat(await (await saved.createReadStream()).toArray()).toString()
  expect(srt).toContain('00:00:00,166 --> 00:00:00,333\nLine two, mended\n')
  await titles.getByRole('listitem', { name: 'Title 2', exact: true }).getByRole('button').first().click()
  await expect(titles.getByRole('listitem', { name: 'Title 2', exact: true }).getByRole('radio', { name: 'Small' })).toBeChecked()

  // The server takes them, with the mark of where they came from.
  const answer = await request.post('/nyxdiffusion/video/edit', { data: { edit: { clips: [{ id: film, from: 0, to: 0.2, speed: 0.25, fade: 0 }], music: null, sound: true, shape: 'film', fit: 'crop',
    titles: Array.from({ length: 300 }, () => ({ text: 'a', from: 0, to: 0.5, place: 'bottom', size: 'small', said: true })) } } })
  expect(answer.ok(), await answer.text()).toBe(true)
})

test('[VIDEO-021] lines move and speed up with their clip; one mostly cut off goes; none lies over the next', () => {
  const clip = (changes: object) => ({ id: 'a', from: 0, to: 10, speed: 1, fade: 0, ...changes })
  const said = new Map([['a', [{ from: 1, to: 3, text: 'one' }, { from: 4, to: 8, text: 'two' }]]])
  const placed = (clips: ReturnType<typeof clip>[]) => titlesOf(clips, said).map((title) => [title.from, title.to, title.text])
  expect(placed([clip({})])).toEqual([[1, 3, 'one'], [4, 8, 'two']])
  expect(placed([clip({ from: 2.5, to: 8, speed: 2 })])).toEqual([[0.75, 2.75, 'two']])
  expect(placed([clip({ to: 3 }), clip({ from: 1, to: 8, fade: 1 })])).toEqual([[1, 2, 'one'], [2, 4, 'one'], [5, 9, 'two']])
  expect(titlesOf([clip({ id: 'b' })], said)).toEqual([])
})

test('[VIDEO-220] a line said as its clip begins stands at that very moment, and the last one goes to the end of the film', async ({ page, request }) => {
  const [id] = await filmIds(request)
  const clips = ['a', 'b'].map((key) => ({ id, key, from: 0, to: 0.4, speed: 1.75, fade: 0 }))
  const said = titlesOf(clips.map((clip) => ({ ...clip, id: clip.key })), new Map([['b', [{ from: 0, to: 0.4, text: 'now' }]]]))
  expect(Math.abs(said[0].from - 0.4 / 1.75)).toBeLessThan(0.00001)
  const edit = { clips, music: null, sound: true, titles: [...said, { ...said[0], text: '' }], shape: 'film', fit: 'crop' }
  await page.addInitScript((kept) => localStorage.setItem('nyxdiffusion.video.edit', kept), JSON.stringify(edit))
  await open(page)
  await goTo(page, 'Video')
  await page.getByRole('button', { name: 'Edit video' }).click()
  const editor = page.getByRole('main', { name: 'Video editor' })
  const save = editor.getByRole('button', { name: 'Save as .srt' })
  const asking = page.waitForRequest('**/nyxdiffusion/video/edit/srt')
  const saving = page.waitForEvent('download')
  await save.click()
  const { titles } = (await asking).postDataJSON().edit
  expect(titles).toHaveLength(1)
  expect(Math.abs(titles[0].to - 0.8 / 1.75)).toBeLessThan(0.00001)
  await saving
  // Refused: why is said, and nothing is saved.
  await page.route('**/nyxdiffusion/video/edit/srt', (route) => route.fulfill({ status: 404, json: { error: 'Clip 1: that video is not in the library.' } }))
  await save.click()
  await expect(editor.getByRole('alert')).toHaveText('Clip 1: that video is not in the library.')
})

test('[VIDEO-039] what is taken off the line comes back by Undo; a line put right by hand is not written over', async ({ page, request }) => {
  await page.addInitScript(() => localStorage.removeItem('nyxdiffusion.video.edit'))
  await open(page)
  await goTo(page, 'Video')
  await page.getByRole('button', { name: 'Edit video' }).click()
  const editor = page.getByRole('main', { name: 'Video editor' })
  const [film] = await filmIds(request)
  const titles = editor.getByRole('region', { name: 'Titles' })
  const clips = editor.locator('[data-clip]')
  await editor.locator(`[data-add="${film}"]`).click()
  await editor.locator(`[data-add="${film}"]`).click()
  await expect(clips).toHaveCount(2)
  await titles.getByRole('button', { name: 'Add a title' }).click()
  await titles.getByLabel('Words of title 1').fill('My own')
  const back = async () => {
    await notice(page).getByRole('button', { name: 'Undo' }).click()
    await expect(clips).toHaveCount(2)
    await expect(titles.getByLabel('Words of title 1')).toHaveValue('My own')
  }
  await titles.getByRole('button', { name: 'Remove the title' }).click()
  await expect(titles.getByRole('listitem')).toHaveCount(0)
  await back()
  await clips.nth(1).getByRole('button', { name: 'Remove clip' }).click()
  await expect(clips).toHaveCount(1)
  await back()
  await editor.getByRole('button', { name: 'Clear timeline' }).click()
  await expect(clips).toHaveCount(0)
  await back()
  await titles.getByRole('button', { name: 'Remove the title' }).click()

  await clips.nth(1).getByRole('button', { name: 'Remove clip' }).click()
  await page.route('**/nyxdiffusion/audio/words', (route) => route.fulfill({ json: { text: '', language: 'English', lines: [{ from: 0, to: 0.1, text: 'Helo there' }, { from: 0.1, to: 0.2, text: 'and by' }] } }))
  const listen = titles.getByRole('button', { name: 'Subtitles from speech' })
  await clips.getByRole('slider').nth(2).focus()
  await page.keyboard.press('Home')
  await listen.click()
  await expect(titles.getByRole('listitem')).toHaveCount(2)
  await titles.getByLabel('Words of title 1').fill('Hello there')
  await listen.click()
  await expect(listen).toBeEnabled()
  await expect(titles.getByRole('listitem')).toHaveCount(2)
  const said = await titles.getByLabel(/^Words of title/).evaluateAll((fields) => fields.map((field) => (field as HTMLTextAreaElement).value).sort())
  expect(said).toEqual(['Hello there', 'and by'])
})

test('[VIDEO-043] Undo of what was taken off the line leaves what was added after it', async ({ page, request }) => {
  await page.addInitScript(() => localStorage.removeItem('nyxdiffusion.video.edit'))
  await open(page)
  await goTo(page, 'Video')
  await page.getByRole('button', { name: 'Edit video' }).click()
  const editor = page.getByRole('main', { name: 'Video editor' })
  const [film] = await filmIds(request)
  const titles = editor.getByRole('region', { name: 'Titles' })
  const words = () => titles.getByLabel(/^Words of title/).evaluateAll((fields) => fields.map((field) => (field as HTMLTextAreaElement).value))
  const clips = editor.locator('[data-clip]')
  const add = editor.locator(`[data-add="${film}"]`)
  const undo = notice(page).getByRole('button', { name: 'Undo' })
  await add.click()
  for (const [at, text] of ['one', 'two'].entries()) {
    await titles.getByRole('button', { name: 'Add a title' }).click()
    await titles.getByLabel(`Words of title ${at + 1}`).fill(text)
  }
  // A title: a clip added and another title written since.
  await titles.getByRole('button', { name: 'Remove the title' }).first().click()
  await add.click()
  await titles.getByLabel('Words of title 1').fill('two, longer')
  await undo.click()
  await expect(clips).toHaveCount(2)
  await expect.poll(words).toEqual(['one', 'two, longer'])
  // A clip, in its own place.
  await clips.nth(1).getByRole('slider').nth(2).focus()
  await page.keyboard.press('Home')
  await clips.nth(0).getByRole('button', { name: 'Remove clip' }).click()
  await add.click()
  await undo.click()
  await expect(clips).toHaveCount(3)
  await expect(clips.nth(1)).toContainText('0.25×')
  // The whole line: what was put there since stays behind it.
  await editor.getByRole('button', { name: 'Clear timeline' }).click()
  await add.click()
  await titles.getByRole('button', { name: 'Add a title' }).click()
  await titles.getByLabel('Words of title 1').fill('new')
  await undo.click()
  await expect(clips).toHaveCount(4)
  await expect.poll(words).toEqual(['one', 'two, longer', 'new'])
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('nyxdiffusion.video.edit')!).clips.length)).toBe(4)
})

test('[VIDEO-040] titles past the end of the film are left out, and it is said', async ({ page, request }) => {
  const [film] = await filmIds(request)
  const title = (text: string, from: number, to: number) => ({ text, from, to, place: 'bottom', size: 'small' })
  await page.addInitScript((edit) => localStorage.setItem('nyxdiffusion.video.edit', edit), JSON.stringify({
    clips: [{ id: film, from: 0, to: 0.2, speed: 0.25, fade: 0 }], music: null, sound: true, shape: 'film', fit: 'crop',
    titles: [title('Heard', 0, 0.5), title('Late', 2, 3), title('Later', 4, 5)] }))
  await open(page)
  await goTo(page, 'Video')
  await page.getByRole('button', { name: 'Edit video' }).click()
  const editor = page.getByRole('main', { name: 'Video editor' })
  await expect(editor.getByText('2 titles begin after the end of the video and are left out.')).toBeVisible()
  const asked = page.waitForRequest('**/nyxdiffusion/video/edit/preview')
  await editor.getByRole('button', { name: 'Preview' }).click()
  const { edit } = (await asked).postDataJSON() as { edit: { titles: { text: string }[] } }
  expect(edit.titles.map((one) => one.text)).toEqual(['Heard'])
  const saving = page.waitForEvent('download')
  await editor.getByRole('button', { name: 'Save as .srt' }).click()
  const srt = Buffer.concat(await (await (await saving).createReadStream()).toArray()).toString()
  expect(srt).toContain('Heard')
  expect(srt).not.toContain('Late')
})

test('[VIDEO-041] a long line of clips scrolls in its own place: the editor stays inside the window', async ({ page, request }) => {
  const [film] = await filmIds(request)
  const clip = { id: film, from: 0, to: 0.2, speed: 0.25, fade: 0 }
  await page.addInitScript((edit) => localStorage.setItem('nyxdiffusion.video.edit', edit), JSON.stringify({ clips: [clip, clip, clip, clip, clip, clip], music: null, sound: true, shape: 'film', fit: 'crop', titles: [] }))
  await open(page)
  await goTo(page, 'Video')
  await page.getByRole('button', { name: 'Edit video' }).click()
  const editor = page.getByRole('main', { name: 'Video editor' })
  await expect(editor.locator('[data-clip]')).toHaveCount(6)
  for (const width of [1366, 1000, 960]) {
    await page.setViewportSize({ width, height: 700 })
    const back = (await editor.getByRole('button', { name: 'Back to videos' }).boundingBox())!
    expect(back.x + back.width, `${width}`).toBeLessThanOrEqual(width)
  }
})

test('[VIDEO-204] the editor says what the video will be: the size and the rate of the best clip, in the shape asked', async ({ page, request }) => {
  const [film] = await filmIds(request)
  const clip = { id: film, from: 0, to: 0.2, speed: 0.25, fade: 0 }
  const { width, height, fps } = await (await request.post('/nyxdiffusion/video/edit/size', { data: { edit: { clips: [clip] } } })).json()
  await page.addInitScript((edit) => localStorage.setItem('nyxdiffusion.video.edit', edit), JSON.stringify({ clips: [clip], music: null, sound: true, shape: 'film', fit: 'crop', titles: [] }))
  await open(page)
  await goTo(page, 'Video')
  await page.getByRole('button', { name: 'Edit video' }).click()
  const shape = page.getByRole('main', { name: 'Video editor' }).getByRole('region', { name: 'Shape' })
  await expect(shape).toContainText(`The video will be ${width} × ${height}, ${fps} fps`)
  await shape.getByRole('radio', { name: '1:1 square' }).click()
  await expect(shape).toContainText(/The video will be (\d+) × \1, /)
  // The film made is what was said.
  const said = (await shape.innerText()).match(/(\d+) × (\d+), ([\d.]+) fps/)!.slice(1).map(Number)
  const { film: made } = await (await request.post('/nyxdiffusion/video/edit', { data: { edit: { clips: [clip], shape: '1:1' } } })).json()
  expect([made.width, made.height, made.video.fps]).toEqual(said)
  await page.setViewportSize({ width: 960, height: 520 })
  const line = shape.getByText(/The video will be/)
  await line.scrollIntoViewIfNeeded()
  expect(await line.evaluate((one) => one.scrollWidth <= one.clientWidth)).toBe(true)
})

/** A mono WAV of 16 bits at 8 kHz: clicks `bpm` a minute, or an even hum for 0. */
function wav(bpm: number, seconds: number) {
  const rate = 8000
  const data = Buffer.alloc(44 + rate * seconds * 2)
  data.write('RIFF', 0); data.writeUInt32LE(data.length - 8, 4); data.write('WAVEfmt ', 8)
  data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22); data.writeUInt32LE(rate, 24)
  data.writeUInt32LE(rate * 2, 28); data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34); data.write('data', 36); data.writeUInt32LE(rate * seconds * 2, 40)
  for (let i = 0; i < rate * seconds; i++) {
    const since = bpm ? (i / rate) % (60 / bpm) : 0
    data.writeInt16LE(Math.round(Math.sin(i * 0.7) * (bpm ? 26000 * Math.exp(-since * 40) : 9000)), 44 + i * 2)
  }
  return data
}

test('the picture moves to the music: which effect, what it follows, and the lane that shows where', async ({ page, request }) => {
  const film = (await filmIds(request))[0]
  const ids: string[] = []
  for (const [name, bpm] of [['beat', 120], ['hum', 0]] as const) {
    const kept = await request.post(`/nyxdiffusion/sounds/import?name=${name}.wav`, { data: wav(bpm, 6), headers: { 'Content-Type': 'application/octet-stream' } })
    expect(kept.ok(), await kept.text()).toBe(true)
    const { sheets } = await (await request.get('/nyxdiffusion/sounds')).json()
    ids.push(sheets[0].pictures[0].id)
  }
  await page.addInitScript(([film, music]) => {
    if (sessionStorage.getItem('fx-set')) return
    sessionStorage.setItem('fx-set', '1')
    const clip = { id: film, from: 0, to: 0.2, speed: 0.25, fade: 0 }
    localStorage.setItem('nyxdiffusion.video.edit', JSON.stringify({ clips: [clip, clip, clip, clip], music: { id: music, volume: 1, fade: 0 }, sound: true, titles: [], shape: 'film', fit: 'crop' }))
  }, [film, ids[0]])
  await open(page)
  await goTo(page, 'Video')
  await page.getByRole('button', { name: 'Edit video' }).click()
  const editor = page.getByRole('main', { name: 'Video editor' })
  const sound = editor.getByRole('region', { name: 'Sound' })
  const lane = editor.locator('[data-music-lane]')
  const drive = lane.locator('[data-drive]')
  // Without an effect the lane is the music alone, over the whole film.
  await expect(lane).toHaveAccessibleName('Music')
  await expect(drive).toHaveCount(0)
  await expect(sound.getByRole('slider', { name: 'Effect strength' })).toHaveCount(0)

  const effects = sound.getByRole('radiogroup', { name: 'Effect to the music' }).or(sound.getByRole('group', { name: 'Effect to the music' }))
  await effects.getByText('Flash', { exact: true }).click()
  await expect(lane).toHaveAccessibleName(/^Music, 120 beats a minute\./)
  await expect(sound).toContainText('Never more than three flashes a second')
  // The tops of the curve are where the beats are: every half a second of 3.2.
  const tops = async () => {
    const path = (await drive.getAttribute('d'))!
    const at = [...path.matchAll(/L([\d.]+) ([\d.]+)/g)].slice(0, 1000).map(([, x, y]) => ({ x: (Number(x) / 1000) * 3.2, up: 48 - Number(y) }))
    const most = Math.max(...at.map((one) => one.up))
    return at.filter((one, i) => one.up > most * 0.9 && (i === 0 || at[i - 1].up <= most * 0.9)).map((one) => Math.round(one.x * 10) / 10)
  }
  const seen = await tops()
  expect(seen.length).toBeGreaterThanOrEqual(5)
  for (let i = 1; i < seen.length; i++) expect(Math.abs(seen[i] - seen[i - 1] - 0.5)).toBeLessThanOrEqual(0.11)

  // Taken off and put back, it is as it was set.
  await effects.getByText('None', { exact: true }).click()
  await expect(drive).toHaveCount(0)
  await effects.getByText('Zoom closer', { exact: true }).click()
  await expect(drive).toHaveCount(1)

  // It is sent with the edit, and the film is made with it.
  let asked: { edit: { music: unknown } } | null = null
  page.on('request', (sent) => { if (sent.url().endsWith('/video/edit')) asked = sent.postDataJSON() })
  await editor.getByRole('button', { name: 'Make video' }).click()
  await expect(editor.getByRole('region', { name: 'Output video' }).locator('video')).toHaveAttribute('src', /\/video$/, { timeout: 60_000 })
  expect(asked!.edit.music).toEqual({ id: ids[0], volume: 1, fade: 0, effect: { kind: 'zoom', follows: 'beat', strength: 0.5 } })

  // Kept over a reload; another music without a beat: said on the page before the film is asked for.
  await page.reload()
  await goTo(page, 'Video')
  await page.getByRole('button', { name: 'Edit video' }).click()
  await expect(drive).toHaveCount(1)
  await page.evaluate((id) => {
    const edit = JSON.parse(localStorage.getItem('nyxdiffusion.video.edit')!)
    localStorage.setItem('nyxdiffusion.video.edit', JSON.stringify({ ...edit, music: { ...edit.music, id } }))
  }, ids[1])
  await page.reload()
  await goTo(page, 'Video')
  await page.getByRole('button', { name: 'Edit video' }).click()
  await expect(lane).toHaveAccessibleName('Music: no beat is found')
  await expect(sound.getByRole('status')).toHaveText('No clear beat is heard in this music. Let the effect follow the loudness.')
  await expect(drive).toHaveCount(0)
  await sound.getByText('the loudness', { exact: true }).click()
  await expect(sound.getByText('No clear beat is heard')).toHaveCount(0)
})
