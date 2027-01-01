import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect, test, type Page } from '@playwright/test'

import { current, goTo, notice, open } from './helpers'

// A video of one's own: added by the button of the station and of the editor, or dropped on the
// page; how far it is, stopped, refused in words (app/server/src/film_import.rs).
test.describe.configure({ mode: 'serial' })

const FFMPEG = [join('..', 'app', 'ffmpeg', 'bin', 'ffmpeg.exe'), join('..', 'app', 'ffmpeg', 'bin', 'ffmpeg')].find(existsSync)!
let film: Buffer
test.beforeAll(() => {
  const path = join(mkdtempSync(join(tmpdir(), 'nyxd-own-')), 'own.mp4')
  execFileSync(FFMPEG, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=s=160x90:r=10:d=3', '-c:v', 'libopenh264', '-b:v', '500000', '-pix_fmt', 'yuv420p', path])
  film = readFileSync(path)
})

const panel = (page: Page) => page.getByRole('complementary', { name: 'Chosen video' })
const coming = (page: Page) => page.getByRole('list', { name: 'Videos being added' })
const addTo = (page: Page, name: string, buffer = film) => page.getByLabel('A video file').first().setInputFiles({ name, mimeType: 'video/mp4', buffer })

test('[VIDEO-078] a video is added by the button and stands first, under its name', async ({ page }) => {
  await open(page)
  await goTo(page, 'Video')
  await expect(page.getByRole('button', { name: 'Add a video…' }).first()).toBeVisible()
  await addTo(page, 'a day at the sea.mov')
  await expect(notice(page)).toContainText('Added to the videos: a day at the sea.mov.', { timeout: 60_000 })
  await expect(page.locator('[data-film]').first()).toContainText('a day at the sea.mov · 3.0 s')
  await expect(panel(page).getByRole('heading', { name: 'Video a day at the sea.mov' })).toBeVisible()
  await expect(panel(page).getByRole('link', { name: 'Save the file' })).toHaveAttribute('download', 'a day at the sea.mp4')
  await expect(panel(page)).toContainText('30 at 10 FPS')
  // Made by no model: no settings to take, and nothing of a seed.
  await expect(panel(page).getByRole('button', { name: 'Use its prompt and settings' })).toHaveCount(0)
  await expect(page.getByText('undefined')).toHaveCount(0)
  await expect(coming(page)).toHaveCount(0)
})

test('[VIDEO-209] a video too large to be written comes in smaller, and that is said', async ({ page }) => {
  const path = join(mkdtempSync(join(tmpdir(), 'nyxd-own-')), 'large.mkv')
  execFileSync(FFMPEG, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=s=3840x2880:r=2:d=1', '-pix_fmt', 'yuv420p', '-c:v', 'ffv1', path])
  await open(page)
  await goTo(page, 'Video')
  // It needs 1.8 GB: where the other parts of the suite have them for the moment, the program says so, and it is added again.
  const full = page.getByRole('alert').filter({ hasText: 'large.mkv: There is not enough memory for a video of this size' })
  const added = notice(page).filter({ hasText: 'Added to the videos: large.mkv.' })
  await expect(async () => {
    if (await full.isVisible()) await full.getByRole('button', { name: 'Close the message' }).click()
    await addTo(page, 'large.mkv', readFileSync(path))
    await expect(added.or(full)).toBeVisible({ timeout: 60_000 })
    await expect(full).toHaveCount(0, { timeout: 1 })
  }).toPass({ timeout: 150_000, intervals: [5_000] })
  await expect(notice(page)).toContainText('Added to the videos: large.mkv. It was too large and was reduced to 3542 × 2656.')
})

test('[VIDEO-079] a video dropped on another station opens Video; what is no video is said by its name', async ({ page }) => {
  await open(page)
  await goTo(page, 'Library')
  const drop = (name: string, type: string, bytes: Buffer) => page.evaluate(({ name, type, data }) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = globalThis as any
    const files = new w.DataTransfer()
    files.items.add(new w.File([Uint8Array.from(atob(data), (letter) => letter.charCodeAt(0))], name, { type }))
    for (const kind of ['dragover', 'drop']) w.document.body.dispatchEvent(new w.DragEvent(kind, { bubbles: true, cancelable: true, dataTransfer: files }))
  }, { name, type, data: bytes.toString('base64') })
  await drop('dropped.mkv', '', film)
  await expect(current(page)).toHaveText('Video')
  await expect(page.locator('[data-film]').first()).toContainText('dropped.mkv')
  const before = await page.locator('[data-film]').count()
  await drop('letter.mp4', 'video/mp4', Buffer.from('not a film'))
  await expect(page.getByText('letter.mp4: That file is not a readable video.')).toBeVisible()
  await expect(page.locator('[data-film]')).toHaveCount(before)
})

test('[VIDEO-199] a video chosen while another batch came in meanwhile is taken in all the same', async ({ page }) => {
  await open(page)
  await goTo(page, 'Video')
  const opened = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Add a video…' }).first().click()
  const choosing = await opened
  // The window for files is open: a new batch takes the first place, and the button with it.
  await addTo(page, 'came first.mp4')
  await expect(page.locator('[data-film]').first()).toContainText('came first.mp4', { timeout: 60_000 })
  await choosing.setFiles({ name: 'picked meanwhile.mp4', mimeType: 'video/mp4', buffer: film })
  await expect(page.locator('[data-film]').first()).toContainText('picked meanwhile.mp4', { timeout: 60_000 })
})

test('[VIDEO-080] in the editor an added video is the first to choose; two come one after another, and one is stopped', async ({ page }) => {
  await page.addInitScript(() => localStorage.removeItem('nyxdiffusion.video.edit'))
  await open(page)
  await goTo(page, 'Video')
  await page.getByRole('button', { name: 'Edit video' }).click()
  const editor = page.getByRole('main', { name: 'Video editor' })
  const offered = editor.locator('[data-add]')
  const before = await offered.count()
  // The first one is held on its way, as a large one is.
  let release = () => {}
  const held = new Promise<void>((resolve) => { release = resolve })
  await page.route('**/videos/import?name=slow*', async (route) => {
    await held
    await route.abort().catch(() => undefined)
  })
  await page.route('**/videos/import?take=*', (route) => route.fulfill({ json: { copied: 1, written: 0.4 } }))
  await editor.getByLabel('A video file').setInputFiles([{ name: 'slow.mp4', mimeType: 'video/mp4', buffer: film }, { name: 'quick.mp4', mimeType: 'video/mp4', buffer: film }])
  await expect(coming(page).getByRole('listitem')).toHaveCount(2)
  await expect(coming(page).getByRole('listitem').first()).toContainText('preparing, 40%')
  await expect(coming(page).getByRole('listitem').nth(1)).toContainText('waiting')
  const stopped = page.waitForRequest('**/videos/import/stop')
  await coming(page).getByRole('button', { name: 'Cancel: slow.mp4' }).click()
  await stopped
  release()
  await expect(notice(page)).toContainText('Added to the videos: quick.mp4.', { timeout: 60_000 })
  await expect(coming(page)).toHaveCount(0)
  await expect(offered).toHaveCount(before + 1)
  await expect(page.getByRole('alert').filter({ hasText: 'slow.mp4' })).toHaveCount(0)
  await offered.first().click()
  await expect(editor.locator('[data-clip="0"]')).toContainText('3.0 s')
})
