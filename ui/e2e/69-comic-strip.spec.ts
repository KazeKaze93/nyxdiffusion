import { expect, test, type Page } from '@playwright/test'

import { goTo, makeSheet, open, sheets } from './helpers'

// The comic page of Letter: the strip of a comic's pages, the pictures for its panels, the
// layouts, and what can be exported. The pages are the real ones, built and saved by the server.
const strip = (page: Page) => page.getByRole('region', { name: 'Pages of the comic' })
const tiles = (page: Page) => strip(page).getByRole('button', { name: /^Page \d+/ })
const tile = (page: Page, number: number) => strip(page).getByRole('button', { name: new RegExp(`^Page ${number}(,|$)`) })
const filled = (page: Page) => page.getByRole('group', { name: /^Panel \d+: / })
const empty = (page: Page) => page.getByRole('group', { name: /^Panel \d+ is empty/ })
const thumbs = (page: Page) => page.locator('footer').getByRole('button', { name: /^Seed \d+/ })
const layout = (page: Page, name: string) => page.getByRole('radiogroup', { name: 'Layouts' }).getByRole('radio', { name, exact: true })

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
    await page.getByRole('menuitem', { name: what }).click()
  }
  await expect(page.getByRole('button', { name: 'Export', exact: true })).toBeEnabled()
  await exported('Into the tray')
  await expect.poll(pages).toEqual([1])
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
  await expect(tile(page, 1)).toHaveAttribute('aria-current', 'page')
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
  await expect(tile(page, 1)).toHaveAccessibleName('Page 1')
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
  await expect(tile(page, 1)).toHaveAccessibleName('Page 1')
  await strip(page).getByRole('button', { name: 'New page' }).click()
  await expect(tile(page, 2)).toHaveAttribute('aria-current', 'page')
  await tile(page, 1).click()
  await expect(tile(page, 1)).toHaveAttribute('aria-current', 'page')
  await expect(filled(page)).toHaveCount(2)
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
  await expect(tile(page, 3)).toHaveAccessibleName('Page 3')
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
  await expect(tile(page, 3)).toHaveAttribute('aria-current', 'page')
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
