import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect, test } from '@playwright/test'

import { goTo, inApp, open, settled, sheets } from './helpers'

// Export. From the library, the pictures shown as a zip: the settings
// asked about once, the choices kept for the next time, the preview at the size it will have;
// in the app's window each picture a file, where the settings say.
test.describe.configure({ mode: 'serial' })

const dialog = (page: import('@playwright/test').Page) => page.getByRole('dialog')

test('Export: the library shown as a zip, the choices kept; separate files go where the settings say', async ({ page, request }) => {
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
  await page.getByRole('search', { name: 'Search the library' }).getByRole('textbox', { name: 'Prompt' }).fill('export lighthouse')
  await expect(page.locator('[data-found]')).toHaveCount(3)
  await page.getByRole('button', { name: 'Export all found (3)' }).click()
  await expect(dialog(page).getByRole('heading', { name: 'Export 3 pictures' })).toBeVisible()

  // Nothing goes out before the settings are kept or taken off.
  const go = dialog(page).getByRole('button', { name: 'Export 3' })
  await expect(go).toBeDisabled()
  await expect(dialog(page).getByRole('status')).toHaveText('Say whether the generation settings go with the pictures.')
  await expect(dialog(page).locator('[data-export-size]')).toHaveText('1 of 3 · 512 × 768 px')

  // JPEG; made smaller to a long side of 2048, a 768 picture is not made larger.
  await dialog(page).getByRole('radio', { name: 'JPEG' }).click()
  await expect(dialog(page).getByText('Quality')).toBeVisible()
  await dialog(page).getByRole('switch', { name: 'Smaller' }).click()
  await expect(dialog(page).getByText('2048 px')).toBeVisible()
  await expect(dialog(page).locator('[data-export-size]')).toHaveText('1 of 3 · 512 × 768 px')
  await dialog(page).getByRole('switch', { name: 'Smaller' }).click()

  // A text watermark, in the top left.
  await dialog(page).getByRole('radio', { name: 'Text' }).click()
  await dialog(page).getByRole('textbox', { name: 'Watermark text' }).fill('Nyx')
  await dialog(page).getByRole('radio', { name: 'Top left' }).click()
  await expect(dialog(page).getByRole('radio', { name: 'Top left' })).toHaveAttribute('aria-checked', 'true')
  await dialog(page).getByRole('textbox', { name: 'File names' }).fill('lighthouse-{n}')

  await dialog(page).getByRole('radio', { name: 'Remove them' }).click()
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

  // In the app's window: where it goes is said, not chosen. Several can be separate files, written
  // where Settings says exports go; choices kept with a folder of their own mean that now.
  const folder = mkdtempSync(join(tmpdir(), 'nyxd-e2e-export-'))
  try {
    await page.evaluate(() => {
      const kept = JSON.parse(window.localStorage.getItem('nyxdiffusion.export') ?? '{}')
      delete kept.many
      window.localStorage.setItem('nyxdiffusion.export', JSON.stringify({ ...kept, to: 'folder', folder: 'D:/an/old/choice' }))
    })
    await inApp(page, null, { save_place: { folder, lost: null } })
    await page.getByRole('button', { name: 'Export all found (3)' }).click()
    await expect(dialog(page).getByRole('radio', { name: 'Separate files' })).toHaveAttribute('aria-checked', 'true')
    await expect(dialog(page).locator('[data-export-place]')).toHaveText(`Saved to ${folder}`)
    await expect(dialog(page).getByRole('button', { name: 'Choose folder…' })).toHaveCount(0)
    await go.click()
    await expect(dialog(page).getByRole('status')).toHaveText(`3 files written into ${folder}.`)
    await expect(dialog(page).getByRole('button', { name: 'Show the folder' })).toBeVisible()
    expect(readdirSync(folder)).toEqual(['lighthouse-1.jpg', 'lighthouse-2.jpg', 'lighthouse-3.jpg'])
    await page.keyboard.press('Escape')

    // One picture is one file: nothing to choose, and the window saves it.
    await page.locator('[data-found]').first().dblclick()
    await page.getByRole('dialog', { name: 'Picture, large' }).getByRole('button', { name: 'Export…' }).click()
    await expect(dialog(page).getByRole('heading', { name: 'Export the picture' })).toBeVisible()
    await expect(dialog(page).getByRole('radio', { name: 'Separate files' })).toHaveCount(0)
    await expect(dialog(page).getByRole('radio', { name: 'Remove them' })).toHaveAttribute('aria-checked', 'true')
    await dialog(page).getByRole('radio', { name: 'PNG' }).click()
    await dialog(page).getByRole('radio', { name: 'None' }).first().click()
    await dialog(page).getByRole('radio', { name: 'Keep the prompt and settings' }).click()
    const saving = page.waitForEvent('download')
    await dialog(page).getByRole('button', { name: 'Export', exact: true }).click()
    const saved = await saving
    expect(saved.suggestedFilename()).toBe('lighthouse-1.png')
    expect(readFileSync(await saved.path()).includes(Buffer.from('parameters'))).toBe(true)
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }

  // The library's own files are not touched: still three pictures on the sheet.
  expect((await sheets(request))[0].pictures).toHaveLength(3)
})

test('[EXPORT-009] a watermark in letters its font has none for takes a font that has them, or says so', async ({ page }) => {
  await page.addInitScript("window.localStorage.removeItem('nyxdiffusion.export')")
  await open(page)
  await goTo(page, 'Library')
  await page.getByRole('search', { name: 'Search the library' }).getByRole('textbox', { name: 'Prompt' }).fill('export lighthouse')
  await page.getByRole('button', { name: /^Export all found/ }).click()
  await dialog(page).getByRole('radio', { name: 'Text' }).click()
  const text = dialog(page).getByRole('textbox', { name: 'Watermark text' })
  const font = dialog(page).getByRole('combobox', { name: 'Font' })
  await text.fill('Nyx')
  await expect(font).toContainText('Bangers')
  await text.fill('Ночь')
  await expect(dialog(page).getByText(/^Bangers has no characters for “Ночь”\. .+ is used instead\.$/)).toBeVisible()
  await expect(font).not.toContainText('Bangers')
  // Letters no font has: a rare script.
  await text.fill('𒀀')
  await expect(dialog(page).getByText(/has no characters for “𒀀”\. They will appear as empty boxes\.$/)).toBeVisible()
})
