import { expect, test } from '@playwright/test'

import { placed } from '../src/lib/meshPlace'
import { current, keptCount, makeSheet, open, putFrame, results, settled, sheets } from './helpers'

// The 3D station on the fake host: a picture in work sent to it from the tray, a sheet of 3D
// models made of it, and one turned in the viewer. The fake host's models are boxes.
test.describe.configure({ mode: 'serial' })

// A page still asking when its test ends must not fail it.
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

test('without Direct3D-V3 there is no finer shape to ask for', async ({ page, request }) => {
  // A stage kept from before, and a picture in work to make a model of.
  await page.addInitScript(() => localStorage.setItem('nyxdiffusion.mesh.form', JSON.stringify({ refine: 1024 })))
  await makeSheet(request, 'a vase', 1)
  const id = (await sheets(request))[0].pictures[0].id
  expect((await request.post('/nyxdiffusion/mark', { data: { id, picked: true } })).ok()).toBe(true)
  await page.route('**/nyxdiffusion/options', async (route) => {
    const answer = await (await route.fetch()).json()
    route.fulfill({ json: { ...answer, mesh: { ...answer.mesh, refines: [] } } })
  })
  let sent: Record<string, unknown> | null = null
  await page.route('**/nyxdiffusion/mesh', (route) => {
    sent = route.request().postDataJSON()
    route.fulfill({ status: 400, json: { error: 'stopped here' } })
  })
  await open(page)
  await page.getByRole('navigation', { name: 'Stations' }).getByRole('button', { name: '3D', exact: true }).click()
  const form = page.getByRole('complementary', { name: 'The 3D model to make' })
  await expect(form.getByRole('combobox', { name: 'Face count' })).toBeVisible()
  await expect(form.getByRole('combobox', { name: 'Finer shape' })).toHaveCount(0)
  // The stage kept from before is not sent once it is not there.
  await form.getByRole('group', { name: 'From the picture' }).getByRole('button').click()
  await page.getByRole('dialog', { name: 'From the picture' }).getByRole('button').filter({ has: page.locator(`img[src*="${id}"]`) }).click()
  await form.getByRole('button', { name: /^Generate/ }).click()
  await expect.poll(() => sent).not.toBeNull()
  expect((sent as unknown as Record<string, unknown>).refine).toBe(0)
})

test('[MESH-007] without a model for 3D only those that are made here are named', async ({ page }) => {
  await page.route('**/nyxdiffusion/options', async (route) => {
    const answer = await (await route.fetch()).json()
    route.fulfill({ json: { ...answer, mesh: { ...answer.mesh, models: [] } } })
  })
  await open(page)
  await page.getByRole('navigation', { name: 'Stations' }).getByRole('button', { name: '3D', exact: true }).click()
  const form = page.getByRole('complementary', { name: 'The 3D model to make' })
  await expect(form).toContainText('Hunyuan 3D 2.1 for the shape alone, TRELLIS.2 and Pixal3D with colours too.')
})

test('[MESH-012] a model of several views asks for the sides of the object, and only it is sent them', async ({ page, request }) => {
  await page.addInitScript(() => localStorage.removeItem('nyxdiffusion.mesh.form'))
  await makeSheet(request, 'a jester', 2)
  const [front, left] = (await sheets(request))[0].pictures.map((one) => one.id)
  for (const id of [front, left]) expect((await request.post('/nyxdiffusion/mark', { data: { id, picked: true } })).ok()).toBe(true)
  await open(page)
  await page.getByRole('navigation', { name: 'Stations' }).getByRole('button', { name: '3D', exact: true }).click()
  const form = page.getByRole('complementary', { name: 'The 3D model to make' })
  await expect(form.getByRole('group', { name: 'Left side' })).toHaveCount(0)
  await form.getByRole('combobox', { name: 'Model' }).click()
  await page.getByRole('option', { name: 'fake-pixal3d-multiview.safetensors' }).click()
  await putFrame(page, 'Front', front)
  await putFrame(page, 'Left side', left)
  await expect(form.getByRole('group', { name: 'Back side' })).toBeVisible()
  const sent = async () => {
    const asked = page.waitForRequest((one) => one.url().endsWith('/nyxdiffusion/mesh') && one.method() === 'POST')
    await form.getByRole('button', { name: /^Generate \d+ 3D models?$/ }).click()
    const body = (await asked).postDataJSON()
    await settled(request)
    return [body.image, body.left, body.back]
  }
  expect(await sent()).toEqual([front, left, undefined])
  // Another model for a while: the sides are not sent to it, and are there again after.
  await form.getByRole('combobox', { name: 'Model' }).click()
  await page.getByRole('option', { name: 'fake-3d.safetensors' }).click()
  expect(await sent()).toEqual([front, undefined, undefined])
  await form.getByRole('combobox', { name: 'Model' }).click()
  await page.getByRole('option', { name: 'fake-pixal3d-multiview.safetensors' }).click()
  await expect(form.getByRole('group', { name: 'Left side' }).locator(`img[src*="${left}"]`)).toHaveCount(1)
})

test('[MESH-014] the other sides belong to their front picture, and come back with it', async ({ page, request }) => {
  await page.addInitScript(() => localStorage.removeItem('nyxdiffusion.mesh.form'))
  await makeSheet(request, 'two jesters', 3)
  const [front, back, other] = (await sheets(request))[0].pictures.map((one) => one.id)
  for (const id of [front, back, other]) expect((await request.post('/nyxdiffusion/mark', { data: { id, picked: true } })).ok()).toBe(true)
  await open(page)
  await page.getByRole('navigation', { name: 'Stations' }).getByRole('button', { name: '3D', exact: true }).click()
  const form = page.getByRole('complementary', { name: 'The 3D model to make' })
  await form.getByRole('combobox', { name: 'Model' }).click()
  await page.getByRole('option', { name: 'fake-pixal3d-multiview.safetensors' }).click()
  const side = form.getByRole('group', { name: 'Back side' }).locator('img')
  // A side put in first goes to the front picture that follows.
  await putFrame(page, 'Back side', back)
  await putFrame(page, 'Front', front)
  await expect(side).toHaveAttribute('src', new RegExp(back))
  await putFrame(page, 'Front', other)
  await expect(side).toHaveCount(0)
  await putFrame(page, 'Front', front)
  await expect(side).toHaveAttribute('src', new RegExp(back))
})

test('a finer shape kept from before that is not here any more reads as off', async ({ page }) => {
  // The fake host has the stages 512 and 1024; 1536 was kept from a setup that had it.
  await page.addInitScript(() => localStorage.setItem('nyxdiffusion.mesh.form', JSON.stringify({ refine: 1536 })))
  await open(page)
  await page.getByRole('navigation', { name: 'Stations' }).getByRole('button', { name: '3D', exact: true }).click()
  const form = page.getByRole('complementary', { name: 'The 3D model to make' })
  await expect(form.getByRole('combobox', { name: 'Finer shape' })).toHaveText('Off')
})

test('a picture in work is made into 3D models and one is looked at', async ({ page, request }) => {
  await page.addInitScript(() => localStorage.removeItem('nyxdiffusion.mesh.form'))
  await makeSheet(request, 'a teapot', 1)
  const id = (await sheets(request))[0].pictures[0].id
  expect((await request.post('/nyxdiffusion/mark', { data: { id, picked: true } })).ok()).toBe(true)
  await open(page)
  await results(page)
  await page.locator('footer').getByRole('button', { name: /^Seed \d+/ }).filter({ has: page.locator(`img[src*="${id}"]`) }).hover()
  await page.locator('[data-tray-panel]').getByRole('button', { name: 'Make 3D', exact: true }).click()
  await expect(current(page)).toHaveText('3D')

  const form = page.getByRole('complementary', { name: 'The 3D model to make' })
  await expect(form.getByRole('group', { name: 'From the picture' }).locator(`img[src*="${id}"]`)).toHaveCount(1)
  await form.getByRole('combobox', { name: 'Face count' }).click()
  await page.getByRole('option', { name: 'All of them' }).click()
  // Finer shape: off at first, the stages there are (the fake host has 512 and 1024) in words.
  const finer = form.getByRole('combobox', { name: 'Finer shape' })
  await expect(finer).toHaveText('Off')
  await finer.click()
  await expect(page.getByRole('option')).toHaveText(['Off', 'Low (512)', 'Medium (1024)'])
  await page.getByRole('option', { name: 'Medium (1024)' }).click()
  await form.getByRole('button', { name: 'Variants: more' }).click()
  // Models of the tests before this one stay in the list.
  const before = await keptCount(request, 'meshes')
  await form.getByRole('button', { name: 'Generate 2 3D models' }).click()
  await settled(request)
  const tiles = page.locator('[data-shape]')
  await expect(tiles).toHaveCount(before + 2)
  await expect(tiles.first()).toContainText('12 faces')

  const { sheets: made } = await (await request.get('/nyxdiffusion/meshes')).json()
  const asked = made[0].pictures[0].params
  expect([asked.image, asked.faces, asked.refine]).toEqual([id, 0, 1024])

  // [MESH-001] The model turns in the page itself, no window over it: the first of the new batch
  // is shown, another one with a click in the list, and the wires stay switched on for it.
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(tiles.first()).toHaveAttribute('aria-pressed', 'true')
  const viewer = page.getByRole('main', { name: '3D model' })
  await expect(viewer.locator('[data-mesh-view]')).toHaveAttribute('data-mesh-view', 'shown', { timeout: 15_000 })
  await expect(viewer.locator('[data-mesh-view]')).toHaveAttribute('data-faces', '12')
  await expect(viewer.locator('canvas')).toBeVisible()
  const wires = viewer.getByRole('button', { name: 'Wires' })
  await wires.click()
  await expect(wires).toHaveAttribute('aria-pressed', 'true')
  const saves = viewer.getByRole('link', { name: 'Save the file' })
  const first = await saves.getAttribute('href')
  await tiles.nth(1).click()
  await expect(tiles.nth(1)).toHaveAttribute('aria-pressed', 'true')
  await expect(saves).not.toHaveAttribute('href', first!)
  await expect(viewer.locator('[data-mesh-view]')).toHaveAttribute('data-mesh-view', 'shown')
  await expect(wires).toHaveAttribute('aria-pressed', 'true')
  await expect(viewer.getByRole('link', { name: 'Save the file' })).toHaveAttribute('href', /\/library\/[0-9a-f]+\/mesh$/)
  await expect(viewer.getByText('Made from this picture')).toBeVisible()

  // Section 3a: the light. The studio's lamps at first; an HDRI fetched from Poly Haven lights
  // the model instead, with the credit Poly Haven asks for; one that cannot be read falls back.
  const view = viewer.locator('[data-mesh-view]')
  await expect(view).toHaveAttribute('data-light', 'studio')
  await expect(viewer.getByRole('link', { name: 'Powered by Poly Haven' })).toHaveCount(0)
  // A Radiance file of 4 × 2 grey pixels (uncompressed: narrower than 8).
  const hdr = Buffer.concat([Buffer.from('#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 2 +X 4\n'), Buffer.from(Array.from({ length: 8 }, () => [128, 128, 128, 129]).flat())])
  const fetched: unknown[] = []
  let listed = [{ id: 'studio_small', resolution: '1k', file: 'studio_small_1k.hdr' }]
  await page.route('**/nyxdiffusion/hdri/list', (route) => route.fulfill({ json: { hdris: listed } }))
  await page.route('**/nyxdiffusion/hdri/file?*', (route) =>
    new URL(route.request().url()).searchParams.get('name') === 'broken_1k.hdr' ? route.fulfill({ body: 'not an hdr' }) : route.fulfill({ body: hdr }))
  await page.route('**/nyxdiffusion/hdri/catalog?*', (route) =>
    route.fulfill({ json: { total: 2, hdris: [{ id: 'studio_small', name: 'Studio Small', categories: ['studio'], tags: [], fetched: ['1k'] },
      { id: 'broken', name: 'Broken', categories: ['outdoor'], tags: [], fetched: [] }] } }))
  await page.route('**/nyxdiffusion/hdri/download', (route) => {
    fetched.push(route.request().postDataJSON())
    return route.fulfill({ json: { id: 'h1', state: 'waiting', kind: 'hdris', model: 'broken', remote: '2k' } })
  })
  await viewer.getByRole('button', { name: 'More light…' }).click()
  const picker = page.getByRole('dialog', { name: 'HDRIs from Poly Haven' })
  await expect(picker.getByRole('link', { name: 'Powered by Poly Haven' })).toHaveAttribute('href', 'https://polyhaven.com')
  await picker.getByRole('listitem', { name: 'Broken' }).getByRole('button', { name: '2k' }).click()
  await expect.poll(() => fetched).toEqual([{ id: 'broken', resolution: '2k' }])
  await picker.getByRole('listitem', { name: 'Studio Small' }).getByRole('button', { name: 'Use 1k' }).click()
  await expect(view).toHaveAttribute('data-light', 'shown')
  await expect(viewer.getByRole('combobox', { name: 'Lighting' })).toHaveText('studio small 1k')
  await expect(viewer.getByRole('link', { name: 'Powered by Poly Haven' })).toBeVisible()

  listed = [...listed, { id: 'broken', resolution: '1k', file: 'broken_1k.hdr' }]
  await page.evaluate(() => localStorage.setItem('nyxdiffusion.mesh.light', 'broken_1k.hdr'))
  // The light kept is read when the station opens again.
  const stations = page.getByRole('navigation', { name: 'Stations' })
  await stations.getByRole('button', { name: 'Audio', exact: true }).click()
  await stations.getByRole('button', { name: '3D', exact: true }).click()
  await expect(view).toHaveAttribute('data-light', 'failed')
  await expect(viewer.getByRole('alert')).toHaveText('That HDRI could not be read; the studio’s lamps are on.')
  await viewer.getByRole('combobox', { name: 'Lighting' }).click()
  await page.getByRole('option', { name: 'Studio lamps' }).click()
  await expect(view).toHaveAttribute('data-light', 'studio')
  await page.evaluate(() => localStorage.removeItem('nyxdiffusion.mesh.light'))

  // The 3D models are not on Pick's sheets.
  const ids = (await sheets(request)).flatMap((sheet) => sheet.pictures.map((picture) => picture.id))
  expect(ids).not.toContain(made[0].pictures[0].id)
})

test('[MESH-008] a new model is shown though the station was left while it was made', async ({ page, request }) => {
  await open(page)
  const station = (name: string) => page.getByRole('navigation', { name: 'Stations' }).getByRole('button', { name, exact: true }).click()
  await station('3D')
  const tiles = page.locator('[data-shape]')
  await expect(tiles.nth(1)).toBeVisible() // counted once the list is read
  const before = await tiles.count()
  expect(before).toBeGreaterThan(1)
  await tiles.nth(1).click()
  await expect(tiles.nth(1)).toHaveAttribute('aria-pressed', 'true')
  const form = page.getByRole('complementary', { name: 'The 3D model to make' })
  await form.getByRole('group', { name: 'From the picture' }).getByRole('button').first().click()
  // Any of them: one that was fixed is shown by its newest version, not by the id of its draft.
  await page.getByRole('dialog', { name: 'From the picture' }).getByRole('button').filter({ has: page.locator('img') }).first().click()
  const asked = page.waitForResponse((answer) => answer.url().endsWith('/nyxdiffusion/mesh') && answer.ok())
  await form.getByRole('button', { name: /^Generate/ }).click()
  await asked
  await station('X/Y/Z plot')
  await settled(request)
  await station('3D')
  await expect.poll(() => tiles.count()).toBeGreaterThan(before)
  await expect(tiles.first()).toHaveAttribute('aria-pressed', 'true')
  // One looked at again since stays.
  await tiles.nth(1).click()
  await station('X/Y/Z plot')
  await station('3D')
  await expect(tiles.nth(1)).toHaveAttribute('aria-pressed', 'true')
})

test('[MESH-004] a model that does not lie around zero is put into the middle of the view', () => {
  const { scale, shift } = placed([10, -4, 2], [13, 0, 2])
  expect(scale).toBeCloseTo(0.4)
  // Where the scaled middle lands.
  ;[11.5, -2, 2].forEach((middle, axis) => expect(middle * scale + shift[axis]).toBeCloseTo(0))
  expect(placed([1, 1, 1], [1, 1, 1]).scale).toBe(2)
})
