import { expect, test, type Page } from '@playwright/test'

import { choose, goTo, notice, open, zipOf } from './helpers'

// Add-ons (handoff: REPORT_40 §6): a .zip of data is shown before it is added, its pack is on
// Compose while it is on and gone when it is off, and one with a script in it is refused.

const ADDON = {
  'nyxdiffusion-addon.json': JSON.stringify({ id: 'quiet-places', name: 'Quiet places', version: '1.0', author: 'Tester', api: 1 }),
  'cards/quiet.csv': '"name","prompt","negative_prompt","description","category"\r\n"PLACE_Reading_room","reading room, tall shelves","","","PLACE"\r\n',
}

const pick = (page: Page, name: string, files: Record<string, string>) =>
  page.locator('input[type=file][accept^=".zip"]').setInputFiles({ name, mimeType: 'application/zip', buffer: zipOf(files) })
const packs = (page: Page) => page.getByRole('navigation', { name: 'Style packs' })

test('an add-on: shown first, added, on Compose while on, gone when off and deleted', async ({ page }) => {
  await open(page)
  await goTo(page, 'Add-ons')

  // One with a script in it is refused, and says which file.
  await pick(page, 'bad.zip', { ...ADDON, 'cards/run.py': 'print(1)' })
  await expect(page.getByText(/cards\/run\.py/)).toBeVisible()

  await pick(page, 'quiet.zip', ADDON)
  const check = page.getByRole('region', { name: 'Check before installing' })
  await expect(check).toContainText('1 pack (1 style)')
  await expect(check).not.toContainText('Tools')
  await check.getByRole('button', { name: 'Install', exact: true }).click()
  await expect(notice(page)).toContainText('Added “Quiet places”')
  const card = page.getByRole('article', { name: 'Quiet places' })
  await expect(card.getByRole('switch')).toHaveAttribute('data-state', 'checked')

  await goTo(page, 'Generate')
  // Its pack is one of the packs to choose, called by its file.
  const pack = packs(page).getByRole('combobox', { name: 'Style pack' })
  await choose(page, pack, /^Quiet/)
  await expect(pack).toHaveText('Quiet')

  await goTo(page, 'Add-ons')
  await card.getByRole('switch').click()
  await expect(card.getByRole('switch')).toHaveAttribute('data-state', 'unchecked')
  await goTo(page, 'Generate')
  // The pack went with its add-on: all packs again.
  await expect(pack).toHaveText('All packs')

  await goTo(page, 'Add-ons')
  await expect(page.getByText('1 installed, 0 on')).toBeVisible()
  await card.getByRole('button', { name: 'More for Quiet places' }).click()
  await page.getByRole('menuitem', { name: 'Delete', exact: true }).click()
  await card.getByRole('button', { name: 'Delete permanently' }).click()
  await expect(page.getByText(/^No add-ons yet/)).toBeVisible()
})

test('an archive let go on the page is checked first; its tools stand apart from its resources; an update says so', async ({ page }) => {
  await open(page)
  await goTo(page, 'Add-ons')
  await expect(page.getByRole('link', { name: 'How to make an add-on' })).toHaveAttribute('href', /docs\/ADDONS\.md$/)
  const drop = async (files: Record<string, string>) => {
    const bytes = [...zipOf(files)]
    const data = await page.evaluateHandle(`(() => { const data = new DataTransfer(); data.items.add(new File([new Uint8Array(${JSON.stringify(bytes)})], 'kit.zip', { type: 'application/zip' })); return data })()`)
    await page.getByRole('main').dispatchEvent('dragover', { dataTransfer: data })
    await page.getByRole('main').dispatchEvent('drop', { dataTransfer: data })
  }
  const kit = (version: string) => ({
    ...ADDON,
    'nyxdiffusion-addon.json': JSON.stringify({ id: 'mixed-kit', name: 'Mixed kit', version, api: 1, permissions: ['code'] }),
    'adjust/plain.json': JSON.stringify({ name: 'plain', label: 'Plain', code: 'plain.py', settings: { level: { default: 0, min: 0, max: 1 } } }),
    'adjust/plain.py': 'def apply(image, settings, ctx):\n    return image\n',
  })
  await drop(kit('1.0'))
  const check = page.getByRole('region', { name: 'Check before installing' })
  await expect(check.locator('dt')).toHaveText(['Resources', 'Tools'])
  await expect(check.locator('dd')).toHaveText(['1 pack (1 style)', '1 step of Adjust'])
  await expect(check.getByRole('note')).toContainText('It runs its own code in the engine')
  // Nothing of the drop is left over the page, and Cancel adds nothing.
  await expect.poll(() => page.evaluate('document.body.innerText.includes("Drop")')).toBe(false)
  await check.getByRole('button', { name: 'Cancel' }).click()
  await expect(page.getByRole('article')).toHaveCount(0)

  await drop(kit('1.0'))
  await check.getByRole('button', { name: 'Trust and install' }).click()
  const row = page.getByRole('article', { name: 'Mixed kit' })
  await expect(row).toContainText('Runs its own code in the engine')
  await drop(kit('1.1'))
  await expect(check).toContainText('1.0 → 1.1')
  await check.getByRole('button', { name: 'Cancel' }).click()
  await row.getByRole('button', { name: 'More for Mixed kit' }).click()
  await page.getByRole('menuitem', { name: 'Delete', exact: true }).click()
  await row.getByRole('button', { name: 'Keep' }).click()
  await expect(row).toBeVisible()
  await row.getByRole('button', { name: 'More for Mixed kit' }).click()
  await page.getByRole('menuitem', { name: 'Delete', exact: true }).click()
  await row.getByRole('button', { name: 'Delete permanently' }).click()
  await expect(page.getByRole('article')).toHaveCount(0)
})

test('[ADDON-001] the list is rows with columns, one under another in a small window; trust is asked under its row', async ({ page }) => {
  const one = (id: string, name: string, more: object) => ({ id, name, version: '1.4', author: 'author_e', url: '', license: 'MIT', description: 'Contrast grows to the last steps.', contents: { sampling: 1 }, code: false, trusted: false, on: false, cover: false, problem: '', failed: '', ...more })
  const list = [one('film', 'Film colours', { contents: { packs: 1, cards: 48, luts: 12 }, on: true }), one('contrast', 'Exact contrast', { code: true })]
  await page.route(/nyxdiffusion\/addons(\?.*)?$/, (route) => (route.request().method() === 'GET' ? route.fulfill({ json: { addons: list } }) : route.fallback()))
  await page.route(/nyxdiffusion\/addons\/switch/, (route) => {
    const asked = route.request().postDataJSON() as { trust?: boolean }
    return asked.trust ? route.fulfill({ json: { addons: [list[0], { ...list[1], on: true }] } }) : route.fulfill({ status: 400, json: { error: 'Trust it first', trust: true } })
  })
  await open(page)
  await goTo(page, 'Add-ons')
  const row = page.getByRole('article', { name: 'Exact contrast' })
  const holds = async (name: string, text: string) => (await page.getByRole('article', { name }).getByText(text).boundingBox())!
  // The same column in every row.
  expect((await holds('Film colours', '12 LUTs')).x).toBeCloseTo((await holds('Exact contrast', '1 sampling option')).x, 0)
  expect((await holds('Film colours', '12 LUTs')).x).toBeGreaterThan((await holds('Film colours', 'Film colours')).x + 200)
  await row.getByRole('switch').click()
  const asks = row.getByRole('note')
  await expect(asks).toContainText('It runs its own code in the engine')
  expect((await asks.boundingBox())!.y).toBeGreaterThan((await row.getByRole('switch').boundingBox())!.y)
  await asks.getByRole('button', { name: 'Cancel' }).click()
  await expect(asks).toHaveCount(0)
  await expect(row.getByRole('switch')).not.toBeChecked()
  await row.getByRole('switch').click()
  await asks.getByRole('button', { name: 'Trust and switch on' }).click()
  await expect(row.getByRole('switch')).toBeChecked()
  await expect(asks).toHaveCount(0)
  await page.setViewportSize({ width: 1000, height: 700 })
  expect((await holds('Film colours', '12 LUTs')).x).toBeCloseTo((await holds('Film colours', 'Contrast grows')).x, 0)
  expect(await page.evaluate('document.documentElement.scrollWidth <= innerWidth')).toBe(true)
})

test('[ADDON-016] before code is trusted it is said that it can read the saved keys; a station alone is not said to run in the engine', async ({ page }) => {
  await open(page)
  await goTo(page, 'Add-ons')
  const check = page.getByRole('region', { name: 'Check before installing' })
  const manifest = (id: string) => JSON.stringify({ id, name: 'Kit', version: '1.0', api: 1, permissions: ['code'] })
  await pick(page, 'step.zip', {
    'nyxdiffusion-addon.json': manifest('step-kit'),
    'adjust/plain.json': JSON.stringify({ name: 'plain', code: 'plain.py' }),
    'adjust/plain.py': 'def apply(image, settings, ctx):\n    return image\n',
  })
  await expect(check.getByRole('note')).toContainText('it can read and change your files, read the saved keys of Civitai and Hugging Face, and use the network')
  await check.getByRole('button', { name: 'Cancel' }).click()
  await pick(page, 'station.zip', {
    'nyxdiffusion-addon.json': manifest('station-kit'),
    'stations/board.json': JSON.stringify({ name: 'board' }),
    'stations/board/index.html': '<!doctype html>',
  })
  await expect(check.getByRole('note')).toContainText('shown in a closed frame')
  await expect(check.getByRole('note')).not.toContainText('engine')
  await check.getByRole('button', { name: 'Cancel' }).click()
  await expect(check).toHaveCount(0)
})

const broken = (id: string, name: string, more: Record<string, string>, code: string) => ({
  'nyxdiffusion-addon.json': JSON.stringify({ id, name, version: '1.0', api: 1, permissions: ['code'], ...more }),
  'adjust/plain.json': JSON.stringify({ name: 'plain', code: 'plain.py' }),
  'adjust/plain.py': code,
})

test('[ADDON-017] an add-on whose code does not load is said to be not working, not to be on', async ({ page }) => {
  await open(page)
  await goTo(page, 'Add-ons')
  await pick(page, 'broken.zip', broken('broken-kit', 'Broken kit', {}, 'def apply(image, settings, ctx:\n'))
  await page.getByRole('region', { name: 'Check before installing' }).getByRole('button', { name: 'Trust and install' }).click()
  const row = page.getByRole('article', { name: 'Broken kit' })
  await expect(row).toContainText('Not working. Its code adjust/plain.py could not be loaded')
  await expect(page.getByText('“Broken kit” is not working. The reason is in its row.')).toBeVisible()
  await expect(page.getByText('Added “Broken kit”: it is on.')).toHaveCount(0)
  // Switched off and on again, it is said again.
  await row.getByRole('switch').click()
  await expect(row.getByText('Not working.')).toHaveCount(0)
  await expect(page.getByText('“Broken kit” is not working. The reason is in its row.')).toHaveCount(0)
  await row.getByRole('switch').click()
  await expect(page.getByText('“Broken kit” is not working. The reason is in its row.')).toBeVisible()
  await page.request.post('/nyxdiffusion/addons/remove', { data: { id: 'broken-kit' } })
})

test('[ADDON-018] an add-on that takes the place of another author’s, or of a newer one, says so before', async ({ page }) => {
  const fine = 'def apply(image, settings, ctx):\n    return image\n'
  await open(page)
  await goTo(page, 'Add-ons')
  const check = page.getByRole('region', { name: 'Check before installing' })
  await pick(page, 'first.zip', broken('same-id', 'Soft light', { author: 'Alice', version: '1.10' }, fine))
  await expect(check.getByRole('alert')).toHaveCount(0)
  await check.getByRole('button', { name: 'Trust and install' }).click()
  await expect(page.getByRole('article', { name: 'Soft light' })).toBeVisible()
  // The next version by the same author: nothing to warn of.
  await pick(page, 'next.zip', broken('same-id', 'Soft light', { author: 'alice', version: '1.11' }, fine))
  await expect(check).toContainText('1.10 → 1.11')
  await expect(check.getByRole('alert')).toHaveCount(0)
  await check.getByRole('button', { name: 'Cancel' }).click()
  await pick(page, 'other.zip', broken('same-id', 'Hard light', { author: 'Mallory', version: '1.9' }, fine))
  await expect(check.getByRole('alert')).toHaveText([
    'It takes the place of “Soft light”, which has the same ID and another author: Alice there, Mallory here. Go on only if you expected that.',
    'It is older than the one installed: 1.9 here, 1.10 there.',
  ])
  await check.getByRole('button', { name: 'Cancel' }).click()
  await expect(page.getByRole('article', { name: 'Soft light' })).toBeVisible()
  await page.request.post('/nyxdiffusion/addons/remove', { data: { id: 'same-id' } })
})

test('[ADDON-029] an update keeps an add-on off and says so; one that does not load leaves the version before it; a choice not written shows what is so', async ({ page }) => {
  const fine = 'def apply(image, settings, ctx):\n    return image\n'
  await open(page)
  await goTo(page, 'Add-ons')
  const check = page.getByRole('region', { name: 'Check before installing' })
  const row = page.getByRole('article', { name: 'Kept light' })
  const give = async (version: string, code = fine) => {
    await pick(page, 'kit.zip', broken('kept-light', 'Kept light', { version }, code))
    await check.getByRole('button', { name: 'Trust and install' }).click()
    await expect(check).toHaveCount(0)
  }
  await give('1.0')
  await expect(notice(page)).toContainText('Added “Kept light”: it is on.')
  await give('1.1')
  await expect(notice(page)).toContainText('Updated “Kept light” to 1.1. The version before it is in the Recycle Bin.')
  // The new one has no apply: 1.1 is there as it was, on and trusted, and the reason is said.
  await give('1.2', 'def other():\n    pass\n')
  await expect(page.getByText(/^Version 1\.2 of “Kept light” does not work here \(.*adjust\/plain\.py.*\), so version 1\.1 is back as it was\./)).toBeVisible()
  await expect(row).toContainText('1.1')
  await expect(row.getByRole('switch')).toBeChecked()
  await row.getByRole('switch').click()
  await expect(row.getByRole('switch')).not.toBeChecked()
  await give('1.3')
  await expect(notice(page)).toContainText('Updated “Kept light” to 1.3. It is still off.')
  await expect(row.getByRole('switch')).not.toBeChecked()
  // What is so is read anew where the choice was refused: here it was switched on elsewhere meanwhile.
  await page.request.post('/nyxdiffusion/addons/switch', { data: { id: 'kept-light', on: true } })
  await page.route(/nyxdiffusion\/addons\/switch/, (route) => route.fulfill({ status: 400, json: { error: 'The choice could not be saved.' } }))
  await row.getByRole('switch').click()
  await expect(page.getByText('The choice could not be saved.')).toBeVisible()
  await expect(row.getByRole('switch')).toBeChecked()
  await page.request.post('/nyxdiffusion/addons/remove', { data: { id: 'kept-light' } })
})
