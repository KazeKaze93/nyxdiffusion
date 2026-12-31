import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect, test, type Page } from '@playwright/test'

import { goTo, notice, open } from './helpers'

// A video saved as a GIF or a WebM: how far it is, stopped, and refused in words (app/server/src/film_save.rs).

test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

async function added(page: Page, seconds: number) {
  const ffmpeg = [join('..', 'app', 'ffmpeg', 'bin', 'ffmpeg.exe'), join('..', 'app', 'ffmpeg', 'bin', 'ffmpeg')].find(existsSync)!
  const path = join(mkdtempSync(join(tmpdir(), 'nyxd-saving-')), 'own.mp4')
  execFileSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', `testsrc=s=640x360:r=24:d=${seconds}`, '-c:v', 'libopenh264', '-pix_fmt', 'yuv420p', path])
  await open(page)
  await goTo(page, 'Video')
  await page.getByLabel('A video file').first().setInputFiles({ name: `long ${seconds}.mp4`, mimeType: 'video/mp4', buffer: readFileSync(path) })
  await expect(notice(page)).toContainText(`Added to the videos: long ${seconds}.mp4.`, { timeout: 60_000 })
  return page.getByRole('complementary', { name: 'Chosen video' })
}

test('[VIDEO-193] a long video saved as a WebM says how far it is, goes on at another station, and Cancel ends it', async ({ page }) => {
  // [SAFE-048] The app's window is told of it, and asks before it is closed.
  await page.addInitScript(() => {
    const told: unknown[] = []
    Object.assign(globalThis, { __told: told, __TAURI__: { core: { invoke: async (command: string, args: unknown) => void (command === 'page_state' && told.push(args)) } } })
  })
  const films = () => page.evaluate(() => (globalThis as unknown as { __told: { films: string[] }[] }).__told.at(-1)?.films.length)
  const panel = await added(page, 90)
  let downloads = 0
  page.on('download', () => { downloads += 1 })
  await panel.getByRole('link', { name: 'Save as WebM' }).click()
  const row = page.getByRole('list', { name: 'Files being made' }).getByRole('listitem')
  await expect(row).toContainText(/long 90\.webm[1-9]\d*%/)
  expect(await films()).toBe(1)
  // A second press starts nothing more.
  await panel.getByRole('link', { name: 'Save as WebM' }).click()
  await expect(row).toHaveCount(1)
  await goTo(page, 'Library')
  await goTo(page, 'Video')
  await expect(row).toHaveCount(1)
  const answered = page.waitForResponse('**/videos/import/stop')
  await row.getByRole('button', { name: 'Cancel: long 90.webm' }).click()
  await answered
  await expect(row).toHaveCount(0)
  expect(await films()).toBe(0)
  await expect(page.getByRole('alert')).toHaveCount(0)
  expect(downloads).toBe(0)
})

test('[VIDEO-193] a GIF that could not be made is said, and the next one is saved', async ({ page }) => {
  const panel = await added(page, 2)
  await page.route('**/videos/made', (route) => route.fulfill({ status: 400, json: { error: 'The GIF could not be made.' } }), { times: 1 })
  await panel.getByRole('link', { name: 'Save as GIF' }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'long 2.gif: The GIF could not be made.' })).toBeVisible()
  const saving = page.waitForEvent('download')
  await panel.getByRole('link', { name: 'Save as GIF' }).click()
  const file = await saving
  expect(file.suggestedFilename()).toBe('long 2.gif')
  expect(readFileSync(await file.path()).subarray(0, 6).toString('latin1')).toBe('GIF89a')
  await expect(page.getByRole('list', { name: 'Files being made' })).toHaveCount(0)
})
