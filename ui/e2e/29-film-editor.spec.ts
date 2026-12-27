import { expect, test } from '@playwright/test'

import { srtOf, titlesOf } from '../src/lib/subtitles'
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
  const firstId = await clips.nth(0).locator('img').getAttribute('src')
  await clips.nth(0).getByRole('button', { name: 'Move later' }).click()
  await expect(clips.nth(1).locator('img')).toHaveAttribute('src', firstId!)
  await clips.nth(1).getByRole('button', { name: 'Move earlier' }).click()
  await expect(clips.nth(0).locator('img')).toHaveAttribute('src', firstId!)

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
  expect(edited.video.seconds).toBe(1.2)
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
  await expect(player.getByRole('button', { name: 'Make in full', exact: true })).toHaveCount(0)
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
  expect(srt).toContain('00:00:00,160 --> 00:00:00,320\nLine two, mended\n')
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
  expect(srtOf([{ text: ' late ', from: 3661.5, to: 3662, place: 'bottom', size: 'small' }, { text: '', from: 0, to: 1, place: 'bottom', size: 'small' }]))
    .toBe('1\n01:01:01,500 --> 01:01:02,000\nlate\n')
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
