import { crc32 } from 'node:zlib'

import { expect, test, type Page } from '@playwright/test'

import { goTo, notice, open } from './helpers'

// Add-ons (handoff: REPORT_40 §6): a .zip of data is shown before it is added, its pack is on
// Compose while it is on and gone when it is off, and one with a script in it is refused.

/** A .zip, stored, of {name: text}. */
function zipOf(files: Record<string, string>) {
  const parts: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text, 'utf8')
    const fileName = Buffer.from(name, 'utf8')
    const crc = crc32(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(fileName.length, 26)
    parts.push(local, fileName, data)
    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50, 0)
    entry.writeUInt16LE(20, 4)
    entry.writeUInt16LE(20, 6)
    entry.writeUInt32LE(crc, 16)
    entry.writeUInt32LE(data.length, 20)
    entry.writeUInt32LE(data.length, 24)
    entry.writeUInt16LE(fileName.length, 28)
    entry.writeUInt32LE(offset, 42)
    central.push(entry, fileName)
    offset += local.length + fileName.length + data.length
  }
  const size = central.reduce((sum, part) => sum + part.length, 0)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(Object.keys(files).length, 8)
  end.writeUInt16LE(Object.keys(files).length, 10)
  end.writeUInt32LE(size, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...parts, ...central, end])
}

const ADDON = {
  'nyxdiffusion-addon.json': JSON.stringify({ id: 'quiet-places', name: 'Quiet places', version: '1.0', author: 'Tester', api: 1 }),
  'cards/quiet.csv': '"name","prompt","negative_prompt","description","category"\r\n"PLACE_Reading_room","reading room, tall shelves","","","PLACE"\r\n',
}

const pick = (page: Page, name: string, files: Record<string, string>) =>
  page.locator('input[type=file][accept^=".zip"]').setInputFiles({ name, mimeType: 'application/zip', buffer: zipOf(files) })
const packs = (page: Page) => page.getByRole('navigation', { name: 'Packs of cards' })

test('an add-on: shown first, added, on Compose while on, gone when off and deleted', async ({ page }) => {
  await open(page)
  await goTo(page, 'Add-ons')

  // One with a script in it is refused, and says which file.
  await pick(page, 'bad.zip', { ...ADDON, 'cards/run.py': 'print(1)' })
  await expect(page.getByText(/cards\/run\.py/)).toBeVisible()

  await pick(page, 'quiet.zip', ADDON)
  await expect(page.locator('aside')).toContainText('1 pack (1 card)')
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(notice(page)).toContainText('Added “Quiet places”')
  const card = page.getByRole('article', { name: 'Quiet places' })
  await expect(card.getByRole('switch')).toHaveAttribute('data-state', 'checked')

  await goTo(page, 'Compose')
  await expect(packs(page).getByRole('button', { name: /^quiet-places\/quiet \d+$/ })).toBeVisible()

  await goTo(page, 'Add-ons')
  await card.getByRole('switch').click()
  await expect(card.getByRole('switch')).toHaveAttribute('data-state', 'unchecked')
  await goTo(page, 'Compose')
  await expect(packs(page).getByRole('button', { name: /^quiet-places\// })).toHaveCount(0)

  await goTo(page, 'Add-ons')
  await card.getByRole('button', { name: 'Delete', exact: true }).click()
  await card.getByRole('button', { name: 'Delete for good' }).click()
  await expect(page.getByText(/^No add-ons yet/)).toBeVisible()
})
