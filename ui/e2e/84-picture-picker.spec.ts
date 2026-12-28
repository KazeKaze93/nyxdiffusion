import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

import { clearFrame, frameSlot, goTo, makeSheet, notice, open, sheets } from './helpers'

/* One way to choose a picture at every station: in work, recent, the library, the reference
 * images, a file, Ctrl+V. */

const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAABgAAAAgCAIAAACHPC9vAAAAQUlEQVR4nGM8YaPBQA3ARBVTGEYNGpqBzYIppLHlBDE6b/hY0MRFTKMGEQSjYUQYjIbRiA4jxtEKkiAYfLFGNYMAVq8FmcVXzlIAAAAASUVORK5CYII='
const panel = (page: Page) => page.locator('aside').last()
const sources = (page: Page) => page.locator('[data-picture-sources]')
const from = (page: Page, name: string) => sources(page).getByRole('radio', { name, exact: true }).click()
const tiles = (page: Page) => sources(page).getByRole('button', { name: /^Seed / })
const cards = async (request: APIRequestContext) => (await (await request.get('/nyxdiffusion/references')).json()).cards.length as number

/** Ctrl+V with a picture (or with words) in the clipboard, on what has the focus. */
const paste = (page: Page, what: { picture?: string; words?: string }) =>
  page.evaluate(([picture, words]) => {
    const held = new DataTransfer()
    if (picture) held.items.add(new File([Uint8Array.from(atob(picture), (one) => one.charCodeAt(0))], 'image.png', { type: 'image/png' }))
    if (words) held.setData('text/plain', words)
    return !(document.activeElement ?? document.body).dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: held }))
  }, [what.picture ?? '', what.words ?? ''])

const add = (page: Page) => panel(page).getByRole('button', { name: 'Add a ControlNet' }).click()
const remove = (page: Page) => panel(page).getByRole('button', { name: 'Remove ControlNet 1' }).click()
const connected = (page: Page) => expect(page.getByText(/^ControlNet 1 · /)).toBeVisible()

test('[CN-003] ControlNet takes a picture in work, a recent one, one of the library and a pasted one', async ({ page, request }) => {
  await makeSheet(request, 'a lighthouse picked', 2)
  const [{ pictures }] = await sheets(request)
  expect((await request.post('/nyxdiffusion/mark', { data: { id: pictures[0].id, picked: true } })).ok()).toBe(true)
  await open(page)
  await goTo(page, 'Generate')
  const before = await cards(request)

  // It opens on the pictures in work, where there are some.
  await add(page)
  await expect(sources(page).getByRole('radio', { name: 'Tray', exact: true })).toBeChecked()
  await tiles(page).first().click()
  await connected(page)
  expect(await cards(request)).toBe(before + 1)

  // The same picture again is the same card, not a copy of it.
  await remove(page)
  await add(page)
  await tiles(page).first().click()
  await connected(page)
  expect(await cards(request)).toBe(before + 1)

  await remove(page)
  await add(page)
  await from(page, 'Recent')
  await expect(tiles(page).nth(1)).toBeVisible()
  await tiles(page).nth(1).click()
  await connected(page)
  expect(await cards(request)).toBe(before + 2)

  await remove(page)
  await add(page)
  await from(page, 'Library')
  const words = sources(page).getByRole('searchbox', { name: 'Search the library' })
  await words.fill('nothing has these words at all')
  await expect(sources(page)).toContainText('Nothing in the library has these words.')
  await words.fill('a lighthouse picked')
  await expect(tiles(page)).toHaveCount(2)
  // Words pasted into the field are the field's.
  expect(await paste(page, { words: 'a harbour' })).toBe(false)
  await expect(page.getByText(/^ControlNet 1 · /)).toHaveCount(0)
  // A picture pasted is the one chosen, wherever the focus is.
  expect(await paste(page, { picture: PIXEL })).toBe(true)
  await connected(page)
  expect(await cards(request)).toBe(before + 3)

  // Pasted over an open ControlNet, it takes the place of its picture.
  const shown = page.getByRole('main').locator('img').first()
  const was = await shown.getAttribute('src')
  expect(await paste(page, { picture: PIXEL })).toBe(true)
  await expect.poll(() => shown.getAttribute('src')).not.toBe(was)
  await expect(panel(page)).toContainText('ControlNet1/4')
  await remove(page)
})

test('[CN-004] looking through the sources and going back changes nothing', async ({ page, request }) => {
  await open(page)
  await goTo(page, 'Generate')
  const before = await cards(request)
  await add(page)
  for (const name of ['Recent', 'Library', 'Reference images', 'Tray']) await from(page, name)
  await sources(page).locator('xpath=..').getByRole('button', { name: 'Back' }).click()
  await expect(panel(page)).toContainText('ControlNet0/4')
  expect(await cards(request)).toBe(before)
  // Closed, it takes nothing pasted any more: the picture goes where one pasted anywhere does.
  expect(await paste(page, { picture: PIXEL })).toBe(true)
  await expect(notice(page)).toContainText('it is in the tray')
  expect(await cards(request)).toBe(before)
})

test('[UI-007] a press in the list at the left leaves the editor that lies over the middle', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  const list = page.getByRole('navigation', { name: 'Style packs' })
  for (const name of [/^Favourites/, /^Reference images/, /^All categories/]) {
    await add(page)
    await expect(sources(page)).toBeVisible()
    await list.getByRole('button', { name }).click()
    await expect(sources(page)).toHaveCount(0)
  }
  await add(page)
  await expect(sources(page)).toBeVisible()
  // At the smallest window the sources are all in sight, each in one line, right under the heading.
  await page.setViewportSize({ width: 1000, height: 700 })
  const main = (await page.getByRole('main').boundingBox())!
  for (const one of await sources(page).getByRole('radio').all()) {
    const box = (await one.boundingBox())!
    expect(box.x + box.width).toBeLessThanOrEqual(main.x + main.width)
    expect(box.height).toBeLessThan(34)
    expect(box.y - main.y).toBeLessThan(330)
  }
})

test('[UI-005] a reference image is added from the pictures of the program, and is not put into the request by itself', async ({ page, request }) => {
  // One nobody has chosen: a picture that is a reference already makes no second card.
  await makeSheet(request, 'a reference of its own', 1)
  await open(page)
  await goTo(page, 'Generate')
  await page.getByRole('navigation', { name: 'Style packs' }).getByRole('button', { name: /^Reference images/ }).click()
  const before = await cards(request)
  // A picture that is no reference yet: one that is would not be added a second time.
  await makeSheet(request, 'a lamp by the window')
  await page.getByRole('button', { name: 'From my pictures' }).click()
  const dialog = page.getByRole('dialog', { name: 'Add a reference image' })
  await expect(dialog.getByRole('radio', { name: 'Reference images' })).toHaveCount(0)
  await dialog.getByRole('radio', { name: 'Library', exact: true }).click()
  await tiles(page).first().click()
  await expect(dialog).toHaveCount(0)
  await expect.poll(() => cards(request)).toBe(before + 1)
  await expect(panel(page).getByText('Reference images')).toHaveCount(0)
})

test('[UI-006] Video: a file dropped on a frame, and one pasted into its picker, go to the library and fill the frame', async ({ page }) => {
  await open(page)
  await goTo(page, 'Video')
  const slot = frameSlot(page, 'First frame')
  if (await slot.locator('img').count()) await clearFrame(page, 'First frame')
  const held = await page.evaluateHandle((bytes) => {
    const transfer = new DataTransfer()
    transfer.items.add(new File([Uint8Array.from(atob(bytes), (one) => one.charCodeAt(0))], 'outside.png', { type: 'image/png' }))
    return transfer
  }, PIXEL)
  await slot.dispatchEvent('dragover', { dataTransfer: held })
  await slot.dispatchEvent('drop', { dataTransfer: held })
  await expect(slot.locator('img')).toHaveCount(1)
  await clearFrame(page, 'First frame')
  await slot.getByRole('button').first().click()
  await expect(sources(page)).toBeVisible()
  await expect(sources(page).getByRole('radio', { name: 'Reference images' })).toHaveCount(0)
  expect(await paste(page, { picture: PIXEL })).toBe(true)
  await expect(slot.locator('img')).toHaveCount(1)
  await expect(sources(page)).toHaveCount(0)
  await clearFrame(page, 'First frame')
})
