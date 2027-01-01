import { crc32, deflateSync } from 'node:zlib'

import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

import { goTo, inApp, makeSheet, notice, open, results, settled, sheets } from './helpers'

// Pictures deleted in the library, in the large view and by the menu of a picture. The files, the
// Recycle Bin and what a picture is used in: tests/test_library_upkeep_rust.py.

test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))
// The pictures brought in here are not left for the files after this one.
test.afterAll(async ({ request }) => {
  const mine = ((await found(request)).pictures as { id: string; params: { imported?: string } }[]).filter((one) => /^(several|keys|large|many|forever|work|newer|copied|old)\b/.test(one.params.imported ?? ''))
  if (mine.length) await request.post('/nyxdiffusion/library/delete', { data: { ids: mine.map((one) => one.id), sure: true } })
})

const undo = (page: Page) => page.getByRole('status').getByRole('button', { name: 'Undo', exact: true }).last()
const asks = (page: Page) => page.getByRole('alertdialog')
const tile = (page: Page, id: string) => page.locator(`[data-found="${id}"]`)
const button = (page: Page, id: string) => tile(page, id).getByRole('button', { name: /press to open/ })
const bar = (page: Page) => page.getByRole('toolbar', { name: 'Selected pictures', includeHidden: true })

/** A small picture of one colour, with an A1111 text or with none. */
function png(seed: number, words = '') {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
    const out = Buffer.alloc(12 + data.length)
    out.writeUInt32BE(data.length, 0)
    body.copy(out, 4)
    out.writeUInt32BE(crc32(body), 8 + data.length)
    return out
  }
  const row = Buffer.alloc(1 + 64 * 3)
  for (let x = 0; x < 64; x++) row.set([(seed * 53) % 256, (seed * 97 + x) % 256, 90], 1 + x * 3)
  const head = Buffer.alloc(13)
  head.writeUInt32BE(64, 0)
  head.writeUInt32BE(64, 4)
  head.set([8, 2, 0, 0, 0], 8)
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), ...(words ? [chunk('tEXt', Buffer.from(`parameters\0${words}`, 'latin1'))] : []),
    chunk('IDAT', deflateSync(Buffer.concat(Array(64).fill(row)))), chunk('IEND', Buffer.alloc(0))])
}

/** Pictures brought in, the newest first, as the library shows them. */
async function pictures(request: APIRequestContext, count: number, name: string) {
  const ids: string[] = []
  for (let at = 0; at < count; at++) {
    const answer = await request.post(`/nyxdiffusion/import?name=${name}-${at}.png`, { data: png(at + name.length * 31) })
    expect(answer.ok(), await answer.text()).toBe(true)
    ids.unshift((await answer.json()).picture.id)
  }
  return ids
}
const found = async (request: APIRequestContext, query = {}) => (await request.post('/nyxdiffusion/library/search', { data: { ...query, limit: 200 } })).json()
const mark = async (request: APIRequestContext, id: string, what: object) => expect((await request.post('/nyxdiffusion/mark', { data: { id, ...what } })).ok()).toBe(true)
const toLibrary = async (page: Page) => {
  await open(page)
  await goTo(page, 'Library')
  await expect(page.locator('[data-found]').first()).toBeVisible()
}

test('[LIB-031] the selected pictures go with one Undo: selection, marks, order and scrolling are as they were', async ({ page, request }) => {
  const [first, second, third, fourth] = await pictures(request, 24, 'several')
  await mark(request, second, { rejected: true })
  const before = await found(request)
  await toLibrary(page)
  await page.setViewportSize({ width: 1000, height: 700 })
  const list = page.locator('.overflow-y-auto').filter({ has: page.locator('[data-found]') })
  await button(page, first).click({ modifiers: ['Control'] })
  await button(page, third).click({ modifiers: ['Shift'] })
  await list.evaluate((box) => box.scrollTo({ top: 60 }))
  await bar(page).getByRole('button', { name: 'Delete (3)' }).click()
  for (const id of [first, second, third]) await expect(tile(page, id)).toHaveCount(0)
  await expect(asks(page)).toHaveCount(0) // three that nobody picked: no question
  await expect(notice(page)).toContainText('Deleted: 3 pictures. They are in the Recycle Bin.')
  await expect(bar(page)).toHaveCount(0)
  await expect(page.getByText(`${before.total - 3} pictures`)).toBeVisible()
  await expect(page.getByText('deleted with old batches')).toHaveCount(before.gone ? 1 : 0)
  await expect(button(page, fourth)).toBeFocused()
  await undo(page).click()
  await expect(tile(page, second)).toHaveCount(1)
  await expect.poll(() => list.evaluate((box) => box.scrollTop)).toBe(60)
  expect(await found(request)).toEqual(before)
  // With a picked one among them it is asked first, and Escape keeps both them and the selection.
  await mark(request, first, { picked: true })
  await button(page, first).click({ modifiers: ['Control'] })
  await button(page, third).click({ modifiers: ['Control'] })
  await page.keyboard.press('Delete')
  await expect(asks(page)).toContainText('Delete 2 pictures?')
  await expect(asks(page)).toContainText('Picked among them: 1.')
  await expect(asks(page).getByRole('button', { name: 'Cancel' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(asks(page)).toHaveCount(0)
  await expect(bar(page).getByRole('button', { name: 'Delete (2)' })).toBeVisible()
  await mark(request, first, { picked: false })
})

test('[LIB-032] Delete takes the picture with the keys, the next one has them after it; in a field it deletes a letter', async ({ page, request }) => {
  const [first, second, third] = await pictures(request, 3, 'keys')
  await toLibrary(page)
  const words = page.getByRole('textbox', { name: 'Prompt' })
  await words.fill('mill')
  await words.press('Home')
  await page.keyboard.press('Delete')
  await expect(words).toHaveValue('ill')
  await words.fill('')
  await expect(tile(page, first)).toHaveCount(1)
  await button(page, first).focus()
  await page.keyboard.press('Control+Delete')
  await page.keyboard.press('Delete')
  await expect(tile(page, first)).toHaveCount(0)
  await expect(notice(page)).toContainText('Deleted: keys-2.png. It is in the Recycle Bin.')
  await expect(button(page, second)).toBeFocused()
  await page.keyboard.press('Delete')
  await expect(tile(page, second)).toHaveCount(0)
  await expect(button(page, third)).toBeFocused()
  await undo(page).click()
  await expect(tile(page, second)).toHaveCount(1)
  await undo(page).click()
  await expect(tile(page, first)).toHaveCount(1)
})

test('[LIB-033] in the large view the next picture is shown after it, and Undo shows it again', async ({ page, request }) => {
  const [first, second, third] = await pictures(request, 3, 'large')
  await toLibrary(page)
  await button(page, second).click()
  const shown = (id: string) => expect(page.locator(`img[src*="${id}/full"]`).first()).toBeVisible()
  const total = (await found(request)).total as number
  const most = Math.min(total, Number(await page.locator('[data-pictures]').getAttribute('data-pictures')))
  await expect(page.getByText(`2 / ${most}`, { exact: true })).toBeVisible()
  await page.keyboard.press('Delete')
  await shown(third)
  await expect(page.getByText(`2 / ${most - 1}`, { exact: true })).toBeVisible()
  await undo(page).click()
  await shown(second)
  // By the menu; the page under it has the same.
  await page.getByRole('button', { name: 'More', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Delete', exact: true }).click()
  await shown(third)
  await page.keyboard.press('Escape')
  await expect(tile(page, second)).toHaveCount(0)
  await expect(tile(page, first)).toHaveCount(1)
})

test('[LIB-034] of a picture with versions: all of it, or the newest version alone', async ({ page, request }) => {
  await makeSheet(request, 'a mill with versions', 1)
  const id = (await sheets(request))[0].pictures[0].id
  await mark(request, id, { picked: true })
  const { finish } = await (await request.get('/nyxdiffusion/options')).json()
  expect((await request.post('/nyxdiffusion/finish', { data: { ids: [id], how: { ...finish, enlarge_only: false } } })).ok()).toBe(true)
  await settled(request)
  const versions = async () => (await (await request.get(`/nyxdiffusion/picture/versions?id=${id}`)).json()).versions as { id: string }[]
  const [draft, full] = await versions()
  await toLibrary(page)
  // The large view shows the newest: it alone goes, and the draft stands in its place.
  await button(page, id).click()
  await expect(page.locator(`img[src*="${full.id}/full"]`).first()).toBeVisible()
  await expect(page.getByRole('button', { name: 'More', exact: true })).toBeVisible()
  await page.keyboard.press('Delete')
  await expect(asks(page)).toContainText('Delete “Seed')
  await expect(asks(page).getByRole('radio', { name: 'The picture and its versions (1)' })).toBeChecked()
  await asks(page).getByRole('radio', { name: 'Only this version' }).click()
  await asks(page).getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(page.locator(`img[src*="${draft.id}/full"]`).first()).toBeVisible()
  expect(await versions()).toHaveLength(1)
  await undo(page).click()
  await expect(page.locator(`img[src*="${full.id}/full"]`).first()).toBeVisible()
  await page.keyboard.press('Escape')
  // All of it, from its tile.
  await button(page, id).focus()
  await page.keyboard.press('Delete')
  await expect(asks(page).getByRole('radio', { name: 'Only the newest version' })).toBeVisible()
  await asks(page).getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(tile(page, id)).toHaveCount(0)
  await undo(page).click()
  await expect(tile(page, id).getByRole('button', { name: '2 versions: open them' })).toBeVisible()
  expect((await versions()).map((one) => one.id)).toEqual([draft.id, full.id])
  await mark(request, id, { picked: false })
})

test('[LIB-035] the menu of a picture deletes in Results and in the library; that of the tray does not', async ({ page, request }) => {
  await makeSheet(request, 'three jugs on a shelf', 3)
  const [one, two] = (await sheets(request))[0].pictures.map((picture: { id: string }) => picture.id)
  await mark(request, one, { picked: true })
  await open(page)
  await results(page)
  const menu = page.locator('[data-picture-menu]')
  await page.locator('footer button').filter({ has: page.locator(`img[src*="${one}/"]`) }).first().click({ button: 'right' })
  await expect(menu.getByRole('menuitem', { name: 'Remove from tray' })).toBeVisible()
  await expect(menu.getByRole('menuitem', { name: 'Delete' })).toHaveCount(0)
  await page.keyboard.press('Escape')
  const inResults = page.locator(`img[src*="${two}/"]`).first()
  await inResults.click({ button: 'right', force: true })
  await menu.getByRole('menuitem', { name: 'Delete' }).click()
  await expect(page.locator(`img[src*="${two}/"]`)).toHaveCount(0)
  await undo(page).click()
  await expect(inResults).toBeVisible()
  await goTo(page, 'Library')
  await button(page, two).click({ button: 'right' })
  await menu.getByRole('menuitem', { name: 'Pick', exact: true }).click()
  await expect(tile(page, two).getByLabel('Picked', { exact: true })).toBeVisible()
  await button(page, two).click({ button: 'right' })
  await menu.getByRole('menuitem', { name: 'Delete' }).click()
  await expect(tile(page, two)).toHaveCount(0) // one alone, picked or not: at once, with Undo
  await undo(page).click()
  await expect(tile(page, two).getByLabel('Picked', { exact: true })).toBeVisible()
  await mark(request, one, { picked: false })
  await mark(request, two, { picked: false })
})

test('[SAFE-026] a version made while the question stood is asked about before it goes too', async ({ page, request }) => {
  const [id] = await pictures(request, 1, 'newer')
  const { finish } = await (await request.get('/nyxdiffusion/options')).json()
  const version = async () => {
    expect((await request.post('/nyxdiffusion/finish', { data: { ids: [id], how: { scale: 2, enlarge_only: true, detail: false } } })).ok()).toBe(true)
    // Hires fix keeps the settings it was last pressed with: back to those before, for the files after this one.
    await request.post('/nyxdiffusion/finish/settings', { data: { how: finish } })
    await settled(request)
  }
  await version()
  await toLibrary(page)
  await page.locator('[data-found]').first().getByRole('button', { name: /press to open/ }).focus()
  await page.keyboard.press('Delete')
  await expect(asks(page)).toContainText('The picture and its versions (1)')
  await version()
  await asks(page).getByRole('button', { name: 'Delete', exact: true }).click()
  // Nothing went: the question again, with what is there now.
  await expect(asks(page)).toContainText('Something was changed here since the question.')
  await expect(asks(page)).toContainText('The picture and its versions (2)')
  expect((await request.get(`/nyxdiffusion/image/${id}/full`)).status()).toBe(200)
  await asks(page).getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(asks(page)).toHaveCount(0)
  await expect(notice(page)).toContainText('It is in the Recycle Bin.')
  expect((await request.get(`/nyxdiffusion/image/${id}/full`)).status()).toBe(404)
})

test('[LIB-036] all found are selected and go a part at a time: how far it is, Stop, and those that stayed by name', async ({ page, request }) => {
  await pictures(request, 1, 'many')
  const drafts = Array.from({ length: 1000 }, (_, at) => `p${at}`)
  await page.route('**/nyxdiffusion/library/search', async (route) => {
    if (route.request().postDataJSON().ids) return route.fulfill({ json: { ids: drafts, drafts, imported: [3], total: 1000 } })
    // The thousand has further pages: with one that ends sooner the page counts what there is, and says that.
    const { offset = 0, ...first } = route.request().postDataJSON()
    const answer = await (await route.fetch({ postData: first })).json()
    const shown = answer.pictures.map((one: { id: string }) => (offset ? { ...one, id: `${one.id}-${offset}` } : one))
    return route.fulfill({ json: { ...answer, pictures: shown, total: 1000 } })
  })
  const sent: { ids: string[]; sure?: boolean; undo?: string; look?: boolean }[] = []
  let go: (() => void) | null = null
  let hold = false
  await page.route('**/nyxdiffusion/library/delete', async (route) => {
    const asked = route.request().postDataJSON()
    sent.push(asked)
    if (!asked.sure) return route.fulfill({ json: { ask: { pictures: asked.ids.length, versions: 0, used: 0, picked: 0, busy: 0, forever: false, version: null, name: '', seed: '1' } } })
    if (hold) await new Promise<void>((done) => (go = done))
    const held = asked.ids.includes('p45') ? [{ id: 'p45', why: 'held', name: 'mill.png', seed: '' }] : asked.ids.includes('p90') ? [{ id: 'p90', why: 'busy', name: '', seed: '77' }] : []
    const deleted = asked.ids.filter((id: string) => !held.some((one) => one.id === id))
    return route.fulfill({ json: { deleted, pictures: deleted.length, failed: held, binned: true, undo: 'a'.repeat(32), name: '', seed: '1' } })
  })
  await toLibrary(page)
  const choose = async () => {
    await page.locator('[data-found]').first().getByRole('button').first().click({ modifiers: ['Control'] })
    await bar(page).getByRole('button', { name: 'Select all (1000)' }).click()
    await bar(page).getByRole('button', { name: 'Delete (1000)' }).click()
    await expect(asks(page)).toContainText('Delete 1000 pictures?')
  }
  await choose()
  await expect(bar(page).getByRole('button', { name: 'Reread metadata (1)', includeHidden: true })).toBeVisible()
  await asks(page).getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(notice(page)).toContainText('Deleted: 998 pictures. They are in the Recycle Bin.')
  const wrong = page.getByRole('alert')
  await expect(wrong).toContainText('2 pictures were not deleted: mill.png, Seed 77.')
  await expect(wrong).toContainText('The work in progress uses some of them.')
  await expect(wrong).toContainText('Another program is using their files, or they are read-only.')
  expect(sent[0].look).toBe(true)
  expect(sent).toHaveLength(26)
  expect(sent.slice(1).flatMap((one) => one.ids)).toEqual(drafts)
  expect(sent[1].undo).toBeUndefined()
  expect(sent.slice(2).every((one) => one.undo === 'a'.repeat(32))).toBe(true)
  await expect(bar(page).getByRole('button', { name: 'Delete (2)' })).toBeVisible() // those that stayed are selected still
  await bar(page).getByRole('button', { name: 'Clear the selection' }).click()
  // Stopped: the part being deleted ends, and what is done is said.
  hold = true
  sent.length = 0
  await choose()
  await asks(page).getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(asks(page).getByRole('status')).toHaveText('0 of 1000')
  await expect.poll(() => !!go).toBe(true)
  hold = false
  await asks(page).getByRole('button', { name: 'Stop' }).click()
  go!()
  await expect(asks(page)).toHaveCount(0)
  await expect(notice(page)).toContainText('Stopped. Deleted: 40 pictures.')
  expect(sent).toHaveLength(2)
})

test('[LIB-037] what the bin does not take is asked about apart, of a picture and of a video', async ({ page, request }) => {
  const [one] = await pictures(request, 1, 'forever')
  const ask = { pictures: 1, versions: 0, used: 0, picked: 0, busy: 0, forever: true, version: null, name: 'forever-0.png', seed: '' }
  const sent: { forever?: boolean }[] = []
  await page.route('**/nyxdiffusion/library/delete', (route) => {
    sent.push(route.request().postDataJSON())
    return sent.at(-1)!.forever ? route.continue() : route.fulfill({ json: { ask } })
  })
  await toLibrary(page)
  await button(page, one).focus()
  await page.keyboard.press('Delete')
  await expect(asks(page)).toContainText('Permanently delete “forever-0.png”?')
  await expect(asks(page)).toContainText('The Recycle Bin cannot take it')
  await asks(page).getByRole('button', { name: 'Cancel' }).click()
  await expect(tile(page, one)).toHaveCount(1)
  expect(sent).toHaveLength(1)
  await button(page, one).focus()
  await page.keyboard.press('Delete')
  await asks(page).getByRole('button', { name: 'Delete permanently' }).click()
  await expect(tile(page, one)).toHaveCount(0)
  expect((await request.post('/nyxdiffusion/video', { data: { prompt: 'a slow river', model: 'fake-video.safetensors', count: 1, seed: 9100, seconds: 1, fast: true } })).ok()).toBe(true)
  await settled(request)
  await open(page)
  await goTo(page, 'Video')
  const film = page.locator('[data-film]').first()
  const id = await film.getAttribute('data-film')
  await film.focus()
  await page.keyboard.press('Delete')
  await expect(asks(page)).toContainText('Permanently delete')
  await asks(page).getByRole('button', { name: 'Delete permanently' }).click()
  await expect(page.locator(`[data-film="${id}"]`)).toHaveCount(0)
})

test('[LIB-049] with no copy for Undo either, the question says that nothing brings it back', async ({ page, request }) => {
  const [one] = await pictures(request, 1, 'forever')
  const ask = { pictures: 1, versions: 0, used: 0, picked: 0, busy: 0, forever: true, version: null, name: 'forever-0.png', seed: '' }
  const sent: { forever?: boolean; lost?: boolean }[] = []
  await page.route('**/nyxdiffusion/library/delete', (route) => {
    const asked = route.request().postDataJSON()
    sent.push(asked)
    return asked.lost ? route.continue() : route.fulfill({ json: { ask: { ...ask, lost: !!asked.forever } } })
  })
  await toLibrary(page)
  await button(page, one).focus()
  await page.keyboard.press('Delete')
  await expect(asks(page)).toContainText('Only Undo, right after deleting, brings it back.')
  await asks(page).getByRole('button', { name: 'Delete permanently' }).click()
  await expect(asks(page)).toContainText('Deleting it now is permanent.')
  await expect(asks(page)).not.toContainText('Only Undo')
  await expect(tile(page, one)).toHaveCount(1)
  await asks(page).getByRole('button', { name: 'Delete permanently' }).click()
  await expect(tile(page, one)).toHaveCount(0)
  expect(sent.map((one) => [!!one.forever, !!one.lost])).toEqual([[false, false], [true, false], [true, true]])
})

test('[LIB-038] work on it that was not kept is named first, and one deleted leaves Fix', async ({ page, request }) => {
  const [other, one] = await pictures(request, 2, 'work')
  // With another one on the tray, which Fix goes on to.
  await mark(request, other, { picked: true })
  await mark(request, one, { picked: true })
  await toLibrary(page)
  await tile(page, one).hover()
  await tile(page, one).getByRole('button', { name: 'Fix', exact: true }).click()
  await page.getByRole('group', { name: 'Tool of the Fix station' }).getByRole('button', { name: 'Adjust', exact: true }).click()
  const slider = page.getByRole('slider', { name: 'Temperature', exact: true })
  await slider.focus()
  for (let at = 0; at < 5; at++) await page.keyboard.press('ArrowRight')
  await goTo(page, 'Library')
  await button(page, one).focus()
  await page.keyboard.press('Delete')
  await expect(asks(page)).toContainText('Unsaved work on it goes too:')
  await asks(page).getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(tile(page, one)).toHaveCount(0)
  await undo(page).click()
  await expect(tile(page, one)).toHaveCount(1)
  // Open in Fix and deleted from the large view over it: Fix goes on without it, and nothing is held of it.
  await goTo(page, 'Fix')
  await expect(page.getByRole('slider', { name: 'Temperature', exact: true })).toBeVisible()
  // By its own picture: other files may have left some on the tray.
  await page.locator('footer button').filter({ has: page.locator(`img[src*="${one}/"]`) }).first().click({ button: 'right' })
  await page.locator('[data-picture-menu]').getByRole('menuitem', { name: 'View large' }).click()
  await expect(page.locator(`img[src*="${one}/full"]`).first()).toBeVisible()
  await page.keyboard.press('Delete')
  await expect(asks(page)).toContainText('Unsaved work on it goes too:')
  await asks(page).getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(asks(page)).toHaveCount(0)
  await expect(page.locator(`img[src*="${one}/"]`)).toHaveCount(0)
  await undo(page).click()
  await expect.poll(async () => (await found(request)).pictures.some((each: { id: string }) => each.id === one)).toBe(true)
  await mark(request, one, { picked: false })
  await mark(request, other, { picked: false })
})

test('[LIB-039] a picture of an old batch opens with all a new one has, by the buttons and by the keys', async ({ page, request }) => {
  const words = 'a windmill of LIB-039\nNegative prompt: fog\nSteps: 9, Sampler: Euler a, Seed: 4, Size: 64x64'
  expect((await request.post('/nyxdiffusion/import?name=old.png', { data: png(3, words) })).ok()).toBe(true)
  const id = (await found(request)).pictures[0].id
  await pictures(request, 14, 'newer')
  expect((await sheets(request)).flatMap((sheet) => sheet.pictures).some((one) => one.id === id)).toBe(false)
  const state = async () => {
    const { picked, rejected } = (await found(request, { words: 'a windmill of LIB-039' })).pictures[0]
    return { picked: !!picked, rejected: !!rejected }
  }
  await toLibrary(page)
  await page.getByRole('textbox', { name: 'Prompt' }).fill('a windmill of LIB-039')
  await expect(page.locator('[data-found]')).toHaveCount(1)
  // The menu of the right button marks it, and the tile shows that.
  await button(page, id).click({ button: 'right' })
  const menu = page.locator('[data-picture-menu]')
  await expect(menu.getByRole('menuitem', { name: 'More like this' })).toBeVisible()
  await menu.getByRole('menuitem', { name: 'Reject', exact: true }).click()
  await expect.poll(state).toEqual({ picked: false, rejected: true })
  await button(page, id).click()
  const rejects = page.getByRole('button', { name: /^Rejected/ })
  await expect(rejects).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('x')
  await expect(page.getByRole('button', { name: /^Reject/ })).toHaveAttribute('aria-pressed', 'false')
  await expect.poll(state).toEqual({ picked: false, rejected: false })
  await page.keyboard.press('p')
  await expect(page.getByRole('button', { name: /^Picked/ })).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(state).toEqual({ picked: true, rejected: false })
  await page.getByRole('button', { name: 'How it was made' }).click()
  await expect(page.getByRole('dialog', { name: 'How it was made' })).toContainText('a windmill of LIB-039')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'More', exact: true }).click()
  await expect(page.getByRole('menuitem', { name: 'Save as a recipe' })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: 'Use as a reference' })).toBeVisible()
  await page.keyboard.press('Escape')
  await page.keyboard.press('p')
  await expect.poll(state).toEqual({ picked: false, rejected: false })
  // A mark the library did not take is taken back on the page.
  await page.route('**/nyxdiffusion/mark', (route) => route.fulfill({ status: 500, json: { error: 'The disk is full.' } }))
  await page.keyboard.press('x')
  await expect(page.getByRole('alert')).toContainText('The disk is full.')
  await expect(page.getByRole('button', { name: /^Reject/ })).toHaveAttribute('aria-pressed', 'false')
  await page.unroute('**/nyxdiffusion/mark')
  const asked = page.waitForRequest('**/nyxdiffusion/sheet')
  await page.keyboard.press('m')
  expect((await asked).postDataJSON().like.id).toBe(id)
  await settled(request)
  await page.keyboard.press('f')
  await expect(page.getByRole('group', { name: 'Tool of the Fix station' })).toBeVisible()
  await expect(page.locator(`img[src*="${id}/"]`).first()).toBeVisible()
  await mark(request, id, { picked: false })
})

test('[LIB-040] a picture is copied and shown in its folder: the very version, and chosen words stay words', async ({ page, request, context }) => {
  const [id] = await pictures(request, 1, 'copied')
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await toLibrary(page)
  await inApp(page)
  const menu = page.locator('[data-picture-menu]')
  // In the smallest window all of the menu is there, without scrolling.
  await page.setViewportSize({ width: 1000, height: 700 })
  await button(page, id).click({ button: 'right' })
  await expect(menu.getByRole('menuitem', { name: 'Delete' })).toBeInViewport({ ratio: 1 })
  await expect(menu.getByRole('menuitem', { name: 'View large' })).toBeInViewport({ ratio: 1 })
  expect(await menu.evaluate((box) => box.scrollHeight <= box.clientHeight)).toBe(true)
  await menu.getByRole('menuitem', { name: 'Show in folder' }).click()
  expect(await page.evaluate(() => (window as unknown as { nyxAsked: unknown[] }).nyxAsked.filter((one) => (one as string[])[0] === 'show_picture'))).toEqual([['show_picture', { id }]])
  const size = () =>
    page.evaluate(async () => {
      const [item] = await navigator.clipboard.read()
      if (!item?.types.includes('image/png')) return item?.types ?? []
      const { width, height } = await createImageBitmap(await item.getType('image/png'))
      return [width, height]
    })
  await button(page, id).click({ button: 'right' })
  await menu.getByRole('menuitem', { name: 'Copy picture' }).click()
  await expect(notice(page)).toContainText('Picture copied.')
  expect(await size()).toEqual([64, 64])
  await page.evaluate(() => navigator.clipboard.writeText('before'))
  await button(page, id).click()
  await expect(page.locator(`img[src*="${id}/full"]`).first()).toBeVisible()
  // Words chosen in How it was made are copied as they are elsewhere.
  await page.getByRole('button', { name: 'How it was made' }).click()
  await page.getByRole('dialog', { name: 'How it was made' }).getByRole('heading').first().selectText()
  await page.keyboard.press('Control+c')
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('How it was made')
  await page.evaluate(() => window.getSelection()?.removeAllRanges())
  await page.keyboard.press('Control+c')
  await expect.poll(size).toEqual([64, 64])
  // No clipboard for pictures here: said, with what to do.
  await page.evaluate(() => (navigator.clipboard.write = () => Promise.reject(new Error('no'))))
  await page.keyboard.press('Control+c')
  await expect(page.getByRole('alert')).toContainText('The picture could not be copied. Download it instead.')
  // In a browser there is no folder to show.
  await page.evaluate(() => delete (window as unknown as { __TAURI__?: unknown }).__TAURI__)
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await button(page, id).click({ button: 'right' })
  await expect(menu.getByRole('menuitem', { name: 'Copy picture' })).toBeVisible()
  await expect(menu.getByRole('menuitem', { name: 'Show in folder' })).toHaveCount(0)
})
