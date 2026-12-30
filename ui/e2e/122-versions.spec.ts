import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

import { makeSheet, notice, open, results, settled, sheets } from './helpers'

// The versions of a picture: an older one on top again from the large view, Undo after Keep, and
// Hires fix made again from what the first one was made from.

test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

type Version = { id: string; made: string; tool: string; from: string; again?: boolean; width: number; height: number }
const versionsOf = async (request: APIRequestContext, id: string) => (await (await request.get(`/nyxdiffusion/picture/versions?id=${id}`)).json()).versions as Version[]
const undo = (page: Page) => page.getByRole('button', { name: 'Undo', exact: true }).last()

/** One new picture in the tray, and nothing else in it. */
async function picked(request: APIRequestContext, prompt: string) {
  const { tray } = await (await request.get('/nyxdiffusion/library')).json()
  for (const one of tray) await request.post('/nyxdiffusion/mark', { data: { id: one.id, picked: false } })
  await makeSheet(request, prompt, 1)
  const { id } = (await sheets(request))[0].pictures[0]
  expect((await request.post('/nyxdiffusion/mark', { data: { id, picked: true } })).ok()).toBe(true)
  return id
}

/** The picture turned a quarter round, kept by Crop: a version made without the engine. */
async function turned(page: Page, id: string) {
  await page.addInitScript(`sessionStorage.setItem('nyxdiffusion.begun', '1'); window.localStorage.setItem('nyxdiffusion.station', JSON.stringify({ station: 'fix', fixing: '${id}' }))`)
  await open(page)
  await page.getByRole('group', { name: 'Tool of the Fix station' }).getByRole('button', { name: 'Crop', exact: true }).click()
  await page.getByRole('button', { name: 'Rotate left' }).click()
  await page.locator('header').getByRole('button', { name: 'Keep', exact: true }).click()
  await expect(notice(page)).toContainText('Kept.')
}

test('[FIX-038] Undo after Keep puts the version before on top again and deletes nothing', async ({ page, request }) => {
  const id = await picked(request, 'a kite over a field')
  await turned(page, id)
  const [draft, crop] = await versionsOf(request, id)
  expect([draft.made, crop.made, crop.tool]).toEqual(['draft', 'fixed', 'frame'])
  await undo(page).click()
  await expect(notice(page)).toContainText('The version before it is the current one again. The one kept stays among the versions.')
  const list = await versionsOf(request, id)
  expect(list.map((one) => [one.made, !!one.again])).toEqual([['draft', false], ['fixed', false], ['draft', true]])
  expect([list[2].width, list[2].height]).toEqual([draft.width, draft.height])
  // The station goes on from the version on top.
  await expect(page.locator('[data-frame-size]')).toHaveAttribute('data-frame-size', `${draft.width} × ${draft.height}`)
  await expect.poll(async () => (await (await request.get('/nyxdiffusion/library')).json()).tray.find((one: { id: string }) => one.id === id).final).toBe(list[2].id)
})

test('[FIX-039] the version menu of the large view makes an older version the current one', async ({ page, request }) => {
  const id = await picked(request, 'a pier at dusk')
  await turned(page, id)
  await page.evaluate(() => window.localStorage.removeItem('nyxdiffusion.station'))
  await results(page)
  await page.locator(`[data-picture="${id}"], [data-id="${id}"]`).or(page.getByRole('button', { name: /^Seed / })).first().hover()
  await page.keyboard.press('v')
  const viewer = page.getByRole('dialog', { name: 'Picture, large' })
  await expect(viewer).toBeVisible()
  await expect.poll(async () => { await page.keyboard.press('b'); return viewer.getByText('Before', { exact: true }).count() }).toBe(1)
  await viewer.getByRole('button', { name: 'Draft', exact: true }).click()
  const menu = viewer.getByRole('menu', { name: 'Put beside it' })
  const make = menu.getByRole('menuitem', { name: 'Make “Draft” the current version' })
  // The keyboard reaches it after the versions.
  await page.keyboard.press('ArrowDown')
  await expect(make).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(notice(page)).toContainText('Draft is the current version again. Nothing was deleted.')
  const list = await versionsOf(request, id)
  expect(list.map((one) => one.made)).toEqual(['draft', 'fixed', 'draft'])
  // The two stay side by side: the new one, and the one it was put over.
  await expect(viewer.locator(`img[src*="${list[2].id}"]`).first()).toBeVisible()
  await expect(viewer.getByRole('button', { name: 'Fixed · Crop' })).toBeVisible()
  await viewer.getByRole('button', { name: 'Fixed · Crop' }).click()
  await expect(menu.getByRole('menuitemradio', { name: /Draft · 2/ })).toContainText('put on top again')
  await expect(menu.getByRole('menuitem', { name: 'Make “Fixed · Crop” the current version' })).toBeVisible()
})

test('[FIX-043] Hires fix again from the menu: with the settings of now, from the picture it was first made from', async ({ page, request }) => {
  const id = await picked(request, 'a stone bridge')
  await open(page)
  await results(page)
  const tile = page.getByRole('main').getByRole('button', { name: /^Seed / }).first()
  const panel = page.getByRole('dialog', { name: 'Hires fix' })
  // A file before this one may have left another size in the form.
  const [size] = await versionsOf(request, id)
  const press = async (name: string, scale: string) => {
    await tile.click({ button: 'right' })
    await page.getByRole('menuitem', { name, exact: true }).click()
    await panel.getByRole('spinbutton', { name: 'Upscale by' }).fill(scale)
    await page.keyboard.press('Tab')
    await expect(panel).toContainText(`${size.width * Number(scale)} × ${size.height * Number(scale)}`)
    await panel.getByRole('button', { name: 'Hires fix', exact: true }).click()
    await expect(panel).toHaveCount(0)
    await settled(request)
  }
  const { finish } = await (await request.get('/nyxdiffusion/options')).json()
  await press('Hires fix…', '2')
  await expect.poll(async () => (await versionsOf(request, id)).length).toBe(2)
  // Off the tray, and the tray empty: the settings are to be had all the same.
  await request.post('/nyxdiffusion/mark', { data: { id, picked: false } })
  await page.reload()
  await results(page)
  await expect(page.getByRole('button', { name: /^Hires fix: / })).toHaveCount(0)
  await press('Hires fix again…', '1.5')
  await expect.poll(async () => (await versionsOf(request, id)).length).toBe(3)
  const [draft, first, second] = await versionsOf(request, id)
  expect([first.from, second.from]).toEqual([draft.id, draft.id])
  expect([first.width, second.width]).toEqual([draft.width * 2, draft.width * 1.5])
  // The settings of Hires fix as they were, for the files after this one.
  expect((await request.post('/nyxdiffusion/finish/settings', { data: { how: finish } })).ok()).toBe(true)
})

test('[FIX-061] a turn pressed before the picture is there is not lost without a word', async ({ page, request }) => {
  const id = await picked(request, 'a slow river')
  let there = () => {}
  const waits = new Promise<void>((go) => { there = go })
  await page.route(`**/image/${id}/full*`, async (route) => {
    await waits
    await route.continue()
  })
  await page.addInitScript(`sessionStorage.setItem('nyxdiffusion.begun', '1'); window.localStorage.setItem('nyxdiffusion.station', JSON.stringify({ station: 'fix', fixing: '${id}' }))`)
  await open(page)
  await page.getByRole('group', { name: 'Tool of the Fix station' }).getByRole('button', { name: 'Crop', exact: true }).click()
  const left = page.getByRole('button', { name: 'Rotate left' })
  await expect(left).toBeDisabled()
  await expect(page.getByRole('button', { name: 'Rotate right' })).toBeDisabled()
  there()
  await left.click()
  await expect(undo(page)).toBeEnabled()
})

test('[FIX-040] a version deleted meanwhile is said, not made current', async ({ page, request }) => {
  const id = await picked(request, 'a quiet harbour')
  await page.route('**/nyxdiffusion/picture/current', (route) => route.fulfill({ status: 404, json: { error: 'That version is no longer in the library.' } }))
  await turned(page, id)
  await undo(page).click()
  await expect(page.getByText('That version is no longer in the library.')).toBeVisible()
  expect((await versionsOf(request, id)).length).toBe(2)
  await settled(request)
})
