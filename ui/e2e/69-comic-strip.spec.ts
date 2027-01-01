import { expect, test, type Page, type Route } from '@playwright/test'

import { goTo, makeSheet, open, sheets } from './helpers'

// The comic page of Letter: the strip of a comic's pages, the pictures for its panels, the
// layouts, and what can be exported. The pages are the real ones, built and saved by the server.
const strip = (page: Page) => page.getByRole('region', { name: 'Pages of the comic' })
const tiles = (page: Page) => strip(page).getByRole('button', { name: /^Page \d+/ })
/** A page is built and written while it is saved: longer when the computer is busy. */
const SAVED = { timeout: 60_000 }
const tile = (page: Page, number: number) => strip(page).getByRole('button', { name: new RegExp(`^Page ${number}(,|$)`) })
const filled = (page: Page) => page.getByRole('group', { name: /^Panel \d+: / })
const empty = (page: Page) => page.getByRole('group', { name: /^Panel \d+ is empty/ })
const thumbs = (page: Page) => page.locator('footer').getByRole('button', { name: /^Seed \d+/ })
const layout = (page: Page, name: string) => page.getByRole('radiogroup', { name: 'Layouts' }).getByRole('radio', { name, exact: true })

// An answer held back may still be on its way when a test ends.
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

/** Letter on a comic page of its own, in a comic of this name with nothing in it yet. */
async function comic(page: Page, name: string, pictures = 3) {
  await makeSheet(page.request, `for ${name}`, pictures)
  const [sheet] = await sheets(page.request)
  for (const { id } of sheet.pictures) expect((await page.request.post('/nyxdiffusion/mark', { data: { id, picked: true } })).ok()).toBe(true)
  await open(page)
  await thumbs(page).first().hover()
  await page.locator('[data-tray-panel]').getByRole('button', { name: 'Letter', exact: true }).click()
  await page.getByRole('button', { name: 'Comic page', exact: true }).click()
  await expect(empty(page)).toHaveCount(2)
  await choose(page, name)
  return sheet.pictures.map((picture: { id: string }) => picture.id)
}

async function choose(page: Page, name: string) {
  await strip(page).getByRole('button', { name: /^Comic: / }).click()
  await page.getByRole('textbox', { name: 'Name of a new comic' }).fill(name)
  await page.getByRole('menu', { name: 'Comics' }).getByRole('button', { name: 'New', exact: true }).click()
  await expect(strip(page).getByRole('button', { name: `Comic: ${name.replaceAll(' ', '_')}` })).toBeVisible()
}

/** A picture of the open tab into the next empty panel. */
async function put(page: Page, index: number) {
  const before = await filled(page).count()
  await page.locator('#cl-pictures-body').getByRole('button', { name: /^seed / }).nth(index).click()
  await expect(filled(page)).toHaveCount(before + 1)
}

async function act(page: Page, number: number, what: string) {
  await tile(page, number).hover()
  await strip(page).getByRole('button', { name: `What to do with page ${number}` }).click()
  await page.getByRole('menuitem', { name: what, exact: true }).click()
}

const saved = async (page: Page, project: string) =>
  ((await (await page.request.get('/nyxdiffusion/letter/page/saved')).json()) as { pages: { project: string; number: number }[] }).pages
    .filter((entry) => entry.project === project)
    .map((entry) => entry.number)
    .sort((a, b) => a - b)

test('[LETTER-070] with an empty tray Letter opens on its comic pages, and a saved comic is there to go on with', async ({ page }) => {
  await comic(page, 'Shut')
  await put(page, 0)
  await strip(page).getByRole('button', { name: 'Add this page to the comic' }).click()
  await expect(tile(page, 1)).toHaveAttribute('aria-current', 'page')
  await page.route('**/nyxdiffusion/library', async (route) => {
    const answer = await (await route.fetch()).json()
    await route.fulfill({ json: { ...answer, tray: [] } })
  })
  await page.evaluate(() => localStorage.removeItem('nyxdiffusion.station'))
  await page.reload()
  const rail = page.getByRole('navigation', { name: 'Stations' })
  await expect(rail.getByRole('button', { name: 'Fix', exact: true })).toBeDisabled()
  await rail.getByRole('button', { name: 'Letter', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Picture', exact: true })).toBeDisabled()
  await strip(page).getByRole('button', { name: /^Comic: / }).click()
  await page.getByRole('menu', { name: 'Comics' }).getByRole('menuitem', { name: /^Shut/ }).click()
  await tile(page, 1).click()
  await expect(filled(page)).toHaveCount(1)
  // A reload stays here.
  await page.reload()
  await expect(strip(page)).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('the strip: pages added, opened, copied, moved, deleted and brought back, nothing lost between them', async ({ page }) => {
  await comic(page, 'Strip')
  // Not in the comic until it is added.
  await expect(tiles(page)).toHaveCount(0)
  await put(page, 0)
  expect(await saved(page, 'Strip')).toEqual([])
  await strip(page).getByRole('button', { name: 'Add this page to the comic' }).click()
  await expect(tile(page, 1)).toHaveAttribute('aria-current', 'page')
  await expect(tile(page, 1)).toHaveAccessibleName('Page 1')

  // A new page is empty and saved at once; the first is as it was, and what is changed on it is
  // saved by going away: its cut, a text, the words of all texts.
  await strip(page).getByRole('button', { name: 'New page' }).click()
  await expect(tile(page, 2)).toHaveAttribute('aria-current', 'page')
  await expect(empty(page)).toHaveCount(2)
  await tile(page, 1).click()
  await expect(filled(page)).toHaveCount(1)
  await expect(tile(page, 1)).toHaveAccessibleName('Page 1')
  await layout(page, 'Three rows').click()
  await expect(empty(page)).toHaveCount(2)
  await expect(tile(page, 1)).toHaveAccessibleName('Page 1, changed since it was saved')
  await page.keyboard.press('v')
  await page.getByRole('tab', { name: 'All texts at once' }).click()
  await page.getByRole('textbox', { name: 'Caption', exact: true }).fill('Meanwhile')
  await tile(page, 2).click()
  await expect(tile(page, 2)).toHaveAttribute('aria-current', 'page')
  await expect(empty(page)).toHaveCount(2)
  await expect(filled(page)).toHaveCount(0)
  await page.keyboard.press('v')
  await page.getByRole('tab', { name: 'All texts at once' }).click()
  await expect(page.getByRole('textbox', { name: 'Caption', exact: true })).toHaveValue('')
  await tile(page, 1).click()
  await expect(filled(page)).toHaveCount(1)
  await expect(empty(page)).toHaveCount(2)
  await page.keyboard.press('v')
  await page.getByRole('tab', { name: 'All texts at once' }).click()
  await expect(page.getByRole('textbox', { name: 'Caption', exact: true })).toHaveValue('Meanwhile')

  // A copy stands after its page and is open; the empty page is the third now.
  await act(page, 1, 'Duplicate')
  await expect(tiles(page)).toHaveCount(3)
  await expect(tile(page, 2)).toHaveAttribute('aria-current', 'page')
  await expect(filled(page)).toHaveCount(1)

  // Moved: the open page keeps being the open one, in its new place.
  await act(page, 2, 'Move right')
  await expect(tile(page, 3)).toHaveAttribute('aria-current', 'page')
  await tile(page, 3).dragTo(tile(page, 1), { targetPosition: { x: 4, y: 30 } })
  await expect(tile(page, 1)).toHaveAttribute('aria-current', 'page')
  await expect(filled(page)).toHaveCount(1)
  await tile(page, 3).click()
  await expect(filled(page)).toHaveCount(0)

  // Deleted while open: its neighbour opens. Brought back, it is where it was.
  await act(page, 3, 'Delete')
  await expect(tiles(page)).toHaveCount(2)
  await expect(tile(page, 2)).toHaveAttribute('aria-current', 'page')
  await expect(filled(page)).toHaveCount(1)
  expect(await saved(page, 'Strip')).toEqual([1, 2])
  await strip(page).getByRole('button', { name: 'Bring the page back' }).click()
  await expect(tiles(page)).toHaveCount(3)
  await expect(tile(page, 3)).toHaveAttribute('aria-current', 'page')
  await expect(filled(page)).toHaveCount(0)
  await expect(strip(page).getByRole('button', { name: 'Bring the page back' })).toHaveCount(0)

  // Undo goes back to the page that was open, and it is still that page of the comic.
  await tile(page, 1).click()
  await expect(filled(page)).toHaveCount(1)
  await page.locator('header').getByRole('button', { name: 'Undo' }).click()
  await expect(tile(page, 3)).toHaveAttribute('aria-current', 'page')
  await expect(filled(page)).toHaveCount(0)
  expect(await saved(page, 'Strip')).toEqual([1, 2, 3])

  // A page with a picture deleted while open is not saved again by the page that opens after it.
  await tile(page, 1).click()
  await expect(filled(page)).toHaveCount(1)
  await act(page, 1, 'Delete')
  await expect(tiles(page)).toHaveCount(2)
  await expect(tile(page, 1)).toHaveAttribute('aria-current', 'page')
  await expect(page.locator('header').getByRole('button', { name: 'Save page' })).toBeEnabled()
  expect(await saved(page, 'Strip')).toEqual([1, 2])
  await strip(page).getByRole('button', { name: 'Bring the page back' }).click()
  await expect(tiles(page)).toHaveCount(3)
  await expect(filled(page)).toHaveCount(1)

  // After a reload nothing is known of the other pages: one just opened has no changes all the same.
  await page.waitForTimeout(600) // the page is kept in the browser a moment after a change
  await page.reload()
  await page.getByRole('button', { name: 'Comic page', exact: true }).click()
  await expect(tile(page, 1)).toHaveAttribute('aria-current', 'page')
  await tile(page, 3).click()
  await expect(tile(page, 3)).toHaveAttribute('aria-current', 'page')
  await expect(filled(page)).toHaveCount(0)
  await expect(page.locator('header').getByRole('button', { name: 'Save page' })).toBeEnabled()
  await expect(tile(page, 3)).toHaveAccessibleName('Page 3')
})

test('the panels: an empty one asks for a picture; from the tray, the library, a file; the layouts by their panels', async ({ page }) => {
  const ids = await comic(page, 'Panels', 2)
  // No grey box: the words stand on the page's own colour.
  await expect(empty(page).first()).toContainText('+ Add image')
  await expect(empty(page).first()).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await expect(empty(page).first().locator('> div').first()).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await expect(empty(page).first().locator('> div').first()).toHaveCSS('color', 'rgb(0, 0, 0)')

  // Dragged from the row of the tray at the bottom of the page.
  await thumbs(page).first().dragTo(empty(page).nth(1))
  await expect(page.getByRole('group', { name: /^Panel 2: seed / })).toBeVisible()
  await expect(page.getByLabel('In panel 2')).toHaveCount(1)

  // The library, by the words of the prompt.
  await page.getByRole('tab', { name: 'Library' }).click()
  const found = page.locator('#cl-pictures-body').getByRole('button', { name: /^seed / })
  await page.getByRole('searchbox', { name: 'Search the library' }).fill('for Panels')
  await expect(found).toHaveCount(ids.length)
  await page.getByRole('searchbox', { name: 'Search the library' }).fill('no such words anywhere')
  await expect(page.getByText('Nothing in the library has these words.')).toBeVisible()
  await page.getByRole('searchbox', { name: 'Search the library' }).fill('for Panels')
  await empty(page).getByRole('button', { name: '+ Add image' }).click()
  await found.first().click()
  await expect(filled(page)).toHaveCount(2)

  // The layouts of one number of panels; the one in use is marked, and pictures stay.
  await expect(layout(page, 'Two rows')).toHaveAttribute('aria-checked', 'true')
  await expect(layout(page, 'Two columns')).toHaveAttribute('aria-checked', 'false')
  await page.getByRole('tab', { name: '5+' }).click()
  await expect(layout(page, 'Two rows')).toHaveCount(0)
  await layout(page, 'Three rows of two').click()
  await expect(layout(page, 'Three rows of two')).toHaveAttribute('aria-checked', 'true')
  await expect(filled(page)).toHaveCount(2)
  await expect(empty(page)).toHaveCount(4)
  await page.getByRole('tab', { name: '3', exact: true }).click()
  await expect(page.getByRole('radiogroup', { name: 'Layouts' }).getByRole('radio')).toHaveCount(5)

  // A file: chosen, and dropped onto a panel.
  const picture = await (await page.request.get(`/nyxdiffusion/image/${ids[0]}/full`)).body()
  await page.getByRole('tab', { name: 'Files' }).click()
  await page.locator('#cl-pictures-body input[type=file]').setInputFiles({ name: 'mine.png', mimeType: 'image/png', buffer: picture })
  await expect(page.getByRole('group', { name: /: mine\.png/ })).toHaveCount(1)
  // In words, as the tests know no types of the page.
  const carried = await page.evaluateHandle(`(() => {
    const transfer = new DataTransfer()
    transfer.items.add(new File([Uint8Array.from(atob('${picture.toString('base64')}'), (c) => c.charCodeAt(0))], 'dropped.png', { type: 'image/png' }))
    return transfer
  })()`)
  await empty(page).last().dispatchEvent('drop', { dataTransfer: carried })
  await expect(page.getByRole('group', { name: /^Panel 6: dropped\.png/ })).toHaveCount(1)
})

test('exported: a page into the tray, followed when it moves; the whole comic as a file', async ({ page }) => {
  await comic(page, 'Out')
  await put(page, 0)
  const pages = async () =>
    ((await (await page.request.get('/nyxdiffusion/library')).json()) as { tray: { id: string; params: { page?: { project: string; number: number | null } } }[] }).tray
      .filter((entry) => entry.params.page?.project === 'Out')
      .map((entry) => entry.params.page!.number)
  const exported = async (what: string) => {
    await page.getByRole('button', { name: 'Export', exact: true }).click()
    await page.getByRole('menuitem', { name: what, exact: true }).click()
  }
  await expect(page.getByRole('button', { name: 'Export', exact: true })).toBeEnabled()
  await exported('Add to tray')
  await expect.poll(pages, { timeout: 30_000 }).toEqual([1]) // the whole page is drawn for it: slow on a loaded machine
  await expect(tile(page, 1)).toHaveAttribute('aria-current', 'page')

  let file = page.waitForEvent('download')
  await exported('PNG file')
  expect((await file).suggestedFilename()).toBe('Out_01.png')
  await strip(page).getByRole('button', { name: 'New page' }).click()
  await expect(tile(page, 2)).toHaveAttribute('aria-current', 'page')
  for (const [what, name] of [['PDF', 'Out.pdf'], ['CBZ, for comic readers', 'Out.cbz'], ['PNG pages in a ZIP', 'Out.zip']]) {
    file = page.waitForEvent('download')
    await exported(what)
    expect((await file).suggestedFilename()).toBe(name)
  }

  // The picture in the tray opens its page wherever the page went.
  await act(page, 1, 'Move right')
  await expect.poll(pages).toEqual([2])
  await expect(tile(page, 1)).toHaveAttribute('aria-current', 'page')
  const kept = page.locator('footer').getByRole('button', { name: /^Seed.*lettered/ }).last() // the first may be of another test's comic
  await kept.hover()
  await page.locator('[data-tray-panel]').getByRole('button', { name: 'Open the page' }).click()
  await expect(tile(page, 2)).toHaveAttribute('aria-current', 'page')
  await expect(filled(page)).toHaveCount(1)

  // Its page deleted, there is nothing to open; brought back, there is.
  await act(page, 2, 'Delete')
  await expect.poll(pages).toEqual([null])
  await expect(tiles(page)).toHaveCount(1)
  await page.mouse.move(5, 5)
  await kept.hover()
  await expect(page.locator('[data-tray-panel]').getByRole('button', { name: 'Remove from tray' })).toBeVisible()
  await expect(page.locator('[data-tray-panel]').getByRole('button', { name: 'Open the page' })).toHaveCount(0)
  await page.mouse.move(5, 5)
  await strip(page).getByRole('button', { name: 'Bring the page back' }).click()
  await expect.poll(pages).toEqual([2])
})

test('[LETTER-002] the comic page pressed while Letter is still starting stays, with its words', async ({ page }) => {
  await comic(page, 'Early')
  await put(page, 0)
  await page.waitForTimeout(600) // the page is kept in the browser a moment after a change
  await page.route('**/letter/options', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500))
    await route.continue()
  })
  const answered = page.waitForResponse((response) => response.url().endsWith('/letter/options'))
  await page.reload()
  await page.getByRole('button', { name: 'Comic page', exact: true }).click()
  await answered
  await page.waitForTimeout(800) // the picture of the tray is opened behind it
  await expect(filled(page)).toHaveCount(1)
})

test('[LETTER-009] Save page pressed while the page is being drawn is not lost', async ({ page }) => {
  await comic(page, 'Quick')
  await put(page, 0)
  const save = page.locator('header').getByRole('button', { name: 'Save page' })
  await expect(save).toBeEnabled()
  await page.route('**/letter/page/compose', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500))
    await route.continue()
  })
  const drawing = page.waitForRequest((request) => request.url().endsWith('/letter/page/compose'))
  await layout(page, 'Two columns').click()
  await drawing
  await page.waitForTimeout(200) // the bar has heard of it
  await save.click({ force: true }) // a person does not wait for the button
  await expect(tile(page, 1)).toHaveAccessibleName('Page 1')
  expect(await saved(page, 'Quick')).toEqual([1])
})

test('comics by name: a page not saved goes into the one chosen, a saved one stays in its own', async ({ page }) => {
  await comic(page, 'First')
  await put(page, 0)
  await choose(page, 'Моя книга')
  await expect(filled(page)).toHaveCount(1) // the page came along
  await page.locator('header').getByRole('button', { name: 'Save page' }).click()
  await expect(tile(page, 1)).toHaveAttribute('aria-current', 'page', SAVED)
  expect([await saved(page, 'First'), await saved(page, 'Моя_книга')]).toEqual([[], [1]])

  // Saved now: another comic opens empty, and coming back finds the page.
  await choose(page, 'Second')
  await expect(filled(page)).toHaveCount(0)
  await expect(tiles(page)).toHaveCount(0)
  await strip(page).getByRole('button', { name: 'Comic: Second' }).click()
  await page.getByRole('menuitem', { name: /Моя_книга/ }).click()
  await expect(tile(page, 1)).toHaveAttribute('aria-current', 'page')
  await expect(filled(page)).toHaveCount(1)
  expect(await saved(page, 'Second')).toEqual([])

  // After a reload the page is still that page: saving it makes no second one.
  await page.waitForTimeout(600) // the page is kept in the browser a moment after a change
  await page.reload()
  await page.getByRole('button', { name: 'Comic page', exact: true }).click()
  await expect(filled(page)).toHaveCount(1)
  await expect(tile(page, 1)).toHaveAttribute('aria-current', 'page')
  await expect(page.locator('header').getByRole('button', { name: 'Save page' })).toBeEnabled()
  await page.locator('header').getByRole('button', { name: 'Save page' }).click()
  await expect(tile(page, 1)).toHaveAccessibleName('Page 1', SAVED)
  expect(await saved(page, 'Моя_книга')).toEqual([1])

  // The files for developers are asked for in the settings, not on the page.
  const asks = async () => {
    const sent = page.waitForRequest((request) => request.url().endsWith('/letter/page/export'))
    await page.locator('header').getByRole('button', { name: 'Save page' }).click()
    return ((await sent).postDataJSON() as { debug: boolean }).debug
  }
  expect(await asks()).toBe(false)
  await expect(page.getByText('Debug files', { exact: false })).toHaveCount(0)
  await goTo(page, 'Settings')
  await page.getByRole('button', { name: 'Diagnostics' }).click()
  await page.getByRole('switch', { name: 'Write debug files of comic pages' }).click()
  await page.reload()
  await goTo(page, 'Letter')
  await page.getByRole('button', { name: 'Comic page', exact: true }).click()
  await expect(page.locator('header').getByRole('button', { name: 'Save page' })).toBeEnabled()
  expect(await asks()).toBe(true)
})

test('the comic as webtoon slices: the settings go to the server, are remembered, and the count is told', async ({ page }) => {
  await comic(page, 'Scroll')
  await put(page, 0)
  await strip(page).getByRole('button', { name: 'Add this page to the comic' }).click()
  await expect(tile(page, 1)).toHaveAttribute('aria-current', 'page')
  const dialog = page.getByRole('dialog', { name: 'Webtoon slices' })
  const ask = async () => {
    await page.getByRole('button', { name: /^Export/ }).first().click()
    await page.getByRole('menuitem', { name: 'Webtoon slices…' }).click()
    await expect(dialog).toBeVisible()
  }
  await ask()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toHaveCount(0)
  await ask()
  await expect(dialog.getByText('Colour of the space')).toHaveCount(0)
  await dialog.getByRole('slider', { name: 'Space between pages' }).press('End')
  await dialog.getByRole('radio', { name: 'Black' }).click()
  await dialog.getByRole('radio', { name: 'PNG' }).click()
  const [file, sent] = await Promise.all([page.waitForEvent('download'), page.waitForRequest(/comic\/export/), dialog.getByRole('button', { name: 'Export the slices' }).click()])
  expect(file.suggestedFilename()).toBe('Scroll_slices.zip')
  expect(Object.fromEntries(new URL(sent.url()).searchParams)).toEqual({ project: 'Scroll', as: 'slices', width: '800', height: '1280', space: '1000', colour: '#000000', format: 'png' })
  await expect(dialog).toHaveCount(0)
  await expect(page.getByText(/^The comic was exported: \d+ slices?\./).first()).toBeVisible()
  await ask()
  await expect(dialog.getByRole('radio', { name: 'PNG' })).toBeChecked()
})

/** A saved page as the server holds it. */
const held = async (page: Page, project: string, number = 1) =>
  (await (await page.request.post('/nyxdiffusion/letter/page/load', { data: { project, number } })).json()) as {
    page: { size: [number, number]; margin: number; gutter: number; border: number; print?: { trim: number[]; bleed: number; own?: boolean }; panels: Record<string, { width: number; height: number }> }
    lettering: { regions: { id: string; text: string; template?: { box: number[] } }[] }
  }
const paper = async (page: Page, name: string) => {
  // The page's settings are with the panels tool.
  await page.getByRole('navigation', { name: 'Tools' }).getByRole('button', { name: /^Panels/ }).click()
  const section = page.locator('[aria-controls="cl-page-body"]')
  await expect(section).toBeVisible()
  if ((await section.getAttribute('aria-expanded')) !== 'true') await section.click()
  await page.locator('#cl-page-body').getByRole('combobox', { name: 'Size' }).click()
  await page.getByRole('option', { name }).click()
}
/** The page as it stands in the window, once it is built at this size. */
const built = (page: Page, across: number, down: number) =>
  expect.poll(() => page.locator('[data-letter-canvas] img').first().evaluate((image: HTMLImageElement) => [image.naturalWidth, image.naturalHeight]), { timeout: 30_000 }).toEqual([across, down])
const store = async (page: Page) => {
  await page.locator('header').getByRole('button', { name: 'Save page' }).click()
  await expect(tile(page, 1)).toHaveAccessibleName('Page 1', SAVED)
}

test('[LETTER-027] on paper of another size the bubbles stay on the same place of the art, and Undo brings all back', async ({ page }) => {
  await comic(page, 'Paper', 1)
  await put(page, 0)
  await page.keyboard.press('b')
  const canvas = (await page.locator('[data-letter-canvas] img').first().boundingBox())!
  // In the lower right of the first panel: from its right side a narrower page would cut it off.
  await page.mouse.move(canvas.x + canvas.width * 0.7, canvas.y + canvas.height * 0.3)
  await page.mouse.down()
  await page.mouse.move(canvas.x + canvas.width * 0.8, canvas.y + canvas.height * 0.35)
  await page.mouse.move(canvas.x + canvas.width * 0.94, canvas.y + canvas.height * 0.42)
  await page.mouse.up()
  await page.keyboard.type('Here')
  await page.keyboard.press('Enter')
  await store(page)
  const before = await held(page, 'Paper')
  expect(before.page.print).toBeUndefined()
  const body = before.lettering.regions[0].template!.box
  /** The first panel, and where in its picture the middle of the bubble is, 0 to 1. */
  const seen = (saved: typeof before) => {
    const { size, margin, gutter, panels } = saved.page
    const [wide, tall] = [size[0] - 2 * margin, Math.round((size[1] - 2 * margin - gutter) / 2)]
    const picture = Object.values(panels)[0]
    const grown = Math.max(wide / picture.width, tall / picture.height)
    const [x0, y0, x1, y1] = saved.lettering.regions[0].template!.box
    const on = [((x0 + x1) / 2 - margin - wide / 2) / grown / picture.width, ((y0 + y1) / 2 - margin - tall / 2) / grown / picture.height]
    return { on, inside: x0 >= margin - 1 && x1 <= margin + wide + 1 && y0 >= margin - 1 && y1 <= margin + tall + 1, share: (x1 - x0) / grown }
  }
  const first = seen(before)
  expect(first.inside).toBe(true)
  for (const [name, across, down] of [['1200 × 1700 (portrait)', 1200, 1700], ['A4, 210 × 297 mm', 2551, 3579], ['US comic, 6.625 × 10.25 in', 2063, 3150]] as const) {
    await paper(page, name)
    await built(page, across, down)
    await store(page)
    const now = await held(page, 'Paper')
    expect(now.page.size).toEqual([across, down])
    const there = seen(now)
    expect(there.inside, name).toBe(true)
    // On the same place of the picture, and as large on it, wherever the panel still shows that place.
    expect(Math.abs(there.on[1] - first.on[1]), name).toBeLessThan(0.02)
    expect(Math.abs(there.on[0] - first.on[0]), name).toBeLessThan(0.06)
    expect(there.share / first.share, name).toBeCloseTo(1, 1)
  }
  await page.keyboard.press('v')
  for (let at = 0; at < 3; at += 1) await page.keyboard.press('Control+z')
  await built(page, 1600, 2100)
  await store(page)
  const after = await held(page, 'Paper')
  expect(after.lettering.regions[0].template!.box).toEqual(body)
  expect(after.page).toMatchObject({ size: [1600, 2100], margin: before.page.margin, gutter: before.page.gutter, border: before.page.border })
  expect(after.page.print).toBeUndefined()
})

test('a page for print: its lines are seen and never saved, a small picture is told by its dots, the PDF has its boxes', async ({ page }) => {
  await comic(page, 'Press', 1)
  await put(page, 0)
  const lines = page.locator('[data-print-lines]')
  await expect(lines).toHaveCount(0)
  await paper(page, 'A5, 148 × 210 mm')
  await built(page, 1819, 2551)
  await expect(lines.locator('rect')).toHaveCount(4)
  const settings = page.locator('#cl-page-body')
  await expect(settings.getByText('Here the page is cut. 3 mm past it is bleed.')).toBeVisible()
  await expect(settings.getByText(/^Too small for 300 dpi, panels: 1 \(\d+ dpi\)/)).toBeVisible()
  await expect(filled(page).first()).toContainText(/1 · \d+ dpi/)
  await page.keyboard.press('f')
  await expect(lines).toHaveCount(0)
  await page.keyboard.press('f')
  await expect(lines).toHaveCount(1)
  await store(page)
  expect((await held(page, 'Press')).page.print).toEqual({ trim: [148, 210], bleed: 3, dpi: 300 })
  // The file is white along the cut of the empty second panel's margin: no line is in it.
  const inked = await page.evaluate(async () => {
    const image = document.querySelector<HTMLImageElement>('[data-letter-canvas] img')!
    const canvas = document.createElement('canvas')
    canvas.width = image.naturalWidth
    canvas.height = image.naturalHeight
    const pen = canvas.getContext('2d')!
    pen.drawImage(image, 0, 0)
    const side = pen.getImageData(30, 0, 12, canvas.height).data // 3 mm are 35 pixels
    return side.filter((value) => value < 250).length
  })
  expect(inked).toBe(0)

  const print = async () => {
    await page.getByRole('button', { name: 'Export', exact: true }).click()
    await page.getByRole('menuitem', { name: 'PDF for print' }).click()
  }
  // A new page has the paper of the one before it; a page without a print size is named.
  await strip(page).getByRole('button', { name: 'New page' }).click()
  await expect(tile(page, 2)).toHaveAttribute('aria-current', 'page')
  await built(page, 1819, 2551)
  await expect(lines).toHaveCount(1)
  const file = page.waitForEvent('download')
  await print()
  expect((await file).suggestedFilename()).toBe('Press_print.pdf')
  await expect(page.getByText(/^The comic was exported: Press_print\.pdf · Pictures under 300 dpi: page 1 \(\d+ dpi\)$/)).toBeVisible()
  const answer = await page.request.get('/nyxdiffusion/letter/comic/export?project=Press&as=print')
  expect((await answer.body()).toString('latin1').match(/\/TrimBox \[8\.50 8\.50 428\.03 603\.78\]/g)).toHaveLength(2)
  await paper(page, '1200 × 1700 (portrait)')
  await built(page, 1200, 1700)
  await expect(lines).toHaveCount(0)
  await print()
  await expect(page.getByText('No print size yet on these pages: 2. Open each and choose one in Page, Size.')).toBeVisible()

  // A size of one's own, typed; it is there after the page was left and opened again.
  await paper(page, 'Size of my own')
  await page.getByRole('spinbutton', { name: 'Width, mm' }).fill('100')
  await page.getByRole('spinbutton', { name: 'Height, mm' }).fill('150')
  await page.getByRole('spinbutton', { name: 'Bleed, mm' }).fill('5')
  await built(page, 1299, 1890)
  await tile(page, 1).click()
  await built(page, 1819, 2551)
  await tile(page, 2).click()
  await built(page, 1299, 1890)
  await expect(page.getByRole('spinbutton', { name: 'Width, mm' })).toHaveValue('100')
  await print()
  await expect(page.getByText('These pages have another print size than page 1: 2. A book is printed at one size.')).toBeVisible()
})

/** The engine started anew while the page is kept in the browser: none of its pictures are held any more. */
async function restarted(page: Page, change = (kept: Record<string, unknown>) => kept) {
  await page.waitForTimeout(600) // the page is kept in the browser a moment after a change
  const key = 'nyxdiffusion.letter:page'
  const text = (await page.evaluate((name) => window.localStorage.getItem(name), key))!.replace(/"session":"/g, '"session":"gone-')
  await page.evaluate(([name, value]) => window.localStorage.setItem(name, value), [key, JSON.stringify(change(JSON.parse(text)))])
  await page.reload()
  await page.getByRole('button', { name: 'Comic page', exact: true }).click()
}

/** How many panels of a saved page have their picture. */
const kept = async (page: Page, project: string, number: number) =>
  Object.keys(((await (await page.request.post('/nyxdiffusion/letter/page/load', { data: { project, number } })).json()) as { page: { panels: object } }).page.panels).length

/** A page of a picture of the library and a file of one's own, saved, and an empty page after it. */
async function twoPages(page: Page, name: string) {
  const [id] = await comic(page, name, 1)
  await put(page, 0)
  await page.getByRole('tab', { name: 'Files' }).click()
  const picture = await (await page.request.get(`/nyxdiffusion/image/${id}/full`)).body()
  await page.locator('#cl-pictures-body input[type=file]').setInputFiles({ name: 'mine.png', mimeType: 'image/png', buffer: picture })
  await expect(filled(page)).toHaveCount(2)
  await page.locator('header').getByRole('button', { name: 'Save page' }).click()
  await expect(tile(page, 1)).toHaveAccessibleName('Page 1', SAVED)
  await strip(page).getByRole('button', { name: 'New page' }).click()
  await expect(tile(page, 2)).toHaveAttribute('aria-current', 'page')
  // The strip is read once more after a page is opened: what comes next is done on the strip read last.
  const read = page.waitForResponse('**/letter/page/load').then(() => page.waitForResponse('**/letter/page/saved'))
  await tile(page, 1).click()
  await expect(tile(page, 1)).toHaveAttribute('aria-current', 'page')
  await expect(filled(page)).toHaveCount(2)
  await read
}

test('[LETTER-010] a page opened from the comic has its pictures after the engine starts anew, and its saved copy keeps them', async ({ page }) => {
  await twoPages(page, 'Restart')
  await restarted(page)
  await expect(filled(page)).toHaveCount(2)
  await expect(tile(page, 1)).toHaveAccessibleName('Page 1') // nothing was changed on it
  await tile(page, 2).click()
  await expect(tile(page, 2)).toHaveAttribute('aria-current', 'page')
  expect(await kept(page, 'Restart', 1)).toBe(2)
  await tile(page, 1).click()
  await expect(filled(page)).toHaveCount(2)
})

test('[LETTER-011] a page just saved with a file of one\'s own has it after the engine starts anew', async ({ page }) => {
  await twoPages(page, 'Own')
  // Saved here, not opened from the comic since.
  await strip(page).getByRole('button', { name: 'New page' }).click()
  await expect(tile(page, 3)).toHaveAttribute('aria-current', 'page')
  await page.getByRole('tab', { name: 'Files' }).click()
  const [{ pictures }] = await sheets(page.request)
  const body = await (await page.request.get(`/nyxdiffusion/image/${pictures[0].id}/full`)).body()
  await page.locator('#cl-pictures-body input[type=file]').setInputFiles({ name: 'other.png', mimeType: 'image/png', buffer: body })
  await expect(filled(page)).toHaveCount(1)
  await page.locator('header').getByRole('button', { name: 'Save page' }).click()
  await expect(tile(page, 3)).toHaveAccessibleName('Page 3', SAVED)
  await restarted(page)
  await expect(page.getByRole('group', { name: /: other\.png/ })).toHaveCount(1)
  await expect(tile(page, 3)).toHaveAccessibleName('Page 3')
})

test('[LETTER-012] a page whose pictures cannot be opened again is not saved over its copy, by itself or by Save', async ({ page }) => {
  await twoPages(page, 'Lost')
  await page.route('**/letter/page/open', (route) => route.fulfill({ status: 404, json: { error: 'No such image in the outputs folder.' } }))
  await restarted(page)
  await expect(empty(page)).toHaveCount(2)
  await tile(page, 2).click()
  await expect(tile(page, 2)).toHaveAttribute('aria-current', 'page')
  await expect(page.getByText('Page 1 was not saved here')).toBeVisible()
  expect(await kept(page, 'Lost', 1)).toBe(2)

  // Taken back to it and saved by the button, it is a page of its own.
  await tile(page, 1).click()
  await expect(filled(page)).toHaveCount(2)
  await restarted(page)
  await expect(empty(page)).toHaveCount(2)
  await page.locator('header').getByRole('button', { name: 'Save page' }).click()
  await expect(tile(page, 3)).toHaveAttribute('aria-current', 'page', SAVED)
  await expect(page.getByText('Page 1 stays as it was saved')).toBeVisible()
  expect([await kept(page, 'Lost', 1), await kept(page, 'Lost', 3)]).toEqual([2, 0])
})

test('[LETTER-013] a page that an earlier version left emptied on the screen is not saved over its copy', async ({ page }) => {
  await twoPages(page, 'Before')
  await restarted(page, (left) => ({ ...left, panels: {}, tray: [], sign: undefined, lost: undefined }))
  await expect(empty(page)).toHaveCount(2)
  await tile(page, 2).click()
  await expect(tile(page, 2)).toHaveAttribute('aria-current', 'page')
  expect(await kept(page, 'Before', 1)).toBe(2)
  await tile(page, 1).click()
  await expect(filled(page)).toHaveCount(2)
})

test('[LETTER-014] a request that fails while the pictures are opened again leaves the page as it is', async ({ page }) => {
  await twoPages(page, 'Cut')
  let cut = true
  await page.route('**/letter/page/open', (route) => (cut ? route.abort() : route.continue()))
  await restarted(page)
  await expect(page.getByText('Failed to fetch')).toBeVisible()
  expect(await page.evaluate(() => JSON.parse(window.localStorage.getItem('nyxdiffusion.letter:page')!).panels)).toHaveProperty('2')
  cut = false
  await layout(page, 'Two columns').click()
  await expect(filled(page)).toHaveCount(2)
  await tile(page, 2).click()
  await expect(tile(page, 2)).toHaveAttribute('aria-current', 'page')
  expect(await kept(page, 'Cut', 1)).toBe(2)
})

test('[LETTER-065] why the page could not be built stays said while the picture of the tray is opened behind it', async ({ page }) => {
  await twoPages(page, 'Said')
  await page.route('**/letter/page/open', (route) => route.abort())
  // Letter opens the picture of the tray as well; on a slow machine that begins after the page has failed.
  let opening = false
  await page.route(/\/nyxdiffusion\/image\/.*full/, async (route) => {
    await page.waitForTimeout(1500)
    await route.fallback()
  })
  page.on('response', (answer) => void (opening ||= answer.url().includes('/letter/session?')))
  await restarted(page)
  await expect(page.getByText('Failed to fetch')).toBeVisible()
  await expect.poll(() => opening).toBe(true)
  await page.waitForTimeout(300)
  await expect(page.getByText('Failed to fetch')).toBeVisible()
})

test('[LETTER-015] the bubbles stay when the engine starts anew under the open page', async ({ page }) => {
  await twoPages(page, 'Bubbles')
  const box = (await page.locator('[data-letter-canvas] img').boundingBox())!
  await page.keyboard.press('b')
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.1)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.15)
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.2)
  await page.mouse.up()
  await page.getByLabel('Text on the picture').fill('Hello there')
  await page.getByLabel('Text on the picture').press('Enter')
  await page.keyboard.press('Escape')
  const bubble = page.getByRole('list', { name: 'Objects' }).getByRole('listitem').filter({ hasText: 'Hello there' })
  await expect(bubble).toHaveCount(1)
  await expect(page.locator('header').getByRole('button', { name: 'Save page' })).toBeEnabled()
  let anew = true
  await page.route('**/letter/page/compose', async (route) => {
    const asked = route.request().postData()!
    await route.continue({ postData: anew ? asked.replace(/"session":"/g, '"session":"gone-') : asked })
    anew = false
  })
  await page.keyboard.press('g')
  await layout(page, 'Two columns').click()
  await expect(filled(page)).toHaveCount(2)
  await page.keyboard.press('v')
  await expect(bubble).toHaveCount(1)
})

test('[LETTER-020] a page the server has let go of is built there again, and saved', async ({ page }) => {
  await comic(page, 'Gone', 1)
  await put(page, 0)
  let gone = ''
  await page.route('**/letter/page/export', async (route) => {
    const body = route.request().postDataJSON() as { session: string }
    gone ||= body.session
    await route.continue({ postData: JSON.stringify(body.session === gone ? { ...body, session: `gone-${gone}` } : body) })
  })
  await page.route('**/letter/page/compose', async (route) => {
    const body = route.request().postDataJSON() as { session: string }
    await route.continue({ postData: JSON.stringify(gone && body.session === gone ? { ...body, session: `gone-${gone}` } : body) })
  })
  await strip(page).getByRole('button', { name: 'Add this page to the comic' }).click()
  await expect(tile(page, 1)).toHaveAccessibleName('Page 1')
  expect(await kept(page, 'Gone', 1)).toBe(1)
})

test('[LETTER-021] another picture of the same name and size in a panel is a change of the page', async ({ page }) => {
  await comic(page, 'Same name', 1)
  await page.getByRole('tab', { name: 'Files' }).click()
  const [{ pictures: [first] }] = await sheets(page.request)
  const body = await (await page.request.get(`/nyxdiffusion/image/${first.id}/full`)).body()
  const input = page.locator('#cl-pictures-body input[type=file]')
  await input.setInputFiles({ name: 'same.png', mimeType: 'image/png', buffer: body })
  await expect(filled(page)).toHaveCount(1)
  await strip(page).getByRole('button', { name: 'Add this page to the comic' }).click()
  await expect(tile(page, 1)).toHaveAccessibleName('Page 1')
  await filled(page).first().click()
  const built = page.waitForResponse((answer) => answer.url().endsWith('/letter/page/compose'))
  await input.setInputFiles({ name: 'same.png', mimeType: 'image/png', buffer: body })
  await built
  await expect(tile(page, 1)).toHaveAccessibleName('Page 1, changed since it was saved')
})

test('[LETTER-022] one bad file does not take the others with it, and is named', async ({ page }) => {
  await comic(page, 'Bad file', 1)
  await page.getByRole('tab', { name: 'Files' }).click()
  const [{ pictures: [first] }] = await sheets(page.request)
  const good = await (await page.request.get(`/nyxdiffusion/image/${first.id}/full`)).body()
  const file = (name: string, buffer: Buffer) => ({ name, mimeType: 'image/png', buffer })
  await page.locator('#cl-pictures-body input[type=file]').setInputFiles([file('one.png', good), file('broken.png', Buffer.from('no picture')), file('two.png', good)])
  await expect(filled(page)).toHaveCount(2)
  await expect(page.getByText(/Not added: broken\.png/).first()).toBeVisible()
})

test('[LETTER-023] a panel zoomed just before another page is opened is saved with its zoom', async ({ page }) => {
  await twoPages(page, 'Zoom')
  await page.keyboard.press('g')
  await filled(page).first().hover()
  await page.mouse.wheel(0, -400)
  await tile(page, 2).click()
  await expect(tile(page, 2)).toHaveAttribute('aria-current', 'page')
  const { page: copy } = (await (await page.request.post('/nyxdiffusion/letter/page/load', { data: { project: 'Zoom', number: 1 } })).json()) as { page: { panels: Record<string, { zoom?: number }> } }
  expect(Object.values(copy.panels).some((fill) => (fill.zoom ?? 1) > 1)).toBe(true)
})

test('[LETTER-024] a deleted page can be brought back after another page was copied, and after a try that failed', async ({ page }) => {
  await twoPages(page, 'Back')
  await act(page, 2, 'Delete')
  await expect(tiles(page)).toHaveCount(1)
  const back = strip(page).getByRole('button', { name: 'Bring the page back' })
  await act(page, 1, 'Duplicate')
  await expect(tiles(page)).toHaveCount(2)
  await expect(back).toBeVisible()
  await page.route('**/letter/comic/restore', (route) => route.fulfill({ status: 500, json: { error: 'The disk is busy.' } }))
  await back.click()
  await expect(page.getByText('The disk is busy.').first()).toBeVisible()
  await page.unroute('**/letter/comic/restore')
  await back.click()
  await expect(tiles(page)).toHaveCount(3)
  await expect(back).toHaveCount(0)
})

test('[LETTER-025] a page is moved at the first try while the open one is not in the comic yet', async ({ page }) => {
  await twoPages(page, 'Move')
  // As after `Make a comic page`: open, changed, and not in the comic.
  await page.waitForTimeout(600)
  await restarted(page, (was) => ({ ...was, savedAs: null, sign: undefined }))
  await expect(filled(page)).toHaveCount(2)
  await expect(tiles(page)).toHaveCount(2)
  await act(page, 1, 'Move right')
  await expect(tiles(page)).toHaveCount(3)
  await expect(page.getByText('The comic has changed meanwhile')).toHaveCount(0)
  await expect.poll(() => kept(page, 'Move', 1)).toBe(0)
  expect(await kept(page, 'Move', 2)).toBe(2)
})

test('[LETTER-028] Chinese is drawn by the chosen font’s side; a sign no font has is told on the page and with every export', async ({ page }) => {
  await comic(page, 'Signs', 1)
  await put(page, 0)
  await page.keyboard.press('b')
  const canvas = (await page.locator('[data-letter-canvas] img').first().boundingBox())!
  await page.mouse.move(canvas.x + canvas.width * 0.2, canvas.y + canvas.height * 0.1)
  await page.mouse.down()
  await page.mouse.move(canvas.x + canvas.width * 0.5, canvas.y + canvas.height * 0.2)
  await page.mouse.move(canvas.x + canvas.width * 0.8, canvas.y + canvas.height * 0.35)
  await page.mouse.up()
  // An Egyptian sign: no font of a desktop system has it.
  await page.keyboard.insertText('Hi 今天天气真好\u{13000}')
  await page.keyboard.press('Enter')
  await expect(page.getByText(/No font on this computer has letters for (. )*\u{13000}: they are left out of the picture\./u).first()).toBeVisible()
  await expect(page.getByText('empty boxes')).toHaveCount(0)
  await store(page)
  await page.getByRole('button', { name: 'Export', exact: true }).click()
  const saving = page.waitForEvent('download')
  await page.getByRole('menuitem', { name: 'PDF', exact: true }).click()
  await saving
  await expect(page.getByText('Letters no font has are left out on pages: 1').first()).toBeVisible()
})

test('[LETTER-029] a new comic whose name differs only in case is the one that is there, and its pages stay', async ({ page }) => {
  const save = page.locator('header').getByRole('button', { name: 'Save page' })
  await comic(page, 'Case')
  await put(page, 0)
  await save.click()
  await expect(tile(page, 1)).toHaveAttribute('aria-current', 'page')
  const good = await (await page.request.get('/nyxdiffusion/letter/comic/thumb?project=Case&number=1')).body()

  // A page not saved yet, then the name in small letters: it goes after the pages of that comic.
  await choose(page, 'Another')
  await put(page, 1)
  await strip(page).getByRole('button', { name: /^Comic: / }).click()
  await page.getByRole('textbox', { name: 'Name of a new comic' }).fill('case')
  await page.getByRole('menu', { name: 'Comics' }).getByRole('button', { name: 'New', exact: true }).click()
  await expect(strip(page).getByRole('button', { name: 'Comic: Case', exact: true })).toBeVisible()
  await save.click()
  await expect(tile(page, 2)).toHaveAttribute('aria-current', 'page')
  expect([await saved(page, 'Case'), await saved(page, 'case')]).toEqual([[1, 2], []])
  expect((await (await page.request.get('/nyxdiffusion/letter/comic/thumb?project=Case&number=1')).body()).equals(good)).toBe(true)

  // Saved, it is that page: saving it again makes no third one.
  await save.click()
  await expect(page.getByText(/^Replaced /)).toBeVisible()
  expect(await saved(page, 'Case')).toEqual([1, 2])
})

test('[LETTER-031] Save page pressed twice makes one page', async ({ page }) => {
  await comic(page, 'Twice')
  await put(page, 0)
  let asked = 0
  await page.route('**/letter/page/export', async (route) => {
    asked += 1
    await new Promise((later) => setTimeout(later, 500))
    await route.continue()
  })
  const save = page.locator('header').getByRole('button', { name: 'Save page' })
  await save.click()
  await save.click()
  await expect.poll(() => asked).toBe(2)
  await expect(page.getByText(/^Replaced /)).toBeVisible()
  expect(await saved(page, 'Twice')).toEqual([1])
})

/** The caption's font on the open page, by the list under its row. */
const captionFont = (page: Page) => page.locator('aside').last().getByRole('combobox', { name: 'Font', exact: true }).first()
async function captioned(page: Page, text: string, font: string) {
  await page.keyboard.press('v')
  await page.locator('aside').last().getByRole('button', { name: '+ Caption' }).click()
  await page.keyboard.type(text)
  await page.keyboard.press('Enter')
  await captionFont(page).click()
  await page.getByRole('option', { name: font, exact: true }).click()
}

test('[LETTER-067] the page is built anew while its words are drawn: they are drawn again, and saved with it', async ({ page, request }) => {
  await comic(page, 'Words kept')
  // The server draws the words, then builds the page; the page hears of the building first.
  const order: string[] = []
  let drawn: () => void = () => undefined
  let built: () => void = () => undefined
  const [isDrawn, isBuilt] = [new Promise<void>((done) => (drawn = done)), new Promise<void>((done) => (built = done))]
  let session = ''
  await page.route('**/letter/render', async (route) => {
    const answer = await route.fetch()
    order.push('drawn')
    session = (route.request().postDataJSON() as { session: string }).session
    if (order.length === 1) {
      drawn()
      await isBuilt
      await new Promise((done) => setTimeout(done, 200))
    }
    await route.fulfill({ response: answer })
  })
  await page.route('**/letter/page/compose', async (route) => {
    await isDrawn
    const answer = await route.fetch()
    order.push('built')
    await route.fulfill({ response: answer })
    built()
  })
  // A picture put and words written right after it: both are sent together.
  await put(page, 0)
  await captioned(page, 'Still here', 'Bangers')
  await expect.poll(() => order.join()).toMatch(/^drawn,built,drawn/)
  await page.locator('header').getByRole('button', { name: 'Save page' }).click()
  await expect(tile(page, 1)).toHaveAttribute('aria-current', 'page', SAVED)
  const picture = async (which: string) => (await (await request.get(`/nyxdiffusion/letter/image/${session}/${which}`)).body()).toString('base64')
  expect((await picture('result')) === (await picture('original')), 'the page has its words on it').toBe(false)
})

test('[LETTER-037] a page opens, and is saved again, in the look it was made with', async ({ page, request }) => {
  const save = page.locator('header').getByRole('button', { name: 'Save page' })
  const drawn: { caption: string; settings: Record<string, unknown> }[] = []
  page.on('request', (sent) => {
    if (sent.url().endsWith('/letter/render')) drawn.push(sent.postDataJSON())
  })
  const font = () => drawn.at(-1)?.settings.caption_font
  const picture = async (number: number) => (await (await request.get(`/nyxdiffusion/letter/comic/thumb?project=Looks&number=${number}`)).body()).toString('base64')
  const { fonts } = (await (await request.get('/nyxdiffusion/letter/options')).json()) as { fonts: string[] }
  const [first, second] = [fonts[1], fonts[fonts.length - 1]]
  await comic(page, 'Looks')
  await put(page, 0)
  await captioned(page, 'By the first hand', first)
  await expect.poll(font).toBe(first)
  await save.click()
  await expect(tile(page, 1)).toHaveAttribute('aria-current', 'page')
  const made = await picture(1)

  // A new page of the comic begins with the look of the page before it; another font is its own.
  await strip(page).getByRole('button', { name: 'New page' }).click()
  await expect(tile(page, 2)).toHaveAttribute('aria-current', 'page')
  await captioned(page, 'By the second hand', second)
  await expect.poll(font).toBe(second)
  await tile(page, 1).click()
  await expect(tile(page, 1)).toHaveAttribute('aria-current', 'page')
  await expect.poll(() => [drawn.at(-1)?.caption, font()]).toEqual(['By the first hand', first])
  // Opened alone it is no changed page; saved again it is the same picture.
  await expect(tile(page, 1)).toHaveAccessibleName('Page 1')
  await save.click()
  await expect(page.getByText(/^Replaced /)).toBeVisible()
  expect(await picture(1)).toBe(made)
  // Undo goes back to the other page with its look, and the single picture has none of them.
  await tile(page, 2).click()
  await expect.poll(() => [drawn.at(-1)?.caption, font()]).toEqual(['By the second hand', second])
  await page.locator('header').getByRole('button', { name: 'Undo', exact: true }).click()
  await expect.poll(() => [drawn.at(-1)?.caption, font()]).toEqual(['By the first hand', first])

  // After a reload the open page has its look, whatever the editor's own is by then.
  await page.waitForTimeout(700)
  const { settings } = (await (await request.get('/nyxdiffusion/letter/options')).json()) as { settings: Record<string, unknown> }
  await request.post('/nyxdiffusion/letter/settings', { data: { settings: { ...settings, caption_font: second }, auto: { enabled: false, text: '', caption: '', sfx: '' } } })
  await page.reload()
  await page.getByRole('button', { name: 'Comic page', exact: true }).click()
  await expect.poll(() => [drawn.at(-1)?.caption, font()]).toEqual(['By the first hand', first])
})

test('[LETTER-038] a page of an earlier version opens in the present look; a font that is gone is named and kept', async ({ page }) => {
  await twoPages(page, 'Former')
  const change = { settings: undefined as Record<string, unknown> | undefined }
  await page.route('**/letter/page/load', async (route) => {
    const answer = await route.fetch()
    const body = (await answer.json()) as { lettering: { settings?: Record<string, unknown> } }
    if (change.settings) body.lettering.settings = { ...body.lettering.settings, ...change.settings }
    else delete body.lettering.settings
    await route.fulfill({ json: body })
  })
  const status = page.locator('footer', { hasText: /^Opened Former/ })
  await tile(page, 2).click()
  await expect(status).toContainText('Opened Former / page 2')
  await expect(status).not.toContainText('Not on this computer')
  await expect(tile(page, 2)).toHaveAccessibleName('Page 2')

  change.settings = { font: 'Gone Hand', sfx_font: 'Gone Too' }
  await tile(page, 1).click()
  await expect(status).toContainText('Not on this computer: the fonts Gone Hand, Gone Too. Another one is drawn instead.')
  const sent = page.waitForRequest((request) => request.url().endsWith('/letter/page/export'))
  await page.locator('header').getByRole('button', { name: 'Save page' }).click()
  const { lettering } = (await sent).postDataJSON() as { lettering: { settings: Record<string, unknown> } }
  expect([lettering.settings.font, lettering.settings.sfx_font]).toEqual(['Gone Hand', 'Gone Too'])
})

const menu = (page: Page) => page.getByRole('menu', { name: 'Comics' })
const listed = async (page: Page) => (await menu(page).getByRole('menuitem').allInnerTexts()).map((text) => text.split('\n')[0])
/** One of the actions on a whole comic, from its row in the list. */
async function whole(page: Page, name: string, what: string) {
  await strip(page).getByRole('button', { name: /^Comic: / }).click()
  await menu(page).getByRole('button', { name: `What to do with the comic ${name}`, exact: true }).click()
  await page.getByRole('menu', { name, exact: true }).getByRole('menuitem', { name: what, exact: true }).click()
}
const pictured = async (page: Page, project: string) => (await page.request.get(`/nyxdiffusion/letter/comic/thumb?project=${project}&number=1`)).status()

test('[LETTER-039] a comic is renamed: the open page, its changes, Undo and the pictures of the panels go with it', async ({ page }) => {
  await twoPages(page, 'Working')
  await choose(page, 'Neighbour')
  await expect(filled(page)).toHaveCount(0)
  await put(page, 0)
  await page.locator('header').getByRole('button', { name: 'Save page' }).click()
  await expect(tile(page, 1)).toHaveAttribute('aria-current', 'page', SAVED)
  await choose(page, 'Working')
  await expect(filled(page)).toHaveCount(2)
  await layout(page, 'Two columns').click() // a change that is not saved

  await whole(page, 'Working', 'Rename')
  const field = menu(page).getByRole('textbox', { name: 'New name of Working' })
  await expect(field).toBeFocused()
  await field.fill('neighbour')
  await field.press('Enter')
  await expect(menu(page).getByRole('alert')).toHaveText('There is already a comic of that name.')
  // Esc leaves the field and nothing else.
  await field.press('Escape')
  await expect(field).toHaveCount(0)
  await expect(menu(page)).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'Stations' })).toBeVisible()
  await page.keyboard.press('Escape')

  await whole(page, 'Working', 'Rename')
  await field.fill('Second title')
  await field.press('Enter')
  await expect(strip(page).getByRole('button', { name: 'Comic: Second_title' })).toBeVisible()
  await expect(field).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(tile(page, 1)).toHaveAccessibleName('Page 1, changed since it was saved')
  expect([await saved(page, 'Working'), await saved(page, 'Second_title')]).toEqual([[], [1, 2]])
  await page.locator('header').getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(tile(page, 1)).toHaveAccessibleName('Page 1') // as it was saved: known under the new name
  // By the case alone, and then the engine starts anew: the panels find their pictures.
  await whole(page, 'Second_title', 'Rename')
  await menu(page).getByRole('textbox', { name: 'New name of Second_title' }).fill('SECOND title')
  await page.keyboard.press('Enter')
  await expect(strip(page).getByRole('button', { name: 'Comic: SECOND_title', exact: true })).toBeVisible() // whose case is another
  await restarted(page)
  await expect(filled(page)).toHaveCount(2)
  await expect(tile(page, 1)).toHaveAccessibleName('Page 1')
  expect(await kept(page, 'SECOND_title', 1)).toBe(2)
})

test('[LETTER-040] a whole comic is copied and deleted, and Undo brings it back with what was not saved', async ({ page }) => {
  await twoPages(page, 'Chapter')
  await whole(page, 'Chapter', 'Duplicate')
  await expect(strip(page).getByRole('button', { name: 'Comic: Chapter_copy' })).toBeVisible()
  await expect(tiles(page)).toHaveCount(2)
  await expect(filled(page)).toHaveCount(2)

  await layout(page, 'Two columns').click()
  await expect(tile(page, 1)).toHaveAccessibleName('Page 1, changed since it was saved')
  await whole(page, 'Chapter_copy', 'Delete')
  await expect(page.getByText(/^Deleted: Chapter_copy\./)).toBeVisible()
  await expect(strip(page).getByRole('button', { name: 'Comic: Chapter_copy' })).toHaveCount(0)
  expect([await saved(page, 'Chapter_copy'), await saved(page, 'Chapter')]).toEqual([[], [1, 2]])
  await page.getByRole('status').or(page.getByRole('region')).getByRole('button', { name: 'Undo', exact: true }).last().click()
  await expect(strip(page).getByRole('button', { name: 'Comic: Chapter_copy' })).toBeVisible()
  await expect(tile(page, 1)).toHaveAccessibleName('Page 1')
  expect(await saved(page, 'Chapter_copy')).toEqual([1, 2])
  await expect(layout(page, 'Two columns')).toHaveAttribute('aria-checked', 'true')

  // Another than the open one: the page stays where it is.
  await whole(page, 'Chapter', 'Delete')
  await expect(page.getByText(/^Deleted: Chapter\./)).toBeVisible()
  await expect(strip(page).getByRole('button', { name: 'Comic: Chapter_copy' })).toBeVisible()
  await expect(filled(page)).toHaveCount(2)
  expect(await pictured(page, 'Chapter')).toBe(404)
})

test('[LETTER-057] a comic the Recycle Bin does not take is asked about, and says no word of the bin', async ({ page }) => {
  await twoPages(page, 'Heavy')
  // The room of the bin is a matter of the server (test_letter_rust.py).
  await page.route('**/nyxdiffusion/letter/comic/bin', async (route) => {
    if (route.request().postDataJSON().forever !== true) return route.fulfill({ json: { ask: { forever: true } } })
    const answer = await route.fetch()
    return route.fulfill({ json: { ...(await answer.json()), binned: false } })
  })
  const asks = page.getByRole('alertdialog', { name: 'Permanently delete “Heavy”?' })
  await whole(page, 'Heavy', 'Delete')
  await expect(asks).toContainText('The Recycle Bin cannot take it')
  await expect(asks.getByRole('button', { name: 'Cancel' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(asks).toHaveCount(0)
  expect(await saved(page, 'Heavy')).toEqual([1, 2])
  await expect(page.getByText(/^Deleted: Heavy/)).toHaveCount(0)
  await expect(tiles(page)).toHaveCount(2)
  await whole(page, 'Heavy', 'Delete')
  await asks.getByRole('button', { name: 'Delete permanently' }).click()
  await expect(page.getByText('Deleted: Heavy.', { exact: true })).toBeVisible()
  await expect(asks).toHaveCount(0)
  expect(await saved(page, 'Heavy')).toEqual([])
  await page.getByRole('status').or(page.getByRole('region')).getByRole('button', { name: 'Undo', exact: true }).last().click()
  await expect.poll(() => saved(page, 'Heavy')).toEqual([1, 2])
})

test('[LETTER-041] the first comic with nothing on its page does not stay in the list', async ({ page }) => {
  // One of that name with pages, left by another file, is not the first comic.
  await page.request.post('/nyxdiffusion/letter/comic/bin', { data: { project: 'comic' } })
  await comic(page, 'comic')
  await page.locator('header').getByRole('button', { name: 'Save page' }).click()
  await expect(tile(page, 1)).toHaveAttribute('aria-current', 'page', SAVED)
  await choose(page, 'Named')
  await expect.poll(() => saved(page, 'comic')).toEqual([])
  await strip(page).getByRole('button', { name: 'Comic: Named' }).click()
  await expect.poll(() => listed(page)).not.toContain('comic')
  await page.keyboard.press('Escape')
  // With a picture on it, it stays.
  await choose(page, 'comic')
  await put(page, 0)
  await page.locator('header').getByRole('button', { name: 'Save page' }).click()
  await expect(tile(page, 1)).toHaveAttribute('aria-current', 'page', SAVED)
  await choose(page, 'Named')
  await strip(page).getByRole('button', { name: 'Comic: Named' }).click()
  expect(await listed(page)).toContain('comic')
})

test('[LETTER-043] a page is zoomed with Ctrl over a panel and by the wheel beside it; the wheel over a panel zooms its image, and the page says so', async ({ page }) => {
  await twoPages(page, 'Near')
  await page.keyboard.press('g')
  const canvas = page.locator('[data-letter-canvas]')
  const sheet = canvas.locator('img[alt="The original image"], img[alt="The lettered image"]')
  const size = async () => Math.round((await sheet.boundingBox())!.width)
  const zoomOf = async () => {
    const label = await filled(page).first().locator('span').last().innerText()
    return Number(/×([\d.]+)/.exec(label)![1])
  }
  await expect(canvas.getByText('Ctrl + wheel zooms the page.')).toBeVisible()
  const [fit, image] = [await size(), await zoomOf()]
  await filled(page).first().hover()
  await page.mouse.wheel(0, -300)
  await expect.poll(zoomOf).toBeGreaterThan(image)
  expect(await size()).toBe(fit)
  const kept = await zoomOf()
  await page.keyboard.down('Control')
  await page.mouse.wheel(0, -60)
  await page.keyboard.up('Control')
  await expect.poll(size).toBeGreaterThan(fit * 1.5)
  expect(await zoomOf()).toBe(kept)
  // Another page starts fitted; its tools say nothing of panels with the arrow.
  await tile(page, 2).click()
  await expect(tile(page, 2)).toHaveAttribute('aria-current', 'page')
  await expect.poll(size).toBe(fit)
  await page.keyboard.press('v')
  await expect(canvas.getByText('Ctrl + wheel zooms the page.')).toHaveCount(0)
  const box = (await sheet.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.wheel(0, -300)
  await expect.poll(size).toBeGreaterThan(fit * 1.2)
})

test('[LETTER-063] a page moved in its comic, and a comic renamed, leave the zoom of the page as it was', async ({ page }) => {
  await twoPages(page, 'Looked at')
  const sheet = page.locator('[data-letter-canvas]').locator('img[alt="The original image"], img[alt="The lettered image"]')
  const size = async () => Math.round((await sheet.boundingBox())!.width)
  const fit = await size()
  await page.keyboard.press('v')
  const box = (await sheet.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.wheel(0, -300)
  await expect.poll(size).toBeGreaterThan(fit * 1.2)
  await page.waitForTimeout(400) // the zoom comes to rest
  const near = await size()
  const open = strip(page).locator('[aria-current="page"]')
  const [number] = /\d+/.exec((await open.getAttribute('aria-label')) ?? (await open.innerText()))!
  await act(page, Number(number), number === '1' ? 'Move right' : 'Move left')
  await expect(tile(page, number === '1' ? 2 : 1)).toHaveAttribute('aria-current', 'page')
  await page.waitForTimeout(400)
  expect(await size()).toBe(near)
  await whole(page, 'Looked_at', 'Rename')
  await menu(page).getByRole('textbox', { name: 'New name of Looked_at' }).fill('Seen near')
  await page.keyboard.press('Enter')
  await expect(strip(page).getByRole('button', { name: 'Comic: Seen_near' })).toBeVisible()
  await page.waitForTimeout(400)
  expect(await size()).toBe(near)
})

test('[LETTER-044] a new comic named and a picture put on its page at once: the picture stays there, none goes into another comic', async ({ page }) => {
  await comic(page, 'Slow start', 2)
  await comic(page, 'comic', 2)
  const before = await saved(page, 'comic')
  // The page is drawn slowly, as on a computer at work.
  await page.route('**/letter/page/compose', async (route) => {
    await new Promise((done) => setTimeout(done, 1200))
    await route.continue()
  })
  await layout(page, 'Two columns').click()
  await strip(page).getByRole('button', { name: /^Comic: / }).click()
  await page.getByRole('textbox', { name: 'Name of a new comic' }).fill('Quick start')
  await page.keyboard.press('Enter')
  await page.locator('#cl-pictures-body').getByRole('button', { name: /^seed / }).first().click()
  await expect(strip(page).getByRole('button', { name: 'Comic: Quick_start' })).toBeVisible()
  await page.waitForTimeout(3000) // for what would come late to come
  await expect(filled(page)).toHaveCount(1)
  await page.locator('header').getByRole('button', { name: 'Save page' }).click()
  await expect(tile(page, 1)).toHaveAttribute('aria-current', 'page', SAVED)
  expect([await saved(page, 'Quick_start'), await saved(page, 'comic')]).toEqual([[1], before])
})

/** A change of a comic that the server has done, and whose answer the page does not live to hear. */
function unheard(page: Page, what: string) {
  return new Promise<void>((done, failed) => {
    const swallow = (route: Route) => void route.fetch().then((answer) => (answer.ok() ? done() : failed(new Error(String(answer.status())))))
    void page.route(`**/letter/comic/${what}`, swallow, { times: 1 })
  })
}

test('[LETTER-045] the page is loaded anew while a comic is renamed: it opens under the new name, with its pictures and changes', async ({ page }) => {
  await twoPages(page, 'Halfway')
  await tile(page, 1).click()
  await expect(filled(page)).toHaveCount(2)
  await layout(page, 'Two columns').click() // a change that is not saved
  await expect(tile(page, 1)).toHaveAccessibleName('Page 1, changed since it was saved')
  const made = unheard(page, 'rename')
  await whole(page, 'Halfway', 'Rename')
  await menu(page).getByRole('textbox', { name: 'New name of Halfway' }).fill('HALFWAY')
  await page.keyboard.press('Enter')
  await made
  await restarted(page)
  await expect(strip(page).getByRole('button', { name: 'Comic: HALFWAY', exact: true })).toBeVisible()
  await expect(filled(page)).toHaveCount(2)
  await expect(tile(page, 1)).toHaveAccessibleName('Page 1, changed since it was saved')
  await page.locator('header').getByRole('button', { name: 'Save page' }).click()
  await expect(tile(page, 1)).toHaveAccessibleName('Page 1', SAVED)
  await expect(tiles(page)).toHaveCount(2)
  expect(await kept(page, 'HALFWAY', 1)).toBe(2)
})

test('[LETTER-046] the page is loaded anew while the pages of a comic are moved: the one that has the number now is open, and none is written over', async ({ page }) => {
  await twoPages(page, 'Moving')
  await tile(page, 1).click()
  await expect(filled(page)).toHaveCount(2)
  const made = unheard(page, 'arrange')
  await act(page, 1, 'Move right')
  await made
  await restarted(page)
  await expect(tile(page, 1)).toHaveAttribute('aria-current', 'page')
  await expect(empty(page)).not.toHaveCount(0)
  await expect(filled(page)).toHaveCount(0) // the empty page is the first now
  await layout(page, 'Three rows').click()
  await tile(page, 2).click()
  await expect(filled(page)).toHaveCount(2)
  expect([await kept(page, 'Moving', 1), await kept(page, 'Moving', 2)]).toEqual([0, 2])
})

test('[LETTER-047] the page is loaded anew right after a change: the page and the words last written are kept', async ({ page }) => {
  await twoPages(page, 'Hurry')
  await tile(page, 1).click()
  await expect(filled(page)).toHaveCount(2)
  await page.keyboard.press('v')
  await page.getByRole('tab', { name: 'All texts at once' }).click()
  await page.getByRole('textbox', { name: 'Caption', exact: true }).fill('Meanwhile')
  await page.evaluate(() => window.location.reload())
  await page.getByRole('button', { name: 'Comic page', exact: true }).click()
  await expect(tile(page, 1)).toHaveAccessibleName('Page 1, changed since it was saved')
  await page.keyboard.press('v')
  await page.getByRole('tab', { name: 'All texts at once' }).click()
  await expect(page.getByRole('textbox', { name: 'Caption', exact: true })).toHaveValue('Meanwhile')
})

test('[LETTER-048] the page is loaded anew while its comic is deleted: an empty page is open, and the comic does not come back by itself', async ({ page }) => {
  await twoPages(page, 'Leaving')
  await tile(page, 1).click()
  await expect(filled(page)).toHaveCount(2)
  const made = unheard(page, 'bin')
  await whole(page, 'Leaving', 'Delete')
  await made
  await restarted(page)
  await expect(filled(page)).toHaveCount(0)
  await expect(empty(page)).toHaveCount(2)
  await expect(strip(page).getByRole('button', { name: 'Comic: comic', exact: true })).toBeVisible()
  expect(await saved(page, 'Leaving')).toEqual([])
})

const caption = async (page: Page, words: string) => {
  await page.keyboard.press('v')
  await page.getByRole('tab', { name: 'All texts at once' }).click()
  await page.getByRole('textbox', { name: 'Caption', exact: true }).fill(words)
}
const opened = async (page: Page, project: string, number: number) =>
  (await (await page.request.post('/nyxdiffusion/letter/page/load', { data: { project, number } })).json()) as { lettering: { texts?: { caption: string } } }
/** An answer that comes late: the server has done its work, the page does not know of it yet. */
const late = (page: Page, path: string, wait = 1500) =>
  page.route(path, async (route) => {
    const response = await route.fetch()
    await new Promise((done) => setTimeout(done, wait))
    await route.fulfill({ response })
  })

for (const slow of ['render', 'page/compose']) {
  test(`[LETTER-049] the picture is shown again before a page being saved is drawn: the page keeps its own words and is drawn with them (${slow})`, async ({ page }) => {
    const name = slow === 'render' ? 'Own words' : 'Own drawing'
    await twoPages(page, name)
    await caption(page, 'Of the page')
    await expect(tile(page, 1)).toHaveAccessibleName('Page 1, changed since it was saved')
    const sent: { path: string; body: { session: string; caption?: string } }[] = []
    page.on('request', (request) => {
      const path = /\/letter\/(render|page\/compose|page\/export)$/.exec(request.url())?.[1]
      if (path) sent.push({ path, body: request.postDataJSON() })
    })
    await late(page, `**/letter/${slow}`)
    if (slow === 'page/compose') {
      await page.keyboard.press('Escape')
      await page.keyboard.press('g')
      await layout(page, 'Two columns').click()
    }
    const saving = page.waitForResponse('**/letter/page/export')
    await page.locator('header').getByRole('button', { name: 'Save page' }).click()
    await page.getByRole('button', { name: 'Picture', exact: true }).click()
    expect((await saving).ok()).toBe(true)
    expect((await opened(page, name, 1)).lettering.texts?.caption).toBe('Of the page')
    // What the server drew last on the page before it was written is the page with its words.
    const written = sent.findIndex((one) => one.path === 'page/export')
    const { session } = sent[written].body
    const last = sent.slice(0, written).filter((one) => one.path !== 'page/export' && one.body.session === session).at(-1)!
    expect([last.path, last.body.caption]).toEqual(['render', 'Of the page'])
  })
}

test('[LETTER-050] the picture is shown again while a page is being opened: what is written on the picture stays', async ({ page }) => {
  await twoPages(page, 'Late page')
  let come = () => {}
  const written = new Promise<void>((done) => (come = done))
  await page.route('**/letter/page/load', async (route) => {
    await written
    await route.continue()
  })
  await tile(page, 2).click()
  await page.getByRole('button', { name: 'Picture', exact: true }).click()
  await caption(page, 'Of the picture')
  come()
  await expect(tile(page, 2)).toHaveAttribute('aria-current', 'page')
  await expect(filled(page)).toHaveCount(0)
  await page.getByRole('button', { name: 'Picture', exact: true }).click()
  await page.getByRole('tab', { name: 'All texts at once' }).click()
  await expect(page.getByRole('textbox', { name: 'Caption', exact: true })).toHaveValue('Of the picture')
  // The page that was open has none of the picture's words.
  expect((await opened(page, 'Late page', 1)).lettering.texts?.caption ?? '').toBe('')
})

test('[LETTER-058] the picture is shown again while a page waits for the one before it to be drawn: the picture stays shown, and what is written goes on it', async ({ page }) => {
  await twoPages(page, 'Slow page')
  await late(page, '**/letter/page/compose')
  const drawn = page.waitForRequest('**/letter/page/compose')
  await tile(page, 2).click()
  await drawn
  await tile(page, 1).click()
  let come = () => {}
  const written = new Promise<void>((done) => (come = done))
  await page.route('**/letter/page/load', async (route) => {
    await written
    await route.continue()
  })
  const asked = page.waitForRequest('**/letter/page/load') // page 1 is asked for when page 2 is drawn
  await page.getByRole('button', { name: 'Picture', exact: true }).click()
  await asked
  await caption(page, 'Of the picture')
  come()
  await expect(tile(page, 1)).toHaveAttribute('aria-current', 'page')
  await page.getByRole('button', { name: 'Picture', exact: true }).click()
  await page.getByRole('tab', { name: 'All texts at once' }).click()
  await expect(page.getByRole('textbox', { name: 'Caption', exact: true })).toHaveValue('Of the picture')
  for (const number of [1, 2]) expect((await opened(page, 'Slow page', number)).lettering.texts?.caption ?? '').toBe('')
})

test('[LETTER-051] pages moved in another window: a save writes over none of them, the page becomes a new one', async ({ page }) => {
  await twoPages(page, 'Two windows')
  const save = page.locator('header').getByRole('button', { name: 'Save page' })
  // In this window alone a save replaces its page, after a step of Undo too.
  await layout(page, 'Three rows').click()
  await expect(tile(page, 1)).toHaveAccessibleName('Page 1, changed since it was saved')
  await save.click()
  await expect(tile(page, 1)).toHaveAccessibleName('Page 1')
  await page.locator('header').getByRole('button', { name: 'Undo' }).click()
  await expect(tile(page, 1)).toHaveAccessibleName('Page 1, changed since it was saved')
  await save.click()
  await expect(tile(page, 1)).toHaveAccessibleName('Page 1')
  expect(await saved(page, 'Two_windows')).toEqual([1, 2])

  expect((await page.request.post('/nyxdiffusion/letter/comic/arrange', { data: { project: 'Two_windows', order: [2, 1] } })).ok()).toBe(true)
  await layout(page, 'Two columns').click()
  await save.click()
  await expect(page.getByText('Page 1 was changed in another window: it stays as it is there, and this one became page 3.')).toBeVisible()
  await expect(tile(page, 3)).toHaveAttribute('aria-current', 'page')
  const pictures = async () => [await kept(page, 'Two_windows', 1), await kept(page, 'Two_windows', 2), await kept(page, 'Two_windows', 3)]
  expect(await pictures()).toEqual([0, 2, 2])
  await layout(page, 'Three rows').click()
  await expect(tile(page, 3)).toHaveAccessibleName('Page 3, changed since it was saved')
  await save.click()
  await expect(tile(page, 3)).toHaveAccessibleName('Page 3')
  expect(await saved(page, 'Two_windows')).toEqual([1, 2, 3])
})

test('[LETTER-054] a page saved while the comic is moved or deleted: it goes where it is by then, and what was deleted does not come back', async ({ page }) => {
  await twoPages(page, 'On its way')
  const save = page.locator('header').getByRole('button', { name: 'Save page' })
  await late(page, '**/letter/comic/*')
  const moved = page.waitForRequest('**/letter/comic/arrange')
  await act(page, 1, 'Move right')
  await moved
  await layout(page, 'Three rows').click()
  await save.click()
  await expect(tile(page, 2)).toHaveAttribute('aria-current', 'page')
  await expect(tile(page, 2)).toHaveAccessibleName('Page 2')
  expect([await kept(page, 'On_its_way', 1), await kept(page, 'On_its_way', 2)]).toEqual([0, 2])
  expect(await saved(page, 'On_its_way')).toEqual([1, 2])

  const gone = page.waitForRequest('**/letter/comic/bin')
  await whole(page, 'On_its_way', 'Delete')
  await gone
  await save.click()
  await expect(strip(page).getByRole('button', { name: 'Comic: On_its_way' })).toHaveCount(0)
  await page.waitForTimeout(1500) // for a save that comes late
  expect(await saved(page, 'On_its_way')).toEqual([])
})

test('[LETTER-059] the page is loaded anew before a save is answered: saved again it is the same page, not one more', async ({ page }) => {
  await twoPages(page, 'Unheard')
  await comicSaveUnheard(page, async () => {
    await layout(page, 'Three rows').click()
    await page.locator('header').getByRole('button', { name: 'Save page' }).click()
  })
  await restarted(page)
  await expect(filled(page)).toHaveCount(2)
  await page.locator('header').getByRole('button', { name: 'Save page' }).click()
  await expect(tile(page, 1)).toHaveAccessibleName('Page 1', SAVED)
  await page.waitForTimeout(500)
  expect(await saved(page, 'Unheard')).toEqual([1, 2])
  await expect(page.getByText(/was changed in another window/)).toHaveCount(0)
})

test('[LETTER-059] the first save of a page is not answered: saved again it takes the place it has', async ({ page }) => {
  await comic(page, 'Unheard first', 1)
  await put(page, 0)
  await comicSaveUnheard(page, () => page.locator('header').getByRole('button', { name: 'Save page' }).click())
  await restarted(page)
  await expect(filled(page)).toHaveCount(1)
  await page.locator('header').getByRole('button', { name: 'Save page' }).click()
  await expect(tile(page, 1)).toHaveAccessibleName('Page 1', SAVED)
  await page.waitForTimeout(1000)
  expect(await saved(page, 'Unheard_first')).toEqual([1])
})

test('[LETTER-066] a page is deleted as its menu showed it, though the strip was read anew meanwhile', async ({ page }) => {
  await twoPages(page, 'Seen late')
  // The reading of the strip that follows the opening of a page answers late, with the order of another window.
  let answer: () => void = () => undefined
  const late = new Promise<void>((done) => (answer = done))
  let asked = 0
  await page.route('**/letter/page/saved', async (route) => {
    asked += 1
    await late
    await route.continue()
  })
  await tile(page, 2).click()
  await expect(tile(page, 2)).toHaveAttribute('aria-current', 'page')
  await expect.poll(() => asked).toBeGreaterThan(0)
  await tile(page, 1).hover()
  await strip(page).getByRole('button', { name: 'What to do with page 1' }).click()
  const of = async () => ((await (await page.request.get('/nyxdiffusion/letter/page/saved')).json()) as { pages: { project: string; number: number; stands: string }[] }).pages.filter((entry) => entry.project === 'Seen_late').map((entry) => entry.stands)
  expect((await page.request.post('/nyxdiffusion/letter/comic/arrange', { data: { project: 'Seen_late', order: [2, 1] } })).ok()).toBe(true)
  const before = await of()
  const read = page.waitForResponse('**/letter/page/saved')
  answer()
  await read
  await page.waitForTimeout(300)
  await page.getByRole('menuitem', { name: 'Delete', exact: true }).click()
  await expect(page.getByText(/Another page has this number now/).first()).toBeVisible()
  expect(await of()).toEqual(before)
})

test('[LETTER-060] Delete in a strip that another window has changed deletes nothing, and shows the strip as it is', async ({ page }) => {
  await twoPages(page, 'Seen')
  expect((await page.request.post('/nyxdiffusion/letter/comic/arrange', { data: { project: 'Seen', order: [2, 1] } })).ok()).toBe(true)
  await act(page, 2, 'Delete')
  await expect(page.getByText(/Another page has this number now/).first()).toBeVisible()
  expect(await saved(page, 'Seen')).toEqual([1, 2])
  // The strip is the present one now: what is deleted is what is seen.
  await act(page, 1, 'Delete')
  await expect.poll(() => saved(page, 'Seen')).toEqual([1])
})

test('[LETTER-062] a picture put while a saved page is left for a new comic goes on the new page', async ({ page }) => {
  await comic(page, 'Slow save', 2)
  await put(page, 0)
  await page.locator('header').getByRole('button', { name: 'Save page' }).click()
  await expect(tile(page, 1)).toHaveAccessibleName('Page 1', SAVED)
  await layout(page, 'Three rows').click()
  await page.route('**/letter/page/export', async (route) => {
    await new Promise((done) => setTimeout(done, 1500))
    await route.continue()
  })
  const pictures = page.locator('#cl-pictures-body').getByRole('button', { name: /^seed / })
  await strip(page).getByRole('button', { name: /^Comic: / }).click()
  await page.getByRole('textbox', { name: 'Name of a new comic' }).fill('Next book')
  await page.keyboard.press('Enter')
  await pictures.nth(1).click()
  // The saving of the page left behind comes first; on a busy computer that alone took 9 s.
  await expect(strip(page).getByRole('button', { name: 'Comic: Next_book' })).toBeVisible({ timeout: 40_000 })
  await expect(filled(page)).toHaveCount(1)
  await page.waitForTimeout(500)
  await expect(filled(page)).toHaveCount(1)
  expect(await kept(page, 'Slow_save', 1)).toBe(1)
})

/** A save that the server has done, and whose answer the page does not live to hear. */
async function comicSaveUnheard(page: Page, save: () => Promise<void>) {
  let there: () => void = () => undefined
  const done = new Promise<void>((resolve) => (there = resolve))
  await page.route('**/letter/page/export', (route) => void route.fetch().then(there), { times: 1 })
  await save()
  await done
}
