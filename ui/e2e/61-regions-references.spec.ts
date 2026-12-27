import { expect, test, type Page } from '@playwright/test'

import { goTo, open, splitFrame } from './helpers'

// Remarks 18e, 18f and 7: the regions editor calm at opening, one row of its tools, the frame in
// the middle; one place to drop reference pictures; Openverse's thumbnails by way of the server.
const panel = (page: Page) => page.locator('aside')
const words = (page: Page, part: number) => page.getByRole('textbox', { name: new RegExp(`^Prompt of region ${part},`) })
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')

async function split(page: Page) {
  await open(page)
  await goTo(page, 'Generate')
  const off = panel(page).getByRole('button', { name: 'Remove regions' })
  if (await off.count()) await off.click()
  await splitFrame(page)
  await expect(words(page, 1)).toBeVisible()
}

// A page still asking when its test ends must not fail it.
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

test('regions: nothing is red until a prompt was left empty', async ({ page }) => {
  await split(page)
  await panel(page).getByLabel('Prompt', { exact: true }).fill('two girls in a garden')
  const part = (number: number) => words(page, number).locator('xpath=ancestor::div[contains(@class, "rounded-lg")][1]')
  for (const number of [1, 2]) await expect(part(number)).not.toHaveClass(/border-destructive/)
  // The reason stands by the button all the same.
  await expect(page.getByRole('button', { name: /^Generate / })).toBeDisabled()
  await expect(panel(page)).toContainText('Region 1 has no prompt.')

  await words(page, 1).click()
  await words(page, 2).click()
  await expect(part(1)).toHaveClass(/border-destructive/)
  await expect(part(1)).toContainText('Region 1 has no prompt.')
  await expect(part(2)).not.toHaveClass(/border-destructive/)
  await words(page, 1).fill('red hair')
  await expect(part(1)).not.toHaveClass(/border-destructive/)

  // A region taken out while marked comes back unmarked.
  await page.getByRole('button', { name: '3 regions' }).click()
  await expect(part(3)).not.toHaveClass(/border-destructive/)
  await words(page, 3).click()
  await words(page, 1).click()
  await expect(part(3)).toHaveClass(/border-destructive/)
  await page.getByRole('button', { name: '2 regions' }).click()
  await page.getByRole('button', { name: '3 regions' }).click()
  await expect(part(3)).not.toHaveClass(/border-destructive/)
})

test('regions: one row of tools, the frame centred, one line in the panel', async ({ page }) => {
  await split(page)
  const tools = page.getByRole('toolbar', { name: 'Regional Prompter' })
  const tops = async (inside = tools) => new Set(await inside.getByRole('button').evaluateAll((all) => all.map((one) => (one as unknown as { offsetTop: number }).offsetTop))).size
  // In a narrow window a whole group goes under, never a button of it.
  for (const name of ['How the frame is split', 'How many regions']) expect(await tops(tools.getByRole('group', { name }))).toBe(1)
  await page.setViewportSize({ width: 1600, height: 1000 })
  await expect.poll(() => tops()).toBe(1)
  const ways = tools.getByRole('group', { name: 'How the frame is split' }).getByRole('button')
  await expect(ways).toHaveText(['Columns', 'Rows', 'Grid 2 × 2', 'Mask'])
  await expect(ways.nth(0)).toHaveAttribute('aria-pressed', 'true')

  // As far from the left as from the right, whatever its shape.
  const frame = page.getByRole('separator', { name: 'Between region 1 and region 2' }).locator('xpath=..')
  const inner = (await frame.boundingBox())!
  const outer = (await frame.locator('xpath=..').boundingBox())!
  expect(Math.abs(inner.x - outer.x - (outer.x + outer.width - inner.x - inner.width))).toBeLessThan(2)
  expect(Math.abs(inner.y - outer.y - (outer.y + outer.height - inner.y - inner.height))).toBeLessThan(2)

  // Rows, a grid, and from the grid straight to rows.
  await ways.nth(1).click()
  await expect(ways.nth(1)).toHaveAttribute('aria-pressed', 'true')
  await expect(ways.nth(0)).toHaveAttribute('aria-pressed', 'false')
  await expect(panel(page)).toContainText('Rows · 50 : 50')
  await ways.nth(2).click()
  await expect(tools.getByRole('group', { name: 'How many regions' })).toHaveCount(0)
  await ways.nth(0).click()
  await expect(panel(page)).toContainText('Columns · 25 : 25 : 25 : 25')
  await ways.nth(2).click()
  await ways.nth(1).click()
  await expect(panel(page)).toContainText('Rows · 25 : 25 : 25 : 25')

  // The prompts are said in the panel only while the editor is closed.
  await words(page, 1).fill('a red fox')
  await expect(panel(page)).not.toContainText('a red fox')
  await panel(page).getByRole('button', { name: 'Close the regions' }).click()
  await expect(panel(page)).toContainText('a red fox')
})

test('references: one place to drop a picture, which is kept and not read for its settings', async ({ page, request }) => {
  const count = async () => (await (await request.get('/nyxdiffusion/references')).json()).cards.length
  await page.route(/\/nyxdiffusion\/references(\?|$)/, async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    const answer = await route.fetch()
    return route.fulfill({ response: answer, json: { ...(await answer.json()), cards: [] } })
  })
  await open(page)
  await goTo(page, 'Generate')
  await page.getByRole('navigation', { name: 'Style packs' }).getByRole('button', { name: /^Reference images/ }).click()
  const zone = page.getByRole('button', { name: 'Drop a picture here, press Ctrl+V or choose a file' })
  await expect(zone).toHaveCount(1)
  // Tall once the list is read; a row until then.
  await expect.poll(async () => (await zone.locator('xpath=..').boundingBox())!.height).toBeGreaterThan(200)

  const before = await count()
  const drop = (name: string, type: string) =>
    zone.evaluate((element, [file, kind, data]) => {
      const page = globalThis as unknown as { DataTransfer: new () => { items: { add: (file: unknown) => void } }; File: new (parts: unknown[], name: string, more: object) => unknown; DragEvent: new (name: string, more: object) => Event }
      const held = new page.DataTransfer()
      held.items.add(new page.File([Uint8Array.from(atob(data), (one) => one.charCodeAt(0))], file, { type: kind }))
      for (const step of ['dragover', 'drop']) (element as unknown as { dispatchEvent: (event: Event) => void }).dispatchEvent(new page.DragEvent(step, { bubbles: true, cancelable: true, dataTransfer: held }))
    }, [name, type, PIXEL.toString('base64')])
  await drop('dropped.png', 'image/png')
  await expect.poll(count).toBe(before + 1)
  // Kept at once: the page's own reading of a dropped picture does not open, its cover is not left on.
  await expect(page.getByText('Drop here to add it to the results')).toHaveCount(0)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  // With pictures the zone is low over them: its words and a line of buttons.
  await expect(page.getByRole('button', { name: /^dropped.*: press to use it$/ }).first()).toBeVisible()
  expect((await zone.locator('xpath=..').boundingBox())!.height).toBeLessThan(100)
  // Not a picture: not a reference.
  await drop('notes.txt', 'text/plain')
  await page.waitForTimeout(300)
  expect(await count()).toBe(before + 1)
})

test('Openverse: any licence, said on the picture in plain words, and found by it', async ({ page }) => {
  const asked: (string | null)[] = []
  const one = (number: number, license: string) => ({ id: `94f51e61-f870-47f7-bdec-49cd2eb5f17${number}`, title: `Picture ${number}`, creator: 'Kenneth Moore', creatorUrl: '', license, licenseVersion: '2.0',
    licenseUrl: '', landing: '', attribution: '', provider: 'flickr', url: 'https://example.com/a.jpg', thumbnail: '', width: 40, height: 30 })
  await page.route('**/nyxdiffusion/openverse/thumb?*', (route) => route.fulfill({ status: 502, json: { error: 'no' } }))
  await page.route('**/nyxdiffusion/openverse/search?*', (route) => {
    asked.push(new URL(route.request().url()).searchParams.get('licence'))
    return route.fulfill({ json: { pictures: [one(1, 'by'), one(2, 'by-nc'), one(3, 'by-nc-nd')], page: 1, pages: 1, count: 3 } })
  })
  await open(page)
  await goTo(page, 'Generate')
  await page.getByRole('navigation', { name: 'Style packs' }).getByRole('button', { name: /^Reference images/ }).click()
  await page.getByRole('button', { name: 'Find on Openverse' }).click()
  await page.setViewportSize({ width: 960, height: 520 })
  const dialog = page.getByRole('dialog', { name: 'Reference images from Openverse' })
  await dialog.getByRole('searchbox', { name: 'Search Openverse' }).fill('sea')
  const tile = (name: string) => dialog.getByRole('listitem', { name })
  await expect(tile('Picture 1')).toContainText('CC BY 2.0')
  await expect(tile('Picture 1')).not.toContainText('commercial')
  await expect(tile('Picture 2')).toContainText('CC BY-NC 2.0not for commercial use')
  await expect(tile('Picture 3')).toContainText('CC BY-NC-ND 2.0not for commercial use, no changed versions')
  await expect(tile('Picture 3').getByRole('button', { name: 'Add' })).toBeEnabled()
  for (const [name, value] of [['For any use, changes too', 'free'], ['CC BY-NC-ND', 'by-nc-nd'], ['Any licence', '']] as const) {
    await dialog.getByRole('combobox', { name: 'Licence' }).click()
    await page.getByRole('option', { name, exact: true }).click()
    await expect.poll(() => asked.at(-1)).toBe(value)
  }
  expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true)
})

test('Openverse: thumbnails by the server, asked again once, a quiet tile and a retry after that', async ({ page }) => {
  const id = (number: number) => `${number}4f51e61-f870-47f7-bdec-49cd2eb5f173`
  const one = (number: number) => ({
    id: id(number), title: `A very long name of a picture number ${number} that does not fit under its tile`, creator: 'Kenneth Moore', creatorUrl: '', license: 'by', licenseVersion: '2.0',
    licenseUrl: '', landing: '', attribution: '', provider: 'flickr', url: 'https://example.com/a.jpg', thumbnail: 'https://example.com/thumb.jpg', width: 40, height: 30,
  })
  let searches = 0
  await page.route('**/nyxdiffusion/openverse/search?*', (route) => {
    searches += 1
    return searches === 1 ? route.fulfill({ status: 502, json: { error: 'Openverse answered 503.' } }) : route.fulfill({ json: { pictures: [1, 2, 3].map(one), page: 1, pages: 1, count: 3 } })
  })
  const asked: string[] = []
  let mended = false
  await page.route('**/nyxdiffusion/openverse/thumb?*', (route) => {
    const query = new URL(route.request().url()).searchParams
    asked.push(`${query.get('id')![0]}${query.get('again') ?? ''}`)
    const fails = query.get('id') === id(2) ? !query.get('again') : query.get('id') === id(3) && !mended
    return fails ? route.fulfill({ status: 502, json: { error: 'no' } }) : route.fulfill({ contentType: 'image/png', body: PIXEL })
  })
  const outside: string[] = []
  page.on('request', (request) => request.url().includes('example.com') && outside.push(request.url()))

  await open(page)
  await goTo(page, 'Generate')
  await page.getByRole('navigation', { name: 'Style packs' }).getByRole('button', { name: /^Reference images/ }).click()
  await page.getByRole('button', { name: 'Find on Openverse' }).click()
  const dialog = page.getByRole('dialog', { name: 'Reference images from Openverse' })
  await dialog.getByRole('searchbox', { name: 'Search Openverse' }).fill('sea')
  await expect(dialog.getByRole('alert')).toContainText('Openverse answered 503.')
  await dialog.getByRole('alert').getByRole('button', { name: 'Try again' }).click()
  const tiles = dialog.getByRole('listitem')
  await expect(tiles).toHaveCount(3)
  await expect(dialog.getByRole('alert')).toHaveCount(0)
  await expect(tiles.nth(0).locator('[data-thumb="ready"]')).toBeVisible()
  await expect(tiles.nth(1).locator('[data-thumb="ready"]')).toBeVisible()
  await expect(tiles.nth(2)).toContainText('No preview')
  expect(asked.filter((entry) => entry[0] === '2')).toEqual(['2', '21'])
  expect(asked.filter((entry) => entry[0] === '3')).toEqual(['3', '31'])
  expect(outside).toEqual([])
  mended = true
  await tiles.nth(2).getByRole('button', { name: 'Try again' }).click()
  await expect(tiles.nth(2).locator('[data-thumb="ready"]')).toBeVisible()

  // Wide tiles, the button inside its own, nothing to scroll sideways.
  const tile = (await tiles.nth(0).boundingBox())!
  expect(tile.width).toBeGreaterThanOrEqual(180)
  const add = (await tiles.nth(0).getByRole('button', { name: 'Add', exact: true }).boundingBox())!
  expect(add.x >= tile.x && add.x + add.width <= tile.x + tile.width + 1).toBe(true)
  expect(await dialog.getByRole('list').evaluate((list) => { const box = (list as unknown as { parentElement: { scrollWidth: number; clientWidth: number } }).parentElement; return box.scrollWidth - box.clientWidth })).toBe(0)
  await dialog.getByRole('button', { name: 'Close' }).click()
  await expect(dialog).toHaveCount(0)
})
