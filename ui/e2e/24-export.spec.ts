import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect, test } from '@playwright/test'

import { goTo, open, settled, sheets } from './helpers'

// ROADMAP 6c, iteration 27: Export. From the library, the pictures shown as a zip: the settings
// asked about once, the choices kept for the next time, the preview at the size it will have;
// from the large view, one picture into a folder of this computer.
test.describe.configure({ mode: 'serial' })

const dialog = (page: import('@playwright/test').Page) => page.getByRole('dialog')

test('Export: the library shown as a zip, the choices kept, one picture into a folder', async ({ page, request }) => {
  // The size asked for outright: earlier tests change the saved defaults.
  const { settings } = await (await request.get('/nyxdiffusion/options')).json()
  const made = await request.post('/nyxdiffusion/sheet', {
    data: { request: { ...settings, prompt: 'an export lighthouse at dusk', count: 3, width: 512, height: 768, cards: [], refs: [] } },
  })
  expect(made.ok()).toBe(true)
  await settled(request)
  await page.addInitScript("window.localStorage.removeItem('nyxdiffusion.export')")
  await open(page)
  await goTo(page, 'Library')
  await page.getByRole('search', { name: 'Search the library' }).getByRole('textbox', { name: 'Words' }).fill('export lighthouse')
  await expect(page.locator('[data-found]')).toHaveCount(3)
  await page.getByRole('button', { name: 'Export the 3 shown…' }).click()
  await expect(dialog(page).getByRole('heading', { name: 'Export 3 pictures' })).toBeVisible()

  // Nothing goes out before the settings are kept or taken off.
  const go = dialog(page).getByRole('button', { name: 'Export 3' })
  await expect(go).toBeDisabled()
  await expect(dialog(page).getByRole('status')).toHaveText('Say whether the generation settings go with the pictures.')
  await expect(dialog(page).locator('[data-export-size]')).toHaveText('The first of them: 512 × 768 px')

  // JPEG; made smaller to a long side of 2048, a 768 picture is not made larger.
  await dialog(page).getByRole('radio', { name: 'JPEG' }).click()
  await expect(dialog(page).getByText('Quality')).toBeVisible()
  await dialog(page).getByRole('switch', { name: 'Smaller' }).click()
  await expect(dialog(page).getByText('2048 px')).toBeVisible()
  await expect(dialog(page).locator('[data-export-size]')).toHaveText('The first of them: 512 × 768 px')
  await dialog(page).getByRole('switch', { name: 'Smaller' }).click()

  // A text watermark, in the top left.
  await dialog(page).getByRole('radio', { name: 'Text' }).click()
  await dialog(page).getByRole('textbox', { name: 'Watermark text' }).fill('Nyx')
  await dialog(page).getByRole('radio', { name: 'Top left' }).click()
  await expect(dialog(page).getByRole('radio', { name: 'Top left' })).toHaveAttribute('aria-checked', 'true')
  await dialog(page).getByRole('textbox', { name: 'File names' }).fill('lighthouse-{n}')

  await dialog(page).getByRole('radio', { name: 'Take them off' }).click()
  await expect(go).toBeEnabled()
  const downloading = page.waitForEvent('download')
  await go.click()
  const download = await downloading
  expect(download.suggestedFilename()).toMatch(/^nyxdiffusion-\d{4}-\d\d-\d\d\.zip$/)
  await expect(dialog(page).getByRole('status')).toHaveText('3 files exported.')
  const zipped = readFileSync(await download.path())
  for (const name of ['lighthouse-1.jpg', 'lighthouse-2.jpg', 'lighthouse-3.jpg']) expect(zipped.includes(Buffer.from(name))).toBe(true)
  await page.keyboard.press('Escape')
  await expect(dialog(page)).toHaveCount(0)

  // The choices are kept; the settings question too.
  const kept = JSON.parse((await page.evaluate<string | null>("window.localStorage.getItem('nyxdiffusion.export')")) ?? '{}')
  expect(kept).toMatchObject({ format: 'jpeg', words: false, names: 'lighthouse-{n}', mark: { kind: 'text', text: 'Nyx', place: 'top-left' } })

  // From the large view: one picture, into a folder; the folder is not opened by the test.
  const folder = mkdtempSync(join(tmpdir(), 'nyxd-e2e-export-'))
  try {
    await page.locator('[data-found]').first().dblclick()
    // In the large view, Export is under ···.
    await page.getByRole('dialog', { name: 'Picture, large' }).getByRole('button', { name: 'More', exact: true }).click()
    await page.getByRole('button', { name: 'Export…' }).first().click()
    await expect(dialog(page).getByRole('heading', { name: 'Export the picture' })).toBeVisible()
    await expect(dialog(page).getByRole('radio', { name: 'Take them off' })).toHaveAttribute('aria-checked', 'true')
    await dialog(page).getByRole('radio', { name: 'PNG' }).click()
    await dialog(page).getByRole('radio', { name: 'None' }).first().click()
    await dialog(page).getByRole('radio', { name: 'Keep them' }).click()
    await dialog(page).getByRole('radio', { name: 'Into a folder' }).click()
    await dialog(page).getByRole('textbox', { name: 'Folder' }).fill(folder)
    await dialog(page).getByRole('button', { name: 'Export', exact: true }).click()
    await expect(dialog(page).getByRole('status')).toHaveText(`1 file written into ${folder}.`)
    await expect(dialog(page).getByRole('button', { name: 'Show the folder' })).toBeVisible()
    expect(readdirSync(folder)).toEqual(['lighthouse-1.png'])
    expect(readFileSync(join(folder, 'lighthouse-1.png')).includes(Buffer.from('parameters'))).toBe(true)
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }

  // The library's own files are not touched: still three pictures on the sheet.
  expect((await sheets(request))[0].pictures).toHaveLength(3)
})
