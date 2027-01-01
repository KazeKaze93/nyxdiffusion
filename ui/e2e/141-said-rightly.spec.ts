import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect, test } from '@playwright/test'

import { goTo, makeSheet, notice, open, sheets } from './helpers'

// What the page says is what happened: a question before work is lost, a notice said once, a Cancel that came too late.

test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

test('[UI-130] another language with unsaved work is asked about first, and staying keeps the language', async ({ page }) => {
  await makeSheet(page.request, 'a mill', 1)
  const [sheet] = await sheets(page.request)
  const [{ id }] = sheet.pictures
  expect((await page.request.post('/nyxdiffusion/mark', { data: { id, picked: true } })).ok()).toBe(true)
  await page.addInitScript((fixing) => {
    if (sessionStorage.getItem('nyxdiffusion.begun')) return
    sessionStorage.setItem('nyxdiffusion.begun', '1')
    localStorage.setItem('nyxdiffusion.station', JSON.stringify({ station: 'fix', fixing }))
  }, id)
  let browserAsked = 0
  page.on('dialog', (dialog) => {
    browserAsked += 1
    void dialog.accept()
  })
  await open(page)
  await page.getByRole('group', { name: 'Tool of the Fix station' }).getByRole('button', { name: 'Inpaint', exact: true }).click()
  await page.getByRole('radio', { name: 'Brush', exact: true }).click()
  const image = (await page.locator('[data-canvas] img').first().boundingBox())!
  await page.mouse.move(image.x + image.width * 0.3, image.y + image.height * 0.5)
  await page.mouse.down()
  await page.mouse.move(image.x + image.width * 0.6, image.y + image.height * 0.5, { steps: 5 })
  await page.mouse.up()
  await goTo(page, 'Settings')
  const menu = page.getByRole('radiogroup', { name: 'Language' })
  const asks = page.getByRole('alertdialog', { name: 'Change the language?' })
  await menu.getByRole('radio', { name: 'Русский' }).click()
  await expect(asks).toContainText('Inpaint has unsaved strokes. The page opens anew in the other language, and what is unsaved is lost.')
  await asks.getByRole('button', { name: 'Cancel' }).click()
  await expect(asks).toHaveCount(0)
  await expect(menu.getByRole('radio', { name: 'English' })).toBeChecked()
  expect(await page.evaluate(() => localStorage.getItem('nyxdiffusion.language'))).not.toBe('ru')
  await menu.getByRole('radio', { name: 'Русский' }).click()
  await asks.getByRole('button', { name: 'Change the language' }).click()
  await expect(page.locator('html')).toHaveAttribute('lang', 'ru')
  expect(browserAsked).toBe(0)
  await page.evaluate(() => localStorage.setItem('nyxdiffusion.language', 'en'))
})

test('[SHELL-040] an add-on left out of the start is told of once for each start of the engine, beside what the session lacks', async ({ page }) => {
  let start = 'one'
  await page.route('**/nyxdiffusion/options', async (route) => route.fulfill({ json: { ...(await (await route.fetch()).json()), stoppedAddons: ['Calm things'], startedAs: start } }))
  await page.addInitScript(() => {
    localStorage.setItem('nyxdiffusion.session', JSON.stringify({ prompt: 'a mill', negative: '', model: 'gone_away.safetensors', cards: [], refs: [], controls: [] }))
  })
  const said = 'The add-on “Calm things” kept the program from starting and was switched off.'
  await open(page)
  await expect(notice(page)).toContainText(said)
  await expect(notice(page)).toContainText('No longer here: gone_away.safetensors.')
  // What the session lacks is said once too, and not at each opening of the page.
  await page.reload()
  await expect(page.getByLabel('Prompt', { exact: true }).first()).toHaveValue('a mill')
  await page.waitForTimeout(500)
  await expect(page.getByText('No longer here')).toHaveCount(0)
  await expect(page.getByText(said)).toHaveCount(0)
  start = 'two'
  await page.reload()
  await expect(notice(page)).toContainText(said)
})

test('[VIDEO-192] Cancel as an added video has come in: it says that the video is there', async ({ page }) => {
  const ffmpeg = [join('..', 'app', 'ffmpeg', 'bin', 'ffmpeg.exe'), join('..', 'app', 'ffmpeg', 'bin', 'ffmpeg')].find(existsSync)!
  const path = join(mkdtempSync(join(tmpdir(), 'nyxd-late-')), 'own.mp4')
  execFileSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=s=160x90:r=10:d=1', '-c:v', 'libopenh264', '-pix_fmt', 'yuv420p', path])
  let release = () => {}
  const held = new Promise<void>((resolve) => { release = resolve })
  let isIn = () => {}
  const there = new Promise<void>((resolve) => { isIn = resolve })
  await page.route('**/videos/import?name=late*', async (route) => {
    const answer = await route.fetch()
    isIn()
    await held
    await route.fulfill({ response: answer }).catch(() => undefined)
  })
  await open(page)
  await goTo(page, 'Video')
  await page.getByLabel('A video file').first().setInputFiles({ name: 'late.mp4', mimeType: 'video/mp4', buffer: readFileSync(path) })
  await there
  const stopped = page.waitForResponse('**/videos/import/stop')
  await page.getByRole('list', { name: 'Videos being added' }).getByRole('button', { name: 'Cancel: late.mp4' }).click()
  expect(await (await stopped).json()).toEqual({ late: true })
  release()
  await expect(notice(page)).toContainText('It was among the videos before it could be cancelled: late.mp4.')
  await expect(page.locator('[data-film]').filter({ hasText: 'late.mp4' })).toHaveCount(1)
})
