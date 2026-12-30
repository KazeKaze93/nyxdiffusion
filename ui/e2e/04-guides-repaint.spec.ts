import { expect, test, type Page } from '@playwright/test'

import { choose, goTo, makeSheet, notice, open, results, settled, sheets } from './helpers'

// Guides (ControlNet units) on Compose, `Keep the pose` in finishing, and Repaint's
// two brushes and switches. The fake host offers two kinds of guide: depth (a reader with one
// setting, two modes) and pose (one mode); it has no inpainting model.
test.describe.configure({ mode: 'serial' })

const CARD = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABgAAAAgCAIAAACHPC9vAAAAQUlEQVR4nGM8YaPBQA3ARBVTGEYNGpqBzYIppLHlBDE6b/hY0MRFTKMGEQSjYUQYjIbRiA4jxtEKkiAYfLFGNYMAVq8FmcVXzlIAAAAASUVORK5CYII=',
  'base64',
)

const panel = (page: Page) => page.locator('aside')

// A page still asking when its test ends must not fail it.
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

test('a guide is added from a card, set, previewed on release and sent with the sheet', async ({ page, request }) => {
  for (const name of ['guide card', 'mask card']) {
    const answer = await request.post(`/nyxdiffusion/references/add?name=${encodeURIComponent(name)}.png`, { data: CARD })
    expect(answer.ok()).toBe(true)
  }
  await open(page)
  await goTo(page, 'Generate')
  await expect(panel(page)).toContainText('ControlNet0/4')

  // Add a guide: the reference cards open under a heading; a click makes the guide, not a reference.
  await panel(page).getByRole('button', { name: 'Add a ControlNet' }).click()
  await expect(page.getByRole('heading', { name: 'Pick the picture for ControlNet 1' })).toBeVisible()
  await page.getByRole('radio', { name: 'Reference images' }).click()
  await page.getByRole('button', { name: 'guide card: press to choose it' }).click()
  await expect(page.getByText(/^ControlNet 1 · /)).toBeVisible()
  await expect(panel(page)).toContainText('ControlNet1/4')
  // Remark 4: the guide's chevron closes the open guide and opens it again.
  await panel(page).getByRole('button', { name: 'Close ControlNet 1' }).click()
  await expect(page.getByText(/^ControlNet 1 · /)).toHaveCount(0)
  await expect(panel(page).getByRole('button', { name: 'Open ControlNet 1', exact: true })).toHaveAttribute('aria-expanded', 'false')
  await panel(page).getByRole('button', { name: 'Open ControlNet 1', exact: true }).click()
  await expect(page.getByText(/^ControlNet 1 · /)).toBeVisible()
  await expect(panel(page).getByText('Reference images')).toHaveCount(0)
  // The first kind the host offers is Pose: one mode only, so who leads is not shown or said.
  await expect(panel(page)).toContainText(/1 · Poseweight 1\.00 · steps 1–\d+/)
  await expect(page.getByText('Control mode')).toHaveCount(0)

  // The kinds are the host's; depth's reader has its one setting, and who leads has two parts.
  await page.getByRole('main').getByRole('combobox').first().click()
  await expect(page.getByRole('option')).toHaveText(['Pose', 'Depth'])
  await page.getByRole('option', { name: 'Depth', exact: true }).click()
  await expect(page.getByRole('radio', { name: 'Prompt' })).toBeVisible()
  await expect(page.getByText('Near', { exact: true })).toBeVisible()
  await expect(panel(page)).toContainText(/weight 1\.00 · steps 1–\d+ · Balanced/i)

  // A slider asks for the preview once, when it is let go.
  const asked: string[] = []
  page.on('request', (sent) => {
    if (sent.url().includes('/controls/preview')) asked.push(sent.url())
  })
  const near = page.getByRole('slider').last()
  const box = (await near.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  for (let step = 1; step <= 5; step++) await page.mouse.move(box.x + box.width / 2 - step * 12, box.y + box.height / 2)
  expect(asked.length).toBe(0)
  await page.mouse.up()
  await expect.poll(() => asked.length).toBe(1)
  expect(decodeURIComponent(asked[0])).toContain('"near"')

  // No preprocessor: the right picture is the card itself.
  await page.getByRole('main').getByRole('combobox').nth(1).click()
  await page.getByRole('option', { name: /^none · / }).click()
  await expect(page.getByText('The picture as it is')).toBeVisible()

  // A mask card.
  await page.getByRole('button', { name: 'Choose a mask' }).click()
  await expect(page.getByRole('heading', { name: 'Pick a mask for ControlNet 1' })).toBeVisible()
  await page.getByRole('radio', { name: 'Reference images' }).click()
  await page.getByRole('button', { name: 'mask card: press to choose it' }).click()
  await expect(panel(page)).toContainText('· with a mask')
  await page.getByRole('button', { name: 'Remove the mask' }).click()
  await expect(panel(page)).not.toContainText('· with a mask')

  // Esc goes back to the cards; the request keeps the guide.
  await page.keyboard.press('Escape')
  await expect(page.getByText(/^ControlNet 1 · /)).toHaveCount(0)
  await expect(panel(page)).toContainText('ControlNet1/4')

  // The sheet carries the guide as it is on the screen.
  await panel(page).getByLabel('Prompt', { exact: true }).fill('a lighthouse')
  const sent = page.waitForRequest((asking) => asking.url().endsWith('/nyxdiffusion/sheet') && asking.method() === 'POST')
  await page.getByRole('button', { name: /^Generate / }).click()
  const body = (await sent).postDataJSON() as { request: { controls: { type: string; preprocessor: string; weight: number; mode: string }[] } }
  expect(body.request.controls).toHaveLength(1)
  expect(body.request.controls[0]).toMatchObject({ type: 'depth', preprocessor: 'none', weight: 1, mode: 'balanced' })
  await settled(request)
})

test('Clear takes the guides out and Undo brings them back; four is the most', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  for (let made = 0; made < 4; made++) {
    await panel(page).getByRole('button', { name: 'Add a ControlNet' }).click()
    await page.getByRole('radio', { name: 'Reference images' }).click()
    await page.getByRole('button', { name: 'guide card: press to choose it' }).click()
    await page.getByRole('button', { name: 'Back to the styles' }).click()
  }
  await expect(panel(page)).toContainText('ControlNet4/4')
  await expect(panel(page).getByRole('button', { name: 'Add a ControlNet' })).toBeDisabled()
  await page.getByRole('button', { name: 'Clear the prompt' }).click()
  await expect(panel(page)).toContainText('ControlNet0/4')
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await expect(panel(page)).toContainText('ControlNet4/4')
})

test('Repaint: two brushes, a colour from the picker, undo in order, and what is sent', async ({ page, request }) => {
  await makeSheet(request, 'a lighthouse at dusk', 1)
  const picture = (await sheets(request))[0].pictures[0]
  expect((await request.post('/nyxdiffusion/mark', { data: { id: picture.id, picked: true } })).ok()).toBe(true)
  await open(page)
  await page.evaluate("window.localStorage.removeItem('nyxdiffusion.repaint.colours')") // no recent colours yet
  await goTo(page, 'Fix')
  await page.getByRole('button', { name: 'Inpaint', exact: true }).click()

  await expect(page.getByRole('radio', { name: 'Brush', exact: true })).toHaveAttribute('data-state', 'on')
  await expect(page.getByRole('button', { name: 'Another colour…' })).toBeVisible()
  await expect(page.getByRole('radio', { name: 'Click a thing' })).toHaveCount(0) // no SAM model beside the fake host's models
  await expect(page.getByText('Fit what is around')).toHaveCount(0) // the fake host has no inpainting model

  // A colour from the browser's own picker: it is in hand and first in the row.
  // The picker itself is the browser's own window; the hidden input behind `Another colour…` takes the value.
  await page.locator('input[type=color]').fill('#2266cc', { force: true })
  await expect(page.getByRole('radio', { name: /^Colour/ })).toHaveAttribute('data-state', 'on')
  await expect(page.getByRole('button', { name: '#2266cc' })).toBeVisible()

  const svg = page.locator('svg[preserveAspectRatio="xMidYMid meet"]')
  const box = (await svg.boundingBox())!
  const stroke = async (dy: number) => {
    await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.5 + dy)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.5 + dy)
    await page.mouse.up()
  }
  await stroke(0) // colour
  await page.getByRole('radio', { name: 'Brush', exact: true }).click()
  await stroke(40) // spot
  await expect(svg.locator('polyline[stroke="#2266cc"]')).toHaveCount(1)
  await expect(svg.locator('polyline')).toHaveCount(2)
  await page.getByRole('button', { name: 'Undo stroke' }).click()
  await expect(svg.locator('polyline')).toHaveCount(1)
  await expect(svg.locator('polyline[stroke="#2266cc"]')).toHaveCount(1) // the spot stroke went first

  await page.getByLabel('What should be here').fill('a blue flag')
  await expect(page.getByText(/Colour strokes turn into things at a denoising strength of about 0\.9/)).toBeVisible()
  const feather = page.getByRole('slider', { name: 'Feather', exact: true })
  await feather.focus()
  for (let step = 0; step < 6; step++) await page.keyboard.press('ArrowRight')
  const sent = page.waitForRequest((asking) => asking.url().endsWith('/nyxdiffusion/fix/repaint'))
  await page.getByRole('button', { name: /^Inpaint · \d+ variants?$/ }).click()
  const body = (await sent).postDataJSON() as { strokes: unknown[]; colours: { colour: string }[]; soft?: boolean; blur?: number; inpaint?: boolean }
  expect(body.strokes).toHaveLength(0)
  expect(body.colours.map((entry) => entry.colour)).toEqual(['#2266cc'])
  expect([body.soft, body.blur]).toEqual([true, 24])
  expect(body.inpaint).toBeUndefined()
  await settled(request)

  // The recent colour and the feather are kept across a reload.
  await page.reload()
  await page.getByRole('button', { name: 'Inpaint', exact: true }).click()
  await expect(page.getByRole('button', { name: '#2266cc' })).toBeVisible()
  await expect(feather).toHaveAttribute('aria-valuenow', '24')
})

// After Repaint's test: the finishing sentence stands in the tray, which has a picture in work now.
test('Keep the pose is in finishing where the host has pose, and says so in the sentence', async ({ page }) => {
  await open(page)
  await results(page)
  const sentence = page.getByRole('button', { name: /^Hires fix: / })
  await sentence.click()
  const dialog = page.getByRole('dialog', { name: 'Hires fix' })
  await expect(dialog.getByText('Keep the pose')).toBeVisible()
  await expect(dialog).toContainText('A picture made with a Pose reference or a pose ControlNet is redrawn with that pose followed again.')
  await dialog.getByRole('switch').last().click()
  await expect(sentence).toHaveAccessibleName(/pose kept/)
  await dialog.getByRole('switch').last().click()
  await expect(sentence).not.toHaveAccessibleName(/pose kept/)
})

test('a Pose reference says it is the quick way where the host has pose guides', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  await page.getByRole('navigation', { name: 'Style packs' }).getByRole('button', { name: /^Reference images/ }).click()
  await page.getByRole('button', { name: 'guide card: press to use it' }).click()
  const pick = panel(page).getByLabel(/What of .* is followed/)
  await choose(page, pick, 'Pose')
  await expect(panel(page)).toContainText('The pose of the body is followed, with the usual settings. To choose the preprocessor, the model or the steps, add a ControlNet of kind Pose instead.')
})

test('in a tab of its own the page asks before it is left while Repaint holds strokes', async ({ page }) => {
  // Whether leaving (F5, a closed tab) is held for a question: the page's beforeunload is cancelled.
  const held = () =>
    page.evaluate(
      `(() => { const leaving = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(leaving); return leaving.defaultPrevented })()`,
    )
  await open(page)
  await goTo(page, 'Fix')
  await page.getByRole('button', { name: 'Inpaint', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Undo stroke' })).toBeDisabled()
  expect(await held()).toBe(false)
  await page.getByRole('radio', { name: 'Brush', exact: true }).click()
  const box = (await page.locator('svg[preserveAspectRatio="xMidYMid meet"]').boundingBox())!
  await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.6)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.6)
  await page.mouse.up()
  await expect(page.getByRole('button', { name: 'Undo stroke' })).toBeEnabled()
  expect(await held()).toBe(true)
  await page.getByRole('button', { name: 'Clear', exact: true }).click()
  await expect.poll(held).toBe(false)
})
test('a reference picture found on Openverse is kept as a card with who made it and its licence', async ({ page }) => {
  // Openverse stands in through the page's requests: the search, and the card the server would keep.
  const asked: Record<string, string>[] = []
  const taken: unknown[] = []
  const picture = (id: string, license: string, title: string) => ({
    id, title, creator: 'Kenneth Moore', creatorUrl: 'https://www.flickr.com/photos/k', license, licenseVersion: license === 'cc0' ? '1.0' : '2.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/2.0/', landing: 'https://www.flickr.com/photos/k/1', attribution: `"${title}" by Kenneth Moore`,
    provider: 'flickr', url: 'https://example.com/a.jpg', thumbnail: '', width: 40, height: 30,
  })
  const one = picture('94f51e61-f870-47f7-bdec-49cd2eb5f173', 'by', 'Lighthouse')
  await page.route('**/nyxdiffusion/openverse/search?*', (route) => {
    const query = Object.fromEntries(new URL(route.request().url()).searchParams)
    asked.push(query)
    return query.q === 'nothing'
      ? route.fulfill({ json: { pictures: [], page: 1, pages: 0, count: 0 } })
      : route.fulfill({ json: { pictures: [one, picture('bf8a5968-c8cb-4e7c-85f7-766d759addd7', 'cc0', 'Sea')], page: Number(query.page), pages: 3, count: 50 } })
  })
  await page.route('**/nyxdiffusion/openverse/take', async (route) => {
    taken.push(route.request().postDataJSON())
    const { cards } = await (await route.fetch({ url: route.request().url().replace('/openverse/take', '/references'), method: 'GET' })).json()
    const card = { id: 'f'.repeat(32), name: 'Lighthouse', width: 40, height: 30, created: 1, source: { site: 'Openverse', ...one } }
    return route.fulfill({ json: { card, cards: [card, ...cards] } })
  })
  await open(page)
  await goTo(page, 'Generate')
  await page.getByRole('navigation', { name: 'Style packs' }).getByRole('button', { name: /^Reference images/ }).click()
  await page.getByRole('button', { name: 'Find on Openverse' }).click()
  const dialog = page.getByRole('dialog', { name: 'Reference images from Openverse' })
  await expect(dialog).toContainText('Made using Openverse; not endorsed or certified by Openverse.')
  await expect(dialog).toContainText('Say what to look for.')
  await dialog.getByRole('searchbox', { name: 'Search Openverse' }).fill('nothing')
  await expect(dialog).toContainText('Nothing on Openverse matches.')
  await dialog.getByRole('searchbox', { name: 'Search Openverse' }).fill('lighthouse')
  const found = dialog.getByRole('list', { name: 'Pictures on Openverse' }).getByRole('listitem')
  await expect(found).toHaveCount(2)
  await expect(found.nth(0)).toContainText('Kenneth Moore·CC BY 2.0')
  await expect(found.nth(1)).toContainText('Kenneth Moore·CC0')
  expect(asked.at(-1)).toEqual({ q: 'lighthouse', page: '1', licence: '' })
  await expect(dialog).toContainText('Page 1 of 3')
  await dialog.getByRole('button', { name: 'Next' }).click()
  await expect(dialog).toContainText('Page 2 of 3')
  expect(asked.at(-1)).toEqual({ q: 'lighthouse', page: '2', licence: '' })

  await found.nth(0).getByRole('button', { name: 'Add', exact: true }).click()
  await expect(found.nth(0).getByRole('button', { name: 'Added' })).toBeDisabled()
  expect(taken).toEqual([{ id: one.id }])
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  // The card is in the grid with its attribution, linked to the picture's page and its licence.
  await expect(page.getByRole('button', { name: 'Lighthouse: press to use it' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Kenneth Moore' })).toHaveAttribute('href', 'https://www.flickr.com/photos/k/1')
  await expect(page.getByRole('link', { name: 'CC BY 2.0' })).toHaveAttribute('href', 'https://creativecommons.org/licenses/by/2.0/')
})

// The page follows what the server says of each checkpoint: a file of the inpainting ControlNet
// being there is not enough.
for (const [way, line] of [
  ['', null],
  ['missing', null],
  ['control', 'a new thing is drawn whole'],
  ['turns', 'A new thing takes the light and the lines around it.'],
] as const) {
  test(`[FIX-012] Fit what is around is offered only where it works: ${way || 'not with this checkpoint'}`, async ({ page, request }) => {
    await makeSheet(request, 'a lighthouse at noon', 1)
    const picture = (await sheets(request))[0].pictures[0]
    expect((await request.post('/nyxdiffusion/mark', { data: { id: picture.id, picked: true } })).ok()).toBe(true)
    await page.route('**/nyxdiffusion/options', async (route) => {
      const answer = await (await route.fetch()).json()
      const fits = Object.fromEntries(answer.models.map((name: string) => [name, way]))
      answer.repaint = { ...answer.repaint, inpaintModel: way === 'missing' ? '' : 'union_promax.safetensors', fits }
      await route.fulfill({ json: answer })
    })
    await open(page)
    await goTo(page, 'Fix')
    for (const tool of ['Inpaint', 'Outpaint']) {
      await page.getByRole('button', { name: tool, exact: true }).click()
      await expect(page.getByRole('button', { name: tool === 'Inpaint' ? /^Inpaint · \d+ variants?$/ : /^Outpaint/ }).last()).toBeVisible()
      const told = page.getByText('Fit what is around', { exact: true })
      await expect(told).toHaveCount(line ? 1 : 0)
      if (line && tool === 'Inpaint') await expect(page.getByText(line)).toBeVisible()
    }
  })
}
