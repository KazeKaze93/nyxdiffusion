import { expect, test, type Page } from '@playwright/test'

import { current, goTo, notice, open, settled, sheets, zipOf } from './helpers'

// Add-ons, stage 3: a step of Adjust an add-on brings. Added through the page with its trust,
// shown in Adjust under From add-ons with its own settings, put on last in the preview and the
// Keep (the server hands it to the engine), and gone from Adjust once the add-on is off.
test.describe.configure({ mode: 'serial' })

const STEP = {
  name: 'posterise',
  label: 'Posterise',
  code: 'posterise.py',
  description: 'Fewer tones, as a print.',
  settings: { levels: { default: 0, min: 0, max: 16, label: 'Levels' }, mono: { default: false, label: 'Grey only' }, mode: { default: 'even', choices: ['even', 'soft'] } },
}
const CODE = [
  'import numpy as np',
  'def apply(image, settings, ctx):',
  "    if settings['mono']:",
  '        image = image.mean(axis=2, keepdims=True).repeat(3, axis=2)',
  "    levels = max(2, settings['levels'])",
  '    return np.round(np.clip(image, 0, 1) * (levels - 1)) / (levels - 1)',
  '',
].join('\n')
const ADDON = {
  'nyxdiffusion-addon.json': JSON.stringify({ id: 'poster-kit', name: 'Poster kit', version: '1.0', api: 1, permissions: ['code'] }),
  'adjust/posterise.json': JSON.stringify(STEP),
  'adjust/posterise.py': CODE,
}

const panel = (page: Page) => page.locator('aside')

test('a step of Adjust from an add-on: trusted, set, previewed, kept, off: left out, said, and reset', async ({ page, request }) => {
  const { settings } = await (await request.get('/nyxdiffusion/options')).json()
  const made = await request.post('/nyxdiffusion/sheet', {
    data: { request: { ...settings, prompt: 'a lighthouse on a rock', count: 1, width: 512, height: 512, cards: [], refs: [] } },
  })
  expect(made.ok()).toBe(true)
  await settled(request)
  const picture = (await sheets(request))[0].pictures[0]
  expect((await request.post('/nyxdiffusion/mark', { data: { id: picture.id, picked: true } })).ok()).toBe(true)

  await open(page)
  await goTo(page, 'Add-ons')
  await page.locator('input[type=file][accept^=".zip"]').setInputFiles({ name: 'poster.zip', mimeType: 'application/zip', buffer: zipOf(ADDON) })
  await expect(page.getByRole('region', { name: 'Check before installing' })).toContainText('1 step of Adjust')
  await expect(page.getByText(/runs its own code in the engine/).first()).toBeVisible()
  await page.getByRole('button', { name: 'Trust and install' }).click()
  await expect(notice(page)).toContainText('Added “Poster kit”')

  await page.evaluate(`sessionStorage.setItem('nyxdiffusion.begun', '1'); window.localStorage.setItem('nyxdiffusion.station', JSON.stringify({ station: 'fix', fixing: '${picture.id}' }))`)
  await page.reload()
  await expect(current(page)).toHaveText('Fix')
  await page.getByRole('group', { name: 'Tool of the Fix station' }).getByRole('button', { name: 'Adjust', exact: true }).click()
  const previews: number[] = []
  page.on('response', (got) => {
    if (got.url().includes('/nyxdiffusion/adjust/preview')) previews.push(got.status())
  })

  const section = panel(page).getByRole('button', { name: 'From add-ons', exact: true })
  await section.click()
  await expect(section).toHaveAttribute('aria-expanded', 'true')
  await expect(panel(page)).toContainText('Fewer tones, as a print. From the add-on “Poster kit”.')
  const levels = panel(page).getByRole('slider', { name: 'Levels', exact: true })
  await expect(levels).toHaveAttribute('aria-valuenow', '0')
  await levels.focus()
  for (let n = 0; n < 3; n += 1) await page.keyboard.press('ArrowRight')
  await expect(levels).toHaveAttribute('aria-valuenow', '3')
  await panel(page).getByRole('switch', { name: 'Grey only' }).click()
  await panel(page).getByRole('radio', { name: 'soft', exact: true }).click()
  await expect.poll(() => previews.length).toBeGreaterThan(0)
  await expect.poll(() => previews.every((status) => status === 200)).toBe(true)

  const kept = page.waitForRequest((sent) => sent.url().endsWith('/nyxdiffusion/adjust/keep'))
  const answer = page.waitForResponse((sent) => sent.url().endsWith('/nyxdiffusion/adjust/keep'))
  await page.locator('header').getByRole('button', { name: 'Keep', exact: true }).click()
  const sent = (await kept).postDataJSON()
  expect(sent.stack.steps).toEqual([{ op: 'addon:poster-kit:posterise', levels: 3, mono: true, mode: 'soft' }])
  const got = await answer
  expect(got.status()).toBe(200)
  // Grey only, three tones: every pixel of the kept version is black, mid grey or white.
  const version = (await got.json()).picture
  // Read in the page: the e2e code has no DOM types of its own.
  const tones: number[] = await page.evaluate(`(async () => {
    const bitmap = await createImageBitmap(await (await fetch('/nyxdiffusion/image/${version.id}/full')).blob())
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
    const context = canvas.getContext('2d')
    context.drawImage(bitmap, 0, 0)
    const data = context.getImageData(0, 0, bitmap.width, bitmap.height).data
    const seen = new Set()
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] !== data[i + 1] || data[i] !== data[i + 2]) return [-1]
      seen.add(data[i])
    }
    return [...seen].sort((a, b) => a - b)
  })()`)
  expect(tones.every((tone) => [0, 127, 128, 255].includes(tone))).toBe(true)

  // Off: no step of it in Adjust any more.
  expect((await request.post('/nyxdiffusion/addons/switch', { data: { id: 'poster-kit', on: false } })).ok()).toBe(true)
  expect((await (await request.get('/nyxdiffusion/options')).json()).adjustAddons).toEqual([])
  await page.reload()
  await page.getByRole('group', { name: 'Tool of the Fix station' }).getByRole('button', { name: 'Adjust', exact: true }).click()
  await expect(panel(page).getByRole('button', { name: 'Tone', exact: true })).toBeVisible()
  // The stack still holds its step: the section says it is left out, and has no settings of it.
  const left = panel(page).getByRole('button', { name: 'From add-ons', exact: true })
  if ((await left.getAttribute('aria-expanded')) !== 'true') await left.click()
  await expect(panel(page)).toContainText('Steps omitted because their add-ons aren\'t installed: 1.')
  await expect(panel(page).getByRole('slider', { name: 'Levels', exact: true })).toHaveCount(0)
  // Reset takes it out of the stack, and the section goes.
  await left.locator('xpath=ancestor::section[1]').getByRole('button', { name: 'Reset', exact: true }).click()
  await expect(left).toHaveCount(0)
  expect((await request.post('/nyxdiffusion/addons/remove', { data: { id: 'poster-kit' } })).ok()).toBe(true)
})
