import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect, test, type Page } from '@playwright/test'

import { goTo, inApp, makeSheet, notice, open, sheets } from './helpers'

// Where files are saved, what the storage deletes, groups that fold, the type of a model, batch count and
// size, the arrows of a number field, and presets that only a WebUI's backups still hold.
const panel = (page: Page) => page.locator('aside').last()
const main = (page: Page) => page.locator('main')
const lists = (page: Page) => page.getByRole('navigation', { name: 'Style packs' })
const settings = async (page: Page, name: string) => {
  await goTo(page, 'Settings')
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name, exact: true }).click()
}
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

/** The engine as one that makes several pictures in a pass. */
const together = (page: Page) =>
  page.route('**/nyxdiffusion/options', async (route) => {
    const answer = await route.fetch()
    await route.fulfill({ response: answer, json: { ...(await answer.json()), batch: { can: true, most: 8, samplers: ['Euler a', 'Euler'] } } })
  })

test('[UI-052] a number field has its arrows one over the other at its end', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  const count = panel(page).getByRole('spinbutton', { name: 'Batch count' })
  await count.fill('3')
  await count.press('Enter')
  const [more, less] = [panel(page).getByRole('button', { name: 'Batch count: more' }), panel(page).getByRole('button', { name: 'Batch count: less' })]
  const [field, up, down] = await Promise.all([count, more, less].map(async (one) => (await one.boundingBox())!))
  expect(up.x).toBeGreaterThanOrEqual(field.x + field.width - 1)
  expect(down.x).toBe(up.x)
  expect(down.y).toBeGreaterThanOrEqual(up.y + up.height - 1)
  await more.click()
  await expect(count).toHaveValue('4')
  await less.click()
  await less.click()
  await less.click()
  await expect(count).toHaveValue('1')
  await expect(less).toBeDisabled()
})

test('[GEN-027] batch count and batch size stand together; what is made is one times the other', async ({ page }) => {
  await together(page)
  const sent: { count: number; batch?: number }[] = []
  await page.route('**/nyxdiffusion/sheet', (route) => {
    sent.push(route.request().postDataJSON().request)
    return route.fulfill({ status: 400, json: { error: 'Enough.' } })
  })
  await open(page)
  await goTo(page, 'Generate')
  await panel(page).getByLabel('Prompt', { exact: true }).fill('two boats')
  const count = panel(page).getByRole('spinbutton', { name: 'Batch count' })
  const size = panel(page).getByRole('spinbutton', { name: 'Batch size' })
  await count.fill('3')
  await count.press('Enter')
  await size.fill('4')
  await size.press('Enter')
  await expect(count).toHaveValue('3')
  await expect(panel(page).locator('[data-batches]')).toContainText('12 in all')
  await panel(page).getByRole('button', { name: 'Generate 12' }).click()
  await expect.poll(() => sent.map(({ count, batch }) => [count, batch])).toEqual([[12, 4]])
  // The two stand on one line, over the button.
  const [a, b] = [(await count.boundingBox())!, (await size.boundingBox())!]
  expect(Math.abs(a.y - b.y)).toBeLessThan(1)
  // Never more in all than the engine takes.
  await count.fill('64')
  await count.press('Enter')
  await expect(count).toHaveValue('16')
  await size.fill('8')
  await size.press('Enter')
  await expect(count).toHaveValue('8')
  await expect(panel(page).locator('[data-batches]')).toContainText('64 in all')
})

test('[GEN-027] an engine that makes one at a time says so in place of the size', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  const size = panel(page).getByRole('spinbutton', { name: 'Batch size' })
  await expect(size).toBeDisabled()
  await expect(size).toHaveValue('1')
  await expect(panel(page).locator('[title="This engine makes one picture at a time."]').first()).toBeVisible()
})

const heading = (page: Page, name: RegExp | string) => main(page).getByRole('heading', { level: 3 }).getByRole('button', { name })

test('[STYLE-026] a category of styles folds by its heading, stays so, and a search opens it', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  await lists(page).getByRole('button', { name: /^All categories/ }).click()
  const place = heading(page, /^Place/)
  await expect(place).toHaveAttribute('aria-expanded', 'true')
  const cells = main(page).locator('[data-cell]')
  const all = await cells.count()
  const mine = Number((await place.textContent())!.match(/\d+/)![0])
  await place.click()
  await expect(place).toHaveAttribute('aria-expanded', 'false')
  await expect(cells).toHaveCount(all - mine)
  await expect(place).toContainText(String(mine))
  await page.reload()
  await expect(place).toHaveAttribute('aria-expanded', 'false')
  await expect(cells).toHaveCount(all - mine)
  const find = page.getByRole('searchbox', { name: 'Find a style' })
  await find.fill('cave')
  await expect(place).toHaveAttribute('aria-expanded', 'true')
  await expect(cells).toHaveCount(1)
  await find.fill('')
  await expect(place).toHaveAttribute('aria-expanded', 'false')
  // All of them, and back.
  await main(page).getByRole('button', { name: 'Fold all' }).click()
  await expect(cells).toHaveCount(0)
  await main(page).getByRole('button', { name: 'Unfold all' }).click()
  await expect(cells).toHaveCount(all)
  // By the keyboard; the heading's own buttons do not fold it.
  await place.press('Enter')
  await expect(place).toHaveAttribute('aria-expanded', 'false')
  await place.press('Enter')
  await expect(cells).toHaveCount(all)
})

test('[STYLE-026] styles of folded categories take no place in the pages read', async ({ request }) => {
  const read = async (shut: string[]) => (await request.get(`/nyxdiffusion/cards/find?view=1&source=&category=&q=&offset=0&shut=${encodeURIComponent(JSON.stringify(shut))}`)).json()
  const whole = await read([])
  const first = whole.groups[0].category
  const without = await read([first])
  expect(without.total).toBe(whole.total)
  expect(without.groups).toEqual(whole.groups)
  expect(without.cards.length).toBe(whole.cards.length - whole.groups[0].count)
  expect(without.cards.some((card: { category: string }) => card.category === first)).toBe(false)
})

const tile = (page: Page, name: string) => main(page).getByRole('button', { name, exact: true })

test('[MODEL-018] LoRAs fold by folder, and are filtered by what they make', async ({ page }) => {
  await page.route('**/nyxdiffusion/models?kind=loras*', async (route) => {
    const answer = await route.fetch()
    const body = await answer.json()
    const like = body.models.find((one: { name: string }) => one.name === 'pony_look')
    body.models.push({ ...like, name: 'walk_cycle', file: 'motion/walk_cycle.safetensors', folder: 'motion', base: 'Video', line: '' })
    await route.fulfill({ response: answer, json: body })
  })
  await open(page)
  await goTo(page, 'Generate')
  await lists(page).getByRole('button', { name: /^LoRAs/ }).click()
  const characters = heading(page, /^characters/)
  await expect(tile(page, 'knight_girl')).toBeVisible()
  await characters.click()
  await expect(tile(page, 'knight_girl')).toHaveCount(0)
  await expect(characters).toContainText('1')
  // Another section keeps its own; this one is as it was after a reload.
  await page.reload()
  await lists(page).getByRole('button', { name: /^LoRAs/ }).click()
  await expect(characters).toHaveAttribute('aria-expanded', 'false')

  const type = main(page).getByRole('button', { name: /^Type: / })
  await type.click()
  const group = page.getByRole('group', { name: 'Type' })
  await expect(group.getByRole('checkbox')).toHaveCount(4)
  await group.getByRole('checkbox', { name: /^Video/ }).click()
  await page.keyboard.press('Escape')
  await expect(tile(page, 'walk_cycle')).toBeVisible()
  await expect(tile(page, 'detail_slider')).toHaveCount(0)
  await main(page).getByRole('button', { name: 'Clear the filter Type' }).click()
  await expect(tile(page, 'detail_slider')).toBeVisible()
  await expect(characters).toHaveAttribute('aria-expanded', 'false')
})

test('[MODEL-018] checkpoints of the other stations are listed apart and open their station', async ({ page }) => {
  await page.route('**/nyxdiffusion/models?kind=checkpoints*', async (route) => {
    const answer = await route.fetch()
    const body = await answer.json()
    const like = body.models[0]
    for (const [name, base] of [['wan_small', 'Video'], ['a_song', 'Audio']]) body.models.push({ ...like, name, file: `${name}.safetensors`, base, line: '' })
    await route.fulfill({ response: answer, json: body })
  })
  await open(page)
  await goTo(page, 'Generate')
  await lists(page).getByRole('button', { name: /^Checkpoints/ }).click()
  await expect(lists(page).getByRole('button', { name: /^Checkpoints/ })).toContainText('4')
  await expect(tile(page, 'fake-a')).toBeVisible()
  await expect(tile(page, 'wan_small')).toHaveCount(0)
  await main(page).getByRole('button', { name: 'For video, sound and 3D (2)' }).click()
  await tile(page, 'wan_small').click()
  await page.getByRole('complementary', { name: 'The chosen model' }).getByRole('button', { name: 'Open the Video station' }).click()
  await expect(page.getByRole('navigation', { name: 'Stations' }).locator('[aria-current]')).toContainText('Video')
})

test('[UI-053] each kind of file has its folder, one row sets them all, none is Downloads', async ({ page }) => {
  await open(page)
  // In a browser the rows are there and say why they cannot be changed.
  await settings(page, 'Storage')
  const row = (id: string) => page.locator(`[data-save-folder="${id}"]`)
  await expect(row('pictures')).toContainText('Downloads')
  await expect(row('pictures').getByRole('button', { name: 'Pictures: choose a folder' })).toBeDisabled()
  await goTo(page, 'Generate')
  await page.evaluate(() => {
    const all = window as unknown as { __TAURI__: unknown; chosen: Record<string, string>; next: string }
    all.chosen = {}
    all.next = 'D:\\one'
    all.__TAURI__ = {
      core: {
        invoke: async (command: string, args: { folders?: Record<string, string> | null }) => {
          if (command === 'pick_folder') return all.next
          if (command !== 'save_folders') return undefined
          for (const [kind, folder] of Object.entries(args.folders ?? {})) if (folder) all.chosen[kind] = folder
            else delete all.chosen[kind]
          return { folders: { ...all.chosen }, usual: 'C:\\Users\\me\\Downloads' }
        },
      },
    }
  })
  await settings(page, 'Storage')
  for (const id of ['all', 'pictures', 'films', 'sounds', 'meshes', 'recipes', 'exports', 'other']) await expect(row(id)).toContainText('Downloads folder')
  await row('films').getByRole('button', { name: 'Videos: choose a folder' }).click()
  await expect(row('films')).toContainText('D:\\one')
  await expect(row('all')).toContainText('Different folders')
  await expect(row('pictures')).toContainText('Downloads folder')
  await page.evaluate(() => void ((window as unknown as { next: string }).next = 'D:\\all'))
  await row('all').getByRole('button', { name: 'One folder for everything: choose a folder' }).click()
  for (const id of ['all', 'pictures', 'films', 'other']) await expect(row(id)).toContainText('D:\\all')
  await row('exports').getByRole('button', { name: 'Export: back to the Downloads folder' }).click()
  await expect(row('exports')).toContainText('Downloads folder')
  await row('all').getByRole('button', { name: 'One folder for everything: back to the Downloads folder' }).click()
  await expect(row('all')).toContainText('Downloads folder')
  expect(await page.evaluate(() => (window as unknown as { chosen: object }).chosen)).toEqual({})
})

test('[UI-053] a file that went to Downloads as its folder is gone says so', async ({ page }) => {
  await open(page)
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('nyx-saved', { detail: { number: 1, name: 'a.png', folder: 'C:\\d', usual: true, lost: 'E:\\stick' } })))
  await expect(notice(page)).toContainText('a.png saved in Downloads folder. The folder E:\\stick cannot be used now.')
})

const storage = (page: Page, id: string) => page.locator(`[data-storage="${id}"]`)

test('[STORAGE-006] every row has its bin, and nothing goes without a yes', async ({ page, request }) => {
  await makeSheet(request, 'a picture to delete', 2)
  const { parts } = await (await request.get('/nyxdiffusion/storage')).json()
  await open(page)
  await settings(page, 'Storage')
  await expect(page.locator('[data-storage]')).toHaveCount(parts.length)
  for (const part of parts) {
    const bin = storage(page, part.id).getByRole('button', { name: /^Delete: / })
    await expect(bin).toHaveCount(1)
    if (part.bytes) await expect(bin).toBeEnabled()
    else await expect(bin).toHaveAttribute('title', 'There is nothing to delete.')
  }
  const pictures = parts.find((part: { id: string }) => part.id === 'pictures')
  await storage(page, 'pictures').getByRole('button', { name: /^Delete: / }).click()
  const asks = page.getByRole('alertdialog')
  await expect(asks).toContainText(pictures.folder)
  await expect(asks).toContainText(`${pictures.files} files`)
  await expect(asks).toContainText('permanently deleted')
  await expect(asks.getByRole('button', { name: 'Cancel' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(asks).toHaveCount(0)
  expect((await sheets(request)).length).toBeGreaterThan(0)

  await storage(page, 'pictures').getByRole('button', { name: /^Delete: / }).click()
  await asks.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(asks).toHaveCount(0)
  await expect(notice(page)).toContainText('moved to the Recycle Bin.')
  await expect(storage(page, 'pictures')).toContainText('0 files')
  // No picture is left in the library without its file; the statistics still count them; the rest stays.
  expect(await sheets(request)).toEqual([])
  expect((await (await request.get('/nyxdiffusion/library')).json()).tray).toEqual([])
  const after = (await (await request.get('/nyxdiffusion/storage')).json()).parts as { id: string; files: number }[]
  // Their small copies went with them.
  for (const part of parts) if (part.id !== 'pictures' && part.id !== 'small') expect(after.find((one) => one.id === part.id)?.files, part.id).toBe(part.files)
  // Another batch can be made at once.
  await makeSheet(request, 'after it all', 1)
  expect(await sheets(request)).toHaveLength(1)
})

test('[STORAGE-006] models are deleted by their row alone, and a list that changed is not', async ({ page, request }) => {
  const of = async (id: string) => (await (await request.get('/nyxdiffusion/storage')).json()).parts.find((part: { id: string }) => part.id === id)
  const embeddings = await of('embeddings')
  expect(embeddings.files).toBeGreaterThan(0)
  const loras = (await of('loras')).files
  expect((await request.post('/nyxdiffusion/storage/delete', { data: { id: 'embeddings', files: embeddings.files + 1, stamp: embeddings.stamp } })).status()).toBe(409)
  // [SAFE-005] As many files, and others than were shown.
  expect((await request.post('/nyxdiffusion/storage/delete', { data: { id: 'embeddings', files: embeddings.files, stamp: 'of another day' } })).status()).toBe(409)
  expect((await of('embeddings')).files).toBe(embeddings.files)
  await open(page)
  await settings(page, 'Storage')
  await storage(page, 'embeddings').getByRole('button', { name: /^Delete: / }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(storage(page, 'embeddings')).toContainText('0 files')
  expect(existsSync(embeddings.folder)).toBe(true)
  expect((await of('loras')).files).toBe(loras)
  await goTo(page, 'Generate')
  await lists(page).getByRole('button', { name: /^Embeddings/ }).click()
  await expect(main(page)).toContainText('No Embeddings in the engine')
})

const PACK = 'name,prompt,negative_prompt\nPLACE_Harbour,harbour,\n'
test('[UI-054] with no presets, those of the WebUI and of its backups are brought over by one button', async ({ page, request }) => {
  const webui = mkdtempSync(join(tmpdir(), 'nyxd-e2e-webui-'))
  const put = (path: string, text: string) => {
    mkdirSync(join(webui, path, '..'), { recursive: true })
    writeFileSync(join(webui, path), text)
  }
  const preset = (name: string) => ({ [name]: { styles: [{ name: 'PLACE_Harbour', source_file: 'webui/styles_sea.csv' }] } })
  try {
    put('webui.py', '')
    put('modules/a.py', '')
    put('styles_sea.csv', PACK)
    put('style_grid/presets.json', JSON.stringify(preset('Quay')))
    put('style_grid/backups/20260101/presets.json', JSON.stringify(preset('Night quay')))
    for (const one of (await (await request.get('/nyxdiffusion/cards/presets')).json()).presets) await request.post('/nyxdiffusion/cards/presets/delete', { data: { name: one.name } })
    expect((await request.post('/nyxdiffusion/transfer/take', { data: { folder: webui, parts: ['packs'] } })).ok()).toBe(true)
    await page.route('**/nyxdiffusion/transfer', (route) => route.fulfill({ json: { found: [webui], connected: [] } }))
    await open(page)
    await goTo(page, 'Generate')
    await lists(page).getByRole('button', { name: /^Presets/ }).click()
    const offer = page.getByRole('region', { name: 'Presets in the WebUI' })
    await expect(offer).toContainText('1 preset in Style Grid')
    await expect(offer).toContainText('In its backups only: Night quay')
    await offer.getByRole('button', { name: 'Bring over' }).click()
    await expect(page.locator('[data-preset]')).toHaveCount(2)
    await expect(offer).toHaveCount(0)
    expect(readdirSync(join(webui, 'style_grid'))).toEqual(['backups', 'presets.json'])
  } finally {
    rmSync(webui, { recursive: true, force: true })
  }
})

const dataFolder = async (page: Page) => (await (await page.request.get('/nyxdiffusion/stats')).json()).disk.folder as string
const restoredOf = async (page: Page) => (await page.request.get('/nyxdiffusion/library/restored')).json()
/** The engine's note of a base put back from a copy, and pictures on the disk that it does not know. */
async function putBack(page: Page, many: number) {
  const data = await dataFolder(page)
  const [first] = (await sheets(page.request)).flatMap((sheet) => sheet.pictures)
  const ids = Array.from({ length: many }, (_, at) => `${'5afe'.repeat(7)}${String(at).padStart(4, '0')}`)
  for (const id of ids) copyFileSync(join(data, 'images', `${first.id}.png`), join(data, 'images', `${id}.png`))
  writeFileSync(join(data, 'restored.json'), JSON.stringify({ day: '2026-12-29', at: Date.now() / 1000 + 1, seen: false }))
  return { data, ids }
}

test('[SAFE-025] a library put back from a copy says so until it is read, and brings back what it lost', async ({ page, request }) => {
  await makeSheet(request, 'a red lamp by the window', 1)
  const { data, ids } = await putBack(page, 3)
  try {
    await open(page)
    const says = page.getByRole('status', { name: 'The library was put back' })
    await expect(says).toContainText('the copy of December 29, 2026')
    await expect(says).toContainText('3 pictures it does not have were found on the disk.')
    // Longer than a notice stays, on another station and after the page is loaded anew.
    await page.waitForTimeout(5500)
    await goTo(page, 'Library')
    await expect(says).toBeVisible()
    await page.reload()
    await expect(says).toBeVisible()

    await says.getByRole('button', { name: 'Bring them back' }).click()
    await expect(notice(page)).toContainText('3 pictures are back in the library.')
    await expect(says).toHaveCount(0)
    const found = (await sheets(request)).find((sheet) => sheet.pictures.some((one) => one.id === ids[0]))
    expect(found?.pictures.map((one) => one.id).sort()).toEqual(ids)
    const all = (await (await request.get('/nyxdiffusion/library')).json()).sheets.flatMap((sheet: { pictures: { id: string; params: { prompt: string } }[] }) => sheet.pictures)
    expect(all.find((one: { id: string }) => one.id === ids[0]).params.prompt).toContain('a red lamp by the window')
    expect(await restoredOf(page)).toMatchObject({ found: 0, seen: true })
    await page.reload()
    await expect(page.getByRole('navigation', { name: 'Stations' })).toBeVisible()
    await expect(says).toHaveCount(0)
  } finally {
    rmSync(join(data, 'restored.json'))
  }
})

test('[SAFE-025] closed without a return, Storage still has them; a file that cannot be read stays', async ({ page, request }) => {
  await makeSheet(request, 'a blue lamp', 1)
  const { data } = await putBack(page, 0)
  const broken = join(data, 'images', `${'bad0'.repeat(8)}.png`)
  const whole = join(data, 'images', `${'c0de'.repeat(8)}.png`)
  const [first] = (await sheets(request)).flatMap((sheet) => sheet.pictures)
  writeFileSync(broken, 'no picture')
  copyFileSync(join(data, 'images', `${first.id}.png`), whole)
  try {
    await open(page)
    const says = page.getByRole('status', { name: 'The library was put back' })
    await says.getByRole('button', { name: 'Close the message' }).click()
    await expect(says).toHaveCount(0)
    await expect.poll(async () => (await restoredOf(page)).seen).toBe(true)
    await page.reload()
    await settings(page, 'Storage')
    await expect(says).toHaveCount(0)
    await expect(main(page)).toContainText('Not in the library')
    await main(page).getByRole('button', { name: 'Bring them back' }).click()
    await expect(notice(page)).toContainText('1 picture is back in the library. 1 could not be read and stays on the disk.')
    expect(existsSync(broken)).toBe(true)
    await expect(main(page)).toContainText('1 picture')
  } finally {
    rmSync(join(data, 'restored.json'))
    rmSync(broken)
  }
})
