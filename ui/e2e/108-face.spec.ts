import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

import { goTo, open, results, settled, sheets, withTheModelInUse } from './helpers'

/* A face taken from a reference image: which one is followed is always shown, and nothing else is
 * taken for the face without the user's word. The fake engine has no detector: what it would find
 * is given here. */

const CARD = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABgAAAAgCAIAAACHPC9vAAAAQUlEQVR4nGM8YaPBQA3ARBVTGEYNGpqBzYIppLHlBDE6b/hY0MRFTKMGEQSjYUQYjIbRiA4jxtEKkiAYfLFGNYMAVq8FmcVXzlIAAAAASUVORK5CYII=',
  'base64',
)
const LEFT = [0.1, 0.1, 0.4, 0.325]
const RIGHT = [0.6, 0.2, 0.8, 0.35]
const side = (page: Page) => page.locator('[data-tool-panel] aside')

test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

async function picture(request: APIRequestContext, more = {}) {
  const { settings } = await (await request.get('/nyxdiffusion/options')).json()
  expect((await request.post('/nyxdiffusion/sheet', { data: { request: { ...settings, prompt: 'a portrait', count: 1, width: 512, height: 768, seed: 77, cards: [], refs: [], controls: [], regions: null, ...more } } })).ok()).toBe(true)
  await settled(request)
  const id = (await sheets(request))[0].pictures[0].id
  const { tray } = await (await request.get('/nyxdiffusion/library')).json()
  for (const entry of tray) await request.post('/nyxdiffusion/mark', { data: { id: entry.id, picked: false } })
  await request.post('/nyxdiffusion/mark', { data: { id, picked: true } })
  return id
}
const card = async (request: APIRequestContext, name: string) =>
  (await (await request.post(`/nyxdiffusion/references/add?name=${name}.png`, { data: CARD })).json()).card.id as string

/** Inpaint on a picture, on an engine that can put a face on; the faces of each card as told. */
async function inpaint(page: Page, id: string, faces: Record<string, number[][]>, detector = true) {
  await page.route('**/nyxdiffusion/options*', async (route) => {
    const response = await route.fetch()
    const options = await response.json()
    options.repaint.face = { can: true, strength: 0.8 }
    await route.fulfill({ response, json: options })
  })
  await page.route('**/nyxdiffusion/references/faces*', (route) =>
    route.fulfill({ json: { faces: faces[new URL(route.request().url()).searchParams.get('ref') ?? ''] ?? [], detector } }))
  await page.addInitScript((kept) => { sessionStorage.setItem('nyxdiffusion.begun', '1'); localStorage.setItem('nyxdiffusion.station', JSON.stringify(kept)) }, { station: 'fix', fixing: id })
  await page.setViewportSize({ width: 1600, height: 1000 })
  await open(page)
  await page.getByRole('group', { name: 'Tool of the Fix station' }).getByRole('button', { name: 'Inpaint', exact: true }).click()
  await side(page).getByRole('radio', { name: 'Another face' }).click()
}
async function paint(page: Page) {
  const box = (await page.locator('[data-canvas] img').first().boundingBox())!
  await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.3)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.4, { steps: 5 })
  await page.mouse.up()
}

test('[FIX-031] of several faces the one followed is shown and can be changed; none is said, never the whole picture taken in silence', async ({ page, request }) => {
  const id = await picture(request)
  const two = await card(request, 'two-people')
  const none = await card(request, 'no-face')
  const sent: Record<string, unknown>[] = []
  await page.route('**/nyxdiffusion/fix/repaint', async (route) => {
    sent.push(route.request().postDataJSON())
    await route.fulfill({ status: 400, json: { error: 'enough' } })
  })
  await inpaint(page, id, { [two]: [LEFT, RIGHT] })
  await paint(page)
  const go = side(page).getByRole('button', { name: /^Put the face on/ })

  await side(page).getByRole('button', { name: 'two-people' }).click()
  const which = side(page).getByRole('radiogroup', { name: 'Which face of two-people' })
  await expect(which.getByRole('radio', { name: 'Face 1' })).toBeChecked()
  await which.getByRole('radio', { name: 'Face 2' }).click()
  await expect(which.getByRole('radio', { name: 'Face 2' })).toBeChecked()
  await go.click()
  await expect.poll(() => sent.length).toBe(1)
  expect(sent[0]).toMatchObject({ face: two, face_box: RIGHT })

  // No face there: the button waits for the user's word.
  await side(page).getByRole('button', { name: 'no-face' }).click()
  await expect(side(page)).toContainText('No face was found on this picture.')
  await expect(go).toBeDisabled()
  await side(page).getByRole('button', { name: 'Use the whole picture' }).click()
  await expect(side(page)).toContainText('The whole picture is taken for the face.')
  await go.click()
  await expect.poll(() => sent.length).toBe(2)
  expect(sent[1]).toMatchObject({ face: none, face_box: [0, 0, 1, 1] })
})

test('[FIX-031] with no detector the set that finds faces is offered', async ({ page, request }) => {
  const id = await picture(request)
  const one = await card(request, 'somebody')
  await inpaint(page, id, {}, false)
  await side(page).getByRole('button', { name: 'somebody' }).click()
  await expect(side(page)).toContainText('There is nothing here to find a face with.')
  await expect(side(page).getByRole('button', { name: /^Find faces/ })).toBeVisible()
  await expect(side(page).getByRole('button', { name: /^Put the face on/ })).toBeDisabled()
  expect(one).toBeTruthy()
})

test('[GEN-068] a finished picture says whether its character reference was followed, and tiles say it beforehand', async ({ page, request }) => {
  const ref = await card(request, 'heroine')
  const id = await picture(request, { refs: [{ id: ref, kind: 'character', weight: 1 }] })
  const kept = (await (await request.get('/nyxdiffusion/options')).json()).finish
  try {
    await request.post('/nyxdiffusion/finish/settings', { data: { how: { ...kept, tiles: true } } })
    await open(page)
    await page.getByRole('button', { name: /^Hires fix: / }).click()
    await expect(page.getByText('1 of the 1 picked follows a character reference, which tiles cannot do.')).toBeVisible()
    for (const [tiles, words] of [[true, /character not followed: Tiled Hires fix/], [false, /character followed/]] as const) {
      expect((await request.post('/nyxdiffusion/finish', { data: { ids: [id], how: { ...kept, tiles } } })).ok()).toBe(true)
      await settled(request)
      await page.reload()
      await results(page)
      await page.getByRole('main').locator('.tile-box').first().locator('[data-tile]').dblclick()
      await page.getByRole('dialog', { name: 'Picture, large' }).getByRole('button', { name: 'How it was made' }).click()
      await expect(page.getByRole('dialog', { name: 'How it was made' })).toContainText(words)
    }
  } finally {
    await request.post('/nyxdiffusion/finish/settings', { data: { how: kept } })
  }
})

test('[GEN-070] Face among the reference images: the face found is followed and shown, one of several is chosen, none waits for a word', async ({ page, request }) => {
  const [two, none] = [await card(request, 'both-of-them'), await card(request, 'empty-street')]
  const sent: { refs: unknown[] }[] = []
  await page.route('**/nyxdiffusion/sheet', async (route) => {
    sent.push(route.request().postDataJSON().request)
    await route.fulfill({ status: 400, json: { error: 'enough' } })
  })
  await page.route('**/nyxdiffusion/references/faces*', (route) =>
    route.fulfill({ json: { faces: new URL(route.request().url()).searchParams.get('ref') === two ? [LEFT, RIGHT] : [], detector: true } }))
  await page.setViewportSize({ width: 1600, height: 1000 })
  await open(page)
  await goTo(page, 'Generate')
  await page.getByRole('button', { name: /^Reference images/ }).click()
  const panel = page.locator('[data-chosen-references]')
  const kind = (name: string) => panel.getByRole('combobox', { name: `What of ${name} is followed` })
  await page.getByRole('button', { name: 'both-of-them: press to use it' }).click()
  await kind('both-of-them').click()
  await page.getByRole('option', { name: 'Face', exact: true }).click()
  const which = panel.getByRole('radiogroup', { name: 'Which face of both-of-them' })
  await expect(which.getByRole('radio', { name: 'Face 1' })).toBeChecked()
  await which.getByRole('radio', { name: 'Face 2' }).click()
  await page.getByRole('textbox', { name: 'Prompt', exact: true }).fill('in a cafe')
  const go = page.getByRole('button', { name: /^Generate / })
  await go.click()
  await expect.poll(() => sent.length).toBe(1)
  expect(sent[0].refs).toEqual([{ id: two, kind: 'face', weight: 1, box: RIGHT }])

  // The kind changed: no part of the picture is left behind.
  await kind('both-of-them').click()
  await page.getByRole('option', { name: 'Character', exact: true }).click()
  await go.click()
  await expect.poll(() => sent.length).toBe(2)
  expect(sent[1].refs).toEqual([{ id: two, kind: 'character', weight: 1 }])

  await page.getByRole('button', { name: 'empty-street: press to use it' }).click()
  await kind('empty-street').click()
  await page.getByRole('option', { name: 'Face', exact: true }).click()
  await expect(panel).toContainText('No face was found on this picture.')
  await expect(go).toBeDisabled()
  await panel.getByRole('button', { name: 'Use the whole picture' }).click()
  await go.click()
  await expect.poll(() => sent.length).toBe(3)
  expect(sent[2].refs[1]).toEqual({ id: none, kind: 'face', weight: 1, box: [0, 0, 1, 1] })
})

test('[GEN-071] a model that reads the reference itself has no weight, and the words it is told are shown; one with no way says which have', async ({ page, request }) => {
  await withTheModelInUse(request)
  const one = await card(request, 'a-neighbour')
  let family = 'flux2klein'
  let ways: unknown[] = ['character', 'face'].map((kind) => ({ kind, with: 'itself', weight: false, words: 'The person is the one in the reference image.' }))
  await page.route(/\/nyxdiffusion\/references(\?|$)/, async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...(await response.json()), ways } })
  })
  await page.route('**/nyxdiffusion/references/faces*', (route) => route.fulfill({ json: { faces: [LEFT], detector: true } }))
  await page.route('**/nyxdiffusion/options*', async (route) => {
    const response = await route.fetch()
    const options = await response.json()
    options.modelDefaults = { ...options.modelDefaults, [options.model]: { family, steps: 8, cfg: 1, sampler: 'euler', scheduler: 'simple', width: 1024, height: 1024 } }
    await route.fulfill({ response, json: options })
  })
  await open(page)
  await goTo(page, 'Generate')
  await page.getByRole('button', { name: /^Reference images/ }).click()
  await page.getByRole('button', { name: 'a-neighbour: press to use it' }).click()
  const panel = page.locator('[data-chosen-references]')
  await expect(panel).toContainText('Added to the prompt: “The person is the one in the reference image.”')
  await expect(panel.getByRole('slider')).toHaveCount(0)
  const skin = 'Dark skin of a drawn character can come out lighter: name its color in the prompt.'
  await expect(panel).toContainText(skin)
  const others = 'To follow the face alone, use a FLUX.2 Klein, FLUX.3 Klein, Qwen-Image 2.1, Ideogram 4.6 or Krea 2 model.'
  await expect(panel).not.toContainText(others)
  // A model with a Character way and none for the face says which models have one.
  ways = [{ kind: 'character', with: 'its own attention' }]
  family = 'zimage'
  await page.reload()
  await goTo(page, 'Generate')
  await expect(panel).toContainText(others)
  await expect(panel).not.toContainText(skin)
  await expect(panel.getByRole('slider')).toHaveCount(1)
  ways = []
  await page.reload()
  await goTo(page, 'Generate')
  await page.getByRole('button', { name: /^Reference images/ }).click()
  await expect(page.getByText(/^This model cannot use reference images/)).toBeVisible()
  expect(one).toBeTruthy()
})

test('[FIX-085] Escape in the picker of the face closes the picker alone; the next one closes Fix, and the mask is there on coming back', async ({ page, request }) => {
  const id = await picture(request)
  await inpaint(page, id, {})
  await paint(page)
  const undo = page.getByRole('button', { name: /^Undo/ }).first()
  await expect(undo).toBeEnabled()
  await side(page).getByRole('button', { name: 'Add…', exact: true }).click()
  const picker = page.getByRole('dialog', { name: 'The face of' })
  await expect(picker).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(picker).toHaveCount(0)
  await page.waitForTimeout(200)
  await expect(side(page).getByRole('radio', { name: 'Another face' })).toBeVisible()
  await expect(undo).toBeEnabled()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('group', { name: 'Tool of the Fix station' })).toHaveCount(0)
  await goTo(page, 'Fix')
  await expect(undo).toBeEnabled()
})

test('[FIX-086] Escape closes a menu open over a tool of Fix, not the tool under it', async ({ page, request }) => {
  const id = await picture(request)
  await inpaint(page, id, {})
  const tools = page.getByRole('group', { name: 'Tool of the Fix station' })
  const closed: string[] = []
  for (const name of ['Anatomy', 'Inpaint', 'Outpaint', 'img2img', 'Relight', 'Text']) {
    if (!(await tools.isVisible())) await goTo(page, 'Fix')
    await tools.getByRole('button', { name, exact: true }).click()
    await page.getByRole('button', { name: 'Clear the tray' }).click()
    await expect(page.getByRole('menu')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('menu')).toHaveCount(0)
    await page.waitForTimeout(200)
    if (!(await tools.isVisible())) closed.push(name)
  }
  expect(closed, 'the tools closed with the menu').toEqual([])
})
