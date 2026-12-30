import { expect, test, type Page } from '@playwright/test'

import { current, goTo, notice, open, settled, sheets, zipOf } from './helpers'

// Add-ons, stage 4: a tool of Fix an add-on brings. Added through the page with its trust, it
// stands in Fix's palette under From add-ons; a spot painted and words written, the engine runs
// its code (the fake host's repaint for its model pass); its variants are kept as Repaint's are;
// with the add-on off it is gone from the palette.
test.describe.configure({ mode: 'serial' })

const TOOL = {
  name: 'ink-wash',
  label: 'Ink wash',
  code: 'ink.py',
  description: 'Greys a spot, then lets the model draw it.',
  icon: 'brush',
  mask: true,
  words: true,
  model: true,
  settings: { strength: { default: 0.5, min: 0.1, max: 1, label: 'Strength' }, grey: { default: true, label: 'Grey the spot' } },
}
const CODE = [
  'import numpy as np',
  'def run(image, mask, settings, ctx):',
  "    if settings['grey']:",
  '        image[mask] = image[mask].mean(axis=1, keepdims=True)',
  "    if ctx['words']:",
  "        image = ctx['repaint'](image, mask, ctx['words'], settings['strength'])",
  '    return image',
  '',
].join('\n')
const ADDON = {
  'nyxdiffusion-addon.json': JSON.stringify({ id: 'ink-kit', name: 'Ink kit', version: '1.0', api: 1, permissions: ['code'] }),
  'fix/ink-wash.json': JSON.stringify(TOOL),
  'fix/ink.py': CODE,
}

const panel = (page: Page) => page.locator('aside')
const palette = (page: Page) => page.getByRole('group', { name: 'Tool of the Fix station' })

test('a tool of Fix from an add-on: trusted, in the palette, run on a spot, kept, gone when off', async ({ page, request }) => {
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
  await page.locator('input[type=file][accept^=".zip"]').setInputFiles({ name: 'ink.zip', mimeType: 'application/zip', buffer: zipOf(ADDON) })
  await expect(page.getByRole('region', { name: 'Check before installing' })).toContainText('1 Fix tool')
  await page.getByRole('button', { name: 'Trust and install' }).click()
  await expect(notice(page)).toContainText('Added “Ink kit”')

  await page.evaluate(`sessionStorage.setItem('nyxdiffusion.begun', '1'); window.localStorage.setItem('nyxdiffusion.station', JSON.stringify({ station: 'fix', fixing: '${picture.id}' }))`)
  await page.reload()
  await expect(current(page)).toHaveText('Fix')
  await expect(palette(page)).toContainText('From add-ons')
  await palette(page).getByRole('button', { name: 'Ink wash', exact: true }).click()
  await expect(page.locator('header').getByTitle('Greys a spot, then lets the model draw it.')).toHaveText('Ink wash')
  await expect(panel(page)).toContainText('Greys a spot, then lets the model draw it. From the add-on “Ink kit”.')

  // Nothing painted yet: it cannot run.
  const make = panel(page).getByRole('button', { name: /^Ink wash · 1 variant$/ })
  await expect(make).toBeDisabled()
  await expect(panel(page)).toContainText('Paint over the spot first.')
  const picture$ = page.getByLabel('The picture', { exact: true })
  const box = (await picture$.boundingBox())!
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.3)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.5, { steps: 6 })
  await page.mouse.up()
  await expect(make).toBeEnabled()
  await panel(page).getByLabel('Prompt', { exact: true }).fill('a calm sea')
  await panel(page).getByRole('switch', { name: 'Grey the spot' }).click()
  const strength = panel(page).getByRole('slider', { name: 'Strength', exact: true })
  await strength.focus()
  await page.keyboard.press('End')
  await panel(page).getByRole('button', { name: 'Variants: more' }).click()

  const asked = page.waitForRequest((sent) => sent.url().endsWith('/nyxdiffusion/fix/addon'))
  await panel(page).getByRole('button', { name: /^Ink wash · 2 variants$/ }).click()
  const sent = (await asked).postDataJSON()
  expect(sent.tool).toBe('addon:ink-kit:ink-wash')
  expect(sent.settings).toEqual({ strength: 1, grey: false })
  expect(sent.words).toBe('a calm sea')
  expect(sent.count).toBe(2)
  expect(sent.strokes.length).toBe(1)
  await expect(page.getByRole('button', { name: 'Variant 2', exact: true })).toBeVisible({ timeout: 30_000 })

  await page.locator('header').getByRole('button', { name: 'Keep', exact: true }).click()
  await expect(notice(page)).toContainText('Kept')
  const versions = await (await request.get(`/nyxdiffusion/picture/versions?id=${picture.id}`)).json()
  expect(versions.versions.some((version: { tool: string }) => version.tool === 'addon_tool')).toBe(true)

  // Off: no tool of it in the palette; Fix opens another tool.
  expect((await request.post('/nyxdiffusion/addons/switch', { data: { id: 'ink-kit', on: false } })).ok()).toBe(true)
  await page.reload()
  await expect(current(page)).toHaveText('Fix')
  await expect(palette(page).getByRole('button', { name: 'Ink wash', exact: true })).toHaveCount(0)
  await expect(palette(page)).not.toContainText('From add-ons')
  expect((await request.post('/nyxdiffusion/addons/remove', { data: { id: 'ink-kit' } })).ok()).toBe(true)
})
