import { expect, test, type Page } from '@playwright/test'

import { chooseFolder, goTo, inApp, open } from './helpers'

// What a WebUI has, brought over: the page's side. The files themselves: tests/test_transfer_rust.py.

const WEBUI = 'D:\\webui\\forge'
const look = (more: object = {}) => ({
  folder: WEBUI,
  packs: { all: 3, new: 2, other: ['styles_a.csv'] },
  previews: { all: 40, new: 40 },
  presets: { all: 0, new: 0 },
  oldPresets: { all: 1, new: 1, names: ['Night walk'] },
  favourites: { all: 5, new: 0 },
  models: { all: 7, new: 7, folders: [`${WEBUI}\\models\\Lora`] },
  settings: { sampler: 'Euler', scheduler: 'A schedule nobody has', steps: 31, cfg: 5.5, width: 640, height: 960 },
  ...more,
})

const section = async (page: Page, fresh = true) => {
  if (fresh) await open(page)
  await goTo(page, 'Settings')
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Transfer from WebUI' }).click()
}
const row = (page: Page, part: string) => page.locator(`main [data-transfer="${part}"]`)

test('[MOVE-001] what is new is brought over, what is here is not offered, a second time finds nothing', async ({ page }) => {
  let done = false
  let connected: string[] = []
  const asked: unknown[] = []
  await page.route('**/nyxdiffusion/transfer', (route) => route.fulfill({ json: { found: [WEBUI], connected } }))
  await page.route('**/nyxdiffusion/transfer/look', (route) => route.fulfill({ json: done ? look({ packs: { all: 3, new: 0, other: [] }, models: { all: 7, new: 0, folders: [] } }) : look() }))
  await page.route('**/nyxdiffusion/transfer/take', (route) => {
    asked.push(route.request().postDataJSON())
    done = true
    connected = [WEBUI]
    return route.fulfill({ json: { packs: 2, models: 7, leftOut: 1 } })
  })
  await page.route('**/nyxdiffusion/transfer/disconnect', (route) => {
    asked.push(route.request().postDataJSON())
    connected = []
    return route.fulfill({ json: {} })
  })
  await section(page)
  // The only one found is looked into at once; nothing is brought over by that.
  await expect(row(page, 'packs')).toContainText('2 new of 3')
  await expect(row(page, 'packs')).toContainText('styles_a.csv')
  await expect(row(page, 'presets')).toContainText('none there')
  await expect(row(page, 'presets').getByRole('checkbox')).toBeDisabled()
  await expect(row(page, 'favourites')).toContainText('all 5 are here')
  // What was deleted there is offered by its name, and comes only when asked for.
  await expect(row(page, 'oldPresets')).toContainText('Night walk')
  await expect(row(page, 'oldPresets').getByRole('checkbox')).not.toBeChecked()
  expect(asked).toEqual([])
  await row(page, 'previews').getByRole('checkbox').click()
  await page.getByRole('button', { name: 'Bring over' }).click()
  await expect(page.locator('main').getByRole('status')).toHaveText('Brought over: styles: 2, models: 7. Left out: 1 style that no pack here holds.')
  expect(asked).toEqual([{ folder: WEBUI, parts: ['packs', 'models'] }])
  await expect(row(page, 'packs')).toContainText('all 3 are here')
  await expect(page.getByRole('button', { name: 'Bring over' })).toBeDisabled() // the previews are left unticked

  // What is connected is seen and taken off in one place, with the other folders.
  await page.route('**/nyxdiffusion/models/folders', (route) => route.fulfill({ json: { folder: 'D:\\Models', added: connected.map((folder) => ({ folder, there: true, kinds: [{ kind: 'loras', models: 7 }] })) } }))
  await page.getByRole('region', { name: 'Connected model folders' }).getByRole('button', { name: 'Model folders' }).click()
  await page.getByRole('button', { name: `Take off ${WEBUI}` }).click()
  await expect(page.getByRole('list', { name: 'Added folders' })).toHaveCount(0)
  expect(asked.at(-1)).toEqual({ folder: WEBUI })
})

test('[MOVE-002] the settings go into Generate only when asked, without what the engine does not know, and back', async ({ page }) => {
  await page.route('**/nyxdiffusion/transfer', (route) => route.fulfill({ json: { found: [WEBUI, 'D:\\other'], connected: [] } }))
  await page.route('**/nyxdiffusion/transfer/look', (route) => route.fulfill({ json: look() }))
  await section(page)
  // Of several one is chosen.
  await expect(row(page, 'packs')).toHaveCount(0)
  await page.getByRole('group', { name: 'Found on this computer' }).getByRole('button', { name: 'forge' }).click()
  const theirs = page.getByRole('region', { name: 'Generation settings there' })
  await expect(theirs).toContainText('640 × 960 · 31 steps · CFG 5.5 · Euler')
  await expect(theirs).not.toContainText('nobody')
  await theirs.getByRole('button', { name: 'Put into Generate' }).click()
  await expect(theirs.getByRole('button', { name: 'Put into Generate' })).toBeDisabled()
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(theirs.getByRole('button', { name: 'Put into Generate' })).toBeEnabled()
  await theirs.getByRole('button', { name: 'Put into Generate' }).click()
  await goTo(page, 'Generate')
  await expect(page.getByText('640 × 960 · 31 steps · CFG 5.5 · Euler').first()).toBeVisible()
})

test('[MOVE-003] a folder that is no WebUI is said so by the server itself', async ({ page }) => {
  await page.route('**/nyxdiffusion/transfer', (route) => route.fulfill({ json: { found: [], connected: [] } }))
  await open(page)
  await inApp(page)
  await section(page, false)
  await chooseFolder(page, page.getByRole('group', { name: 'Folder of the WebUI' }), 'D:\\nowhere at all')
  await expect(page.locator('main').getByRole('alert')).toContainText('This is not the folder of a WebUI')
  await expect(page.getByRole('button', { name: 'Bring over' })).toHaveCount(0)
})
