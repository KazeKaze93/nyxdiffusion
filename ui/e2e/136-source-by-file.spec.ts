import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

import { current, goTo, makeSheet, notice, open, sheets } from './helpers'

// A file saved from here, dropped on the page later, leads to the version it was saved from
// (app/server/src/saved.rs).

const drop = (page: Page, files: { name: string; type: string; bytes: Buffer }[]) =>
  page.evaluate((given) => {
    const data = new DataTransfer()
    for (const { name, type, text } of given) data.items.add(new File([Uint8Array.from(atob(text), (one) => one.charCodeAt(0))], name, { type }))
    for (const kind of ['dragover', 'drop']) document.body.dispatchEvent(new DragEvent(kind, { bubbles: true, cancelable: true, dataTransfer: data }))
  }, files.map(({ name, type, bytes }) => ({ name, type, text: bytes.toString('base64') })))
const reading = (page: Page) => page.getByRole('dialog', { name: 'What this file says' })
const source = (page: Page) => reading(page).getByRole('region', { name: 'Saved from here' })
const saved = async (request: APIRequestContext, id: string, name: string) => (await request.get(`/nyxdiffusion/image/${id}/full?save=${name}`)).body()

test('[EXPORT-022] a downloaded picture leads to the version it is of; one changed by a byte is not recognised', async ({ page, request }) => {
  await makeSheet(request, 'a lighthouse at noon', 2)
  const [sheet] = await sheets(request)
  await open(page)
  await goTo(page, 'Library')
  // By the page's own button, from the large view.
  await page.locator(`img[src*="${sheet.pictures[1].id}"]`).first().dblclick()
  await expect(page.locator(`img[src*="${sheet.pictures[1].id}/full"]`).first()).toBeVisible()
  const [download] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Control+KeyS')])
  const bytes = readFileSync(await download.path())
  await page.keyboard.press('Escape')
  await goTo(page, 'Generate')
  await drop(page, [{ name: 'renamed by a friend.png', type: 'image/png', bytes }, { name: 'sent.png', type: 'image/png', bytes: Buffer.concat([bytes, Buffer.from([0])]) }])
  await expect(source(page)).toContainText(String(new Date().getFullYear()))
  await reading(page).getByRole('button', { name: 'The file after' }).click()
  await expect(reading(page)).toContainText('Not recognised as a file saved from here.')
  await expect(source(page)).toHaveCount(0)
  await reading(page).getByRole('button', { name: 'The file before' }).click()
  await source(page).getByRole('button', { name: 'Open its picture' }).click()
  await expect(reading(page)).toHaveCount(0)
  await expect(page.locator(`img[src*="${sheet.pictures[1].id}/full"]`).first()).toBeVisible()
})

test('[EXPORT-023] each file of an export leads to its own picture and says how it was made', async ({ page, request }) => {
  await makeSheet(request, 'a lighthouse at dusk', 2)
  const [sheet] = await sheets(request)
  const ids = sheet.pictures.map((one: { id: string }) => one.id)
  const folder = mkdtempSync(join(tmpdir(), 'nyxd-source-'))
  const settings = { format: 'jpeg', quality: 80, long_side: 512, words: false, names: '{n}' }
  const { run } = await (await request.post('/nyxdiffusion/export/start', { data: { ids, settings, to: 'folder', folder } })).json()
  await expect.poll(async () => (await (await request.get(`/nyxdiffusion/export/run/${run.id}`)).json()).run.state).toBe('done')
  const names = readdirSync(folder).sort()
  expect(names).toHaveLength(2)
  await open(page)
  await drop(page, names.map((name) => ({ name, type: 'image/jpeg', bytes: readFileSync(join(folder, name)) })))
  // Its text was left out of it: the file says nothing, and is found all the same.
  await expect(reading(page)).toContainText('This file does not say how it was made.')
  await expect(source(page)).toContainText('JPEG · quality 80 · long side 512 · without its settings')
  await reading(page).getByRole('button', { name: 'The file after' }).click()
  await expect(source(page)).toBeVisible()
  await source(page).getByRole('button', { name: 'Open its picture' }).click()
  await expect(page.locator(`img[src*="${ids[1]}/full"]`).first()).toBeVisible()
})

test('[EXPORT-024] a file whose picture was deleted says so, and finds it again once it is back', async ({ page, request }) => {
  await makeSheet(request, 'a lighthouse in fog', 1)
  const [sheet] = await sheets(request)
  const id = sheet.pictures[0].id
  const bytes = await saved(request, id, 'fog.png')
  const gone = await (await request.post('/nyxdiffusion/library/delete', { data: { ids: [id] } })).json()
  await open(page)
  await drop(page, [{ name: 'fog.png', type: 'image/png', bytes }])
  await expect(source(page)).toContainText('The picture itself was deleted from the library.')
  await expect(source(page).getByRole('button')).toHaveCount(0)
  await page.keyboard.press('Escape')
  const back = await request.post('/nyxdiffusion/library/restore', { data: { ids: gone.ids ?? [id], undo: gone.undo } })
  expect(back.ok()).toBe(true)
  await drop(page, [{ name: 'fog.png', type: 'image/png', bytes }])
  await expect(source(page).getByRole('button', { name: 'Open its picture' })).toBeVisible()
})

test('[EXPORT-025] the look of a picture on the page keeps nothing, and a question that fails says nothing', async ({ page, request }) => {
  await makeSheet(request, 'a lighthouse by night', 1)
  const [sheet] = await sheets(request)
  // Only looked at: it was not saved, so its bytes under another name are not known.
  const bytes = await (await request.get(`/nyxdiffusion/image/${sheet.pictures[0].id}/full`)).body()
  await open(page)
  await drop(page, [{ name: 'a.png', type: 'image/png', bytes }])
  await expect(reading(page)).toContainText('Not recognised')
  await page.keyboard.press('Escape')
  await page.route('**/nyxdiffusion/saved/find*', (route) => route.abort())
  await drop(page, [{ name: 'a.png', type: 'image/png', bytes }])
  await expect(reading(page)).toContainText('a lighthouse by night')
  await expect(reading(page)).not.toContainText('Not recognised')
})

test('[EXPORT-026] a saved video dropped again leads to it and is not added twice, unless asked; its GIF and WebM lead there too', async ({ page, request }) => {
  const ffmpeg = [join('..', 'app', 'ffmpeg', 'bin', 'ffmpeg.exe'), join('..', 'app', 'ffmpeg', 'bin', 'ffmpeg')].find(existsSync)!
  const path = join(mkdtempSync(join(tmpdir(), 'nyxd-source-')), 'own.mp4')
  execFileSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=s=160x90:r=10:d=1', '-c:v', 'libopenh264', '-b:v', '300000', '-pix_fmt', 'yuv420p', path])
  await open(page)
  await goTo(page, 'Video')
  await page.getByLabel('A video file').first().setInputFiles({ name: 'waves.mp4', mimeType: 'video/mp4', buffer: readFileSync(path) })
  const panel = page.getByRole('complementary', { name: 'Chosen video' })
  await expect(panel.getByRole('heading').first()).toContainText('waves.mp4')
  const files: Record<string, Buffer> = {}
  for (const [name, link] of [['mp4', 'Save the file'], ['gif', 'Save as GIF'], ['webm', 'Save as WebM']]) {
    const [download] = await Promise.all([page.waitForEvent('download'), panel.getByRole('link', { name: link }).click()])
    files[name] = readFileSync(await download.path())
  }
  const before = await page.locator('[data-film]').count()
  await page.getByLabel('A video file').first().setInputFiles({ name: 'newer.mp4', mimeType: 'video/mp4', buffer: Buffer.concat([readFileSync(path), Buffer.alloc(8)]) })
  await expect(page.locator('[data-film]')).toHaveCount(before + 1)
  await goTo(page, 'Library')
  for (const ending of ['mp4', 'webm']) {
    await drop(page, [{ name: `from a phone.${ending}`, type: `video/${ending}`, bytes: files[ending] }])
    await expect(current(page)).toHaveText('Video')
    await expect(notice(page)).toContainText(`from a phone.${ending} was saved from this video.`)
    await expect(panel.getByRole('heading').first()).toContainText('waves.mp4')
    await expect(page.locator('[data-film]')).toHaveCount(before + 1)
  }
  await notice(page).getByRole('button', { name: 'Add it as a new video' }).click()
  await expect(page.locator('[data-film]')).toHaveCount(before + 2)
  await goTo(page, 'Library')
  await drop(page, [{ name: 'small.gif', type: 'image/gif', bytes: files.gif }])
  await source(page).getByRole('button', { name: 'Open its video' }).click()
  await expect(current(page)).toHaveText('Video')
  await expect(panel.getByRole('heading').first()).toContainText('waves.mp4')
  void request
})
