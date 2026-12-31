import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

import { goTo, open, settled, sheets } from './helpers'
import { simplify } from '../src/stations/fix/strokes'

/* The panels of the tools of Fix: one width for all, sliders that take a typed value, and what
 * each tool shows of what it is going to do. */

const tools = (page: Page) => page.getByRole('group', { name: 'Tool of the Fix station' })
const tool = (page: Page, name: string) => tools(page).getByRole('button', { name, exact: true }).click()
const side = (page: Page) => page.locator('[data-tool-panel] aside')
const canvas = (page: Page) => page.locator('[data-canvas]')
const top = (page: Page, name: string) => page.locator('header').first().getByRole('button', { name, exact: true })
const field = (page: Page, name: string) => side(page).getByRole('spinbutton', { name, exact: true })
/** The value of a slider of the panel, and that value typed in its place. */
const slider = (page: Page, name: string) => side(page).getByRole('slider', { name, exact: true })
async function type(page: Page, name: string, value: string, key = 'Enter') {
  await slider(page, name).locator('xpath=ancestor::div[1]').getByRole('button').first().click() // the value itself
  const input = side(page).getByRole('textbox', { name, exact: true })
  await input.fill(value)
  await input.press(key)
  await expect(input).toHaveCount(0)
}
const at = (page: Page, name: string) => expect(slider(page, name))

async function opened(page: Page, request: APIRequestContext, seed: number, name: string, size = { width: 512, height: 768 }) {
  const { settings } = await (await request.get('/nyxdiffusion/options')).json()
  expect((await request.post('/nyxdiffusion/sheet', { data: { request: { ...settings, prompt: 'a stone bridge', count: 1, ...size, seed, cards: [], refs: [], controls: [] } } })).ok()).toBe(true)
  await settled(request)
  const picture = (await sheets(request))[0].pictures[0]
  expect((await request.post('/nyxdiffusion/mark', { data: { id: picture.id, picked: true } })).ok()).toBe(true)
  await page.addInitScript((kept) => {
    if (sessionStorage.getItem('begun')) return
    sessionStorage.setItem('begun', '1')
    sessionStorage.setItem('nyxdiffusion.begun', '1'); localStorage.setItem('nyxdiffusion.station', JSON.stringify(kept))
    for (const key of ['compare', 'toolPanel', 'fixPalette.folded', 'extend', 'repaint', 'repaint.colours']) localStorage.removeItem(`nyxdiffusion.${key}`)
  }, { station: 'fix', fixing: picture.id })
  await page.setViewportSize({ width: 1600, height: 1000 })
  await open(page)
  await tool(page, name)
  await expect(side(page)).toBeVisible()
  return picture.id as string
}

test('the settings have one width in every tool, pulled by the edge, by the keys, and kept', async ({ page, request }) => {
  await opened(page, request, 660001, 'img2img')
  const edge = page.getByRole('separator', { name: 'Width of the settings' })
  const width = async () => Math.round((await page.locator('[data-tool-panel]').boundingBox())!.width)
  expect(await width()).toBe(328)
  const box = (await edge.boundingBox())!
  await page.mouse.move(box.x + 1, box.y + 300)
  await page.mouse.down()
  await page.mouse.move(box.x - 99, box.y + 300, { steps: 4 })
  await page.mouse.up()
  expect(await width()).toBe(428)
  for (const name of ['Anatomy', 'Text', 'Inpaint', 'Retouch', 'Outpaint', 'Change', 'Relight', 'Colorize', 'Adjust', 'Crop', 'Pixel art', 'Motion', 'Puppet warp']) {
    await tool(page, name)
    await expect.poll(width, name).toBe(428)
  }
  // Kept for the next opening; the keys; never past its ends.
  await page.reload()
  await tool(page, 'Crop')
  await expect.poll(width).toBe(428)
  await edge.focus()
  await page.keyboard.press('ArrowRight')
  await expect(edge).toHaveAttribute('aria-valuenow', '412')
  await page.keyboard.press('End')
  await page.keyboard.press('ArrowRight')
  await expect(edge).toHaveAttribute('aria-valuenow', '288')
  await page.keyboard.press('Home')
  await page.keyboard.press('ArrowLeft')
  await expect(edge).toHaveAttribute('aria-valuenow', '560')
  await edge.dblclick({ position: { x: 1, y: 300 } })
  await expect(edge).toHaveAttribute('aria-valuenow', '328')
})

test('the list of tools folds to its icons, named on hover, and stays so', async ({ page, request }) => {
  await opened(page, request, 660002, 'Crop')
  const wide = (await tools(page).boundingBox())!.width
  await page.getByRole('button', { name: 'Fold the list of tools' }).click()
  await expect.poll(async () => (await tools(page).boundingBox())!.width).toBeLessThan(wide / 2)
  await tool(page, 'Pixel art') // still by its name
  await expect(slider(page, 'Pixel size')).toBeVisible()
  await page.reload()
  await page.getByRole('button', { name: 'Show the names of the tools' }).click()
  await expect.poll(async () => (await tools(page).boundingBox())!.width).toBe(wide)
})

test('a slider: a value typed goes to the nearest step within its ends, Esc leaves it, the name sets it back', async ({ page, request }) => {
  await opened(page, request, 660003, 'img2img')
  await at(page, 'Denoising strength').toHaveAttribute('aria-valuenow', '0.5')
  await type(page, 'Denoising strength', '0,63')
  await at(page, 'Denoising strength').toHaveAttribute('aria-valuenow', '0.65')
  await type(page, 'Denoising strength', '9')
  const most = await slider(page, 'Denoising strength').getAttribute('aria-valuemax')
  await at(page, 'Denoising strength').toHaveAttribute('aria-valuenow', most!)
  for (const nothing of ['', 'much', '-']) {
    await type(page, 'Denoising strength', nothing)
    await at(page, 'Denoising strength').toHaveAttribute('aria-valuenow', most!)
  }
  await type(page, 'Denoising strength', '0.3', 'Escape')
  await at(page, 'Denoising strength').toHaveAttribute('aria-valuenow', most!)
  // Esc went to the field, not to the tool: Fix is still open.
  await side(page).getByText('Denoising strength', { exact: true }).dblclick()
  await at(page, 'Denoising strength').toHaveAttribute('aria-valuenow', '0.5')
  // The ready values, and what the two ends do.
  await side(page).getByRole('group', { name: 'Denoising strength presets' }).getByRole('button', { name: '0.75' }).click()
  await at(page, 'Denoising strength').toHaveAttribute('aria-valuenow', '0.75')
  await expect(side(page).getByRole('group', { name: 'Denoising strength presets' }).getByRole('button', { name: '0.75' })).toHaveAttribute('aria-pressed', 'true')
  await expect(side(page)).toContainText('Keep the detailsChange more')
  // A picture made of its prompt alone: nothing is left out, so nothing is said.
  await expect(side(page).locator('[data-left-out]')).toHaveCount(0)
})

test('Crop: the size and the place typed, with the sides kept to each other or not', async ({ page, request }) => {
  await opened(page, request, 660004, 'Crop')
  const size = side(page).locator('[data-frame-size]')
  const lock = side(page).getByRole('button', { name: 'Keep the ratio' })
  await expect(lock).toHaveAttribute('aria-pressed', 'false')
  await field(page, 'W').fill('256')
  await field(page, 'W').press('Enter')
  await expect(size).toHaveAttribute('data-frame-size', '256 × 768')
  // Locked as it is now: one side takes the other with it.
  await lock.click()
  await expect(lock).toHaveAttribute('aria-pressed', 'true')
  await field(page, 'H').fill('384')
  await field(page, 'H').press('Enter')
  await expect(size).toHaveAttribute('data-frame-size', '128 × 384')
  await field(page, 'X').fill('100')
  await field(page, 'X').press('Enter')
  await expect(field(page, 'X')).toHaveValue('100')
  await expect(size).toHaveAttribute('data-frame-size', '128 × 384')
  // Past the edge: as far as it goes. No number: as it was.
  await field(page, 'Y').fill('9000')
  await field(page, 'Y').press('Enter')
  await expect(field(page, 'Y')).toHaveValue('384')
  await field(page, 'Y').fill('')
  await field(page, 'Y').press('Enter')
  await expect(field(page, 'Y')).toHaveValue('384')
  // Unlocked: a side alone. A shape chosen locks it to that shape; its other way up has its own button.
  await lock.click()
  await field(page, 'W').fill('200')
  await field(page, 'W').press('Enter')
  await expect(size).toHaveAttribute('data-frame-size', '200 × 384')
  const swap = side(page).getByRole('button', { name: 'Swap width and height' })
  await expect(swap).toBeDisabled()
  await side(page).getByRole('radio', { name: '2:3' }).click()
  await expect(lock).toHaveAttribute('aria-pressed', 'true')
  await swap.click()
  await expect(side(page).getByRole('radio', { name: '3:2' })).toHaveAttribute('aria-checked', 'true')
  await expect(size).toHaveAttribute('data-frame-size', '512 × 341')
  await side(page).getByRole('radio', { name: 'Original' }).click()
  await expect(size).toHaveAttribute('data-frame-size', '512 × 768')
})

test('Outpaint: both sides alike, the size before and after, and why a shape cannot be', async ({ page, request }) => {
  await opened(page, request, 660005, 'Outpaint', { width: 896, height: 1152 })
  const size = side(page).locator('[data-outpaint-size]')
  await expect(size).toHaveText('896 × 1152')
  await field(page, 'Left').fill('64')
  await field(page, 'Left').press('Enter')
  await expect(field(page, 'Right')).toHaveValue('0')
  await expect(size).toHaveText('896 × 1152→960 × 1152')
  // On: the other side is made alike at once, and follows from then on.
  await side(page).getByRole('switch', { name: 'Symmetric' }).click()
  await expect(field(page, 'Right')).toHaveValue('64')
  await field(page, 'Top').fill('32')
  await field(page, 'Top').press('Enter')
  await expect(field(page, 'Bottom')).toHaveValue('32')
  await expect(size).toHaveText('896 × 1152→1024 × 1216')
  await expect(side(page).getByRole('button', { name: '16:9', exact: true })).toHaveAttribute('title', /^16:9 needs 576 px on each side/)
  await expect(side(page).getByRole('button', { name: '3:2', exact: true })).toHaveAttribute('title', '1728 × 1152')
  // Kept with the page's settings; the sides are not.
  await page.reload()
  await tool(page, 'Outpaint')
  await expect(side(page).getByRole('switch', { name: 'Symmetric' })).toBeChecked()
  await expect(field(page, 'Left')).toHaveValue('0')
})

/** How much of the mask sent is white, and whether its corner and its middle are. */
const read = (page: Page, mask: string) =>
  page.evaluate(`(async () => {
    const image = new Image(); image.src = ${JSON.stringify(mask)}; await image.decode()
    const canvas = document.createElement('canvas'); canvas.width = image.naturalWidth; canvas.height = image.naturalHeight
    const pen = canvas.getContext('2d'); pen.drawImage(image, 0, 0)
    const { data, width, height } = pen.getImageData(0, 0, canvas.width, canvas.height)
    let on = 0, between = 0
    for (let at = 0; at < data.length; at += 4) { on += data[at] > 127; between += data[at] > 0 && data[at] < 255 }
    const is = (x, y) => data[(Math.round(y * height) * width + Math.round(x * width)) * 4] > 127
    return { size: [width, height], share: on / width / height, between, corner: is(0.02, 0.02), left: is(0.3, 0.5), middle: is(0.5, 0.5) }
  })()`) as Promise<{ size: number[]; share: number; between: number; corner: boolean; left: boolean; middle: boolean }>

test('Inpaint: the eraser, the mask hidden and turned inside out, a soft edge as wide as asked', async ({ page, request }) => {
  await opened(page, request, 660006, 'Inpaint')
  const mask = canvas(page).locator('rect[data-mask]')
  const button = (name: string | RegExp) => side(page).getByRole('button', { name, exact: typeof name === 'string' })
  const asked = async () => {
    const sent = page.waitForRequest((call) => call.url().endsWith('/nyxdiffusion/fix/repaint'))
    await button(/^Inpaint · \d+ variants?$/).click()
    const body = (await sent).postDataJSON() as { strokes: unknown[]; colours?: unknown[]; mask?: string; soft?: boolean; blur?: number }
    expect((await (await sent).response())!.ok()).toBe(true)
    await settled(request)
    const strip = page.getByRole('group', { name: 'Variants made' })
    await expect(strip.getByRole('button', { name: 'Variant 1' })).toHaveAttribute('aria-pressed', 'true')
    await strip.getByRole('button', { name: 'Picture' }).click()
    // The variant comes before the page hears that the job has ended, and until then nothing is painted.
    await expect(button(/^Inpaint · \d+ variants?$/)).toBeEnabled()
    return body
  }
  const draw = async (from: number, to: number, y: number) => {
    const image = (await canvas(page).locator('img').first().boundingBox())! // the strip takes some of its room
    await page.mouse.move(image.x + image.width * from, image.y + image.height * y)
    await page.mouse.down()
    await page.mouse.move(image.x + image.width * to, image.y + image.height * y, { steps: 5 })
    await page.mouse.up()
  }
  await side(page).getByLabel('What should be here').fill('a flower')
  // An eraser with nothing under it leaves no mark.
  await page.getByRole('radio', { name: 'Eraser' }).click()
  await draw(0.2, 0.8, 0.5)
  await expect(mask).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Invert', exact: true })).toBeDisabled()

  await page.getByRole('radio', { name: 'Brush', exact: true }).click()
  await draw(0.2, 0.8, 0.5)
  await expect(mask).toBeVisible()
  const plain = await asked()
  expect([plain.strokes.length, plain.mask, plain.soft, plain.blur]).toEqual([1, undefined, undefined, undefined])

  // The middle taken away with Alt held: the page sends the mask as one picture.
  await page.keyboard.down('Alt')
  await draw(0.45, 0.55, 0.5)
  await page.keyboard.up('Alt')
  await type(page, 'Feather', '40')
  const erased = await asked()
  expect([erased.strokes.length, erased.soft, erased.blur]).toEqual([0, true, 40])
  const one = await read(page, erased.mask!)
  expect([one.size, one.between, one.left, one.middle, one.corner]).toEqual([[512, 768], 0, true, false, false])

  // Hidden and shown again; turned inside out: everything but it, a step for Undo.
  await side(page).getByRole('switch', { name: 'Show the mask' }).click()
  await expect(mask).toHaveCount(0)
  await page.getByRole('button', { name: 'Invert', exact: true }).click()
  await expect(mask).toBeVisible()
  const turned = await read(page, (await asked()).mask!)
  expect([turned.left, turned.middle, turned.corner]).toEqual([false, true, true])
  expect(turned.share + one.share).toBeCloseTo(1, 3)
  await top(page, 'Undo').click()
  const back = await read(page, (await asked()).mask!)
  expect(back.share).toBeCloseTo(one.share, 5)

  // All of it erased: nothing is sent, and it is said why.
  await page.getByRole('radio', { name: 'Eraser' }).click()
  await type(page, 'Brush width', '100')
  await draw(0.1, 0.9, 0.5)
  await button(/^Inpaint · \d+ variants?$/).click()
  await expect(page.getByText('The mask is empty: all of it was erased.')).toBeVisible()
  await button('Clear').click()
  await expect(mask).toHaveCount(0)
})

test('[FIX-060] Inpaint: the picture gone back to stays when the next variant comes, and can be painted', async ({ page, request }) => {
  await page.addInitScript(() => localStorage.setItem('nyxd.variants.repaint', '2'))
  await opened(page, request, 660008, 'Inpaint')
  // As many variants of the job are told of as are let, and it goes on until all are.
  let told = 1
  const back = (one: { kind: string; state: string; pictures: string[] }) =>
    one.kind === 'repaint' && one.pictures.length > told ? { ...one, state: 'running', done: told, pictures: one.pictures.slice(0, told) } : one
  for (const url of ['**/nyxdiffusion/jobs', '**/nyxdiffusion/library'])
    await page.route(url, async (route) => {
      if (route.request().method() !== 'GET') return route.fallback()
      const answer = await route.fetch()
      const json = await answer.json()
      return route.fulfill({ response: answer, json: { ...json, ...(json.jobs ? { jobs: json.jobs.map(back) } : {}) } })
    })
  const image = async () => (await canvas(page).locator('img').first().boundingBox())!
  const draw = async (y: number) => {
    const { x, y: top, width, height } = await image()
    await page.mouse.move(x + width * 0.2, top + height * y)
    await page.mouse.down()
    await page.mouse.move(x + width * 0.8, top + height * y, { steps: 5 })
    await page.mouse.up()
  }
  await side(page).getByLabel('What should be here').fill('a flower')
  await draw(0.5)
  const run = side(page).getByRole('button', { name: /^Inpaint · 2 variants$/ })
  await run.click()
  const strip = page.getByRole('group', { name: 'Variants made' })
  const picture = strip.getByRole('button', { name: 'Picture' })
  await expect(strip.getByRole('button', { name: 'Variant 1' })).toHaveAttribute('aria-pressed', 'true')
  await picture.click()
  await settled(request)
  told = 0 // an answer of before that came late
  await expect(strip.getByRole('button', { name: 'Variant 1' })).toHaveCount(0)
  told = 2
  await expect(strip.getByRole('button', { name: 'Variant 2' })).toBeVisible()
  await expect(run).toBeEnabled()
  await expect(picture).toHaveAttribute('aria-pressed', 'true')
  await draw(0.3)
  const sent = page.waitForRequest((call) => call.url().endsWith('/nyxdiffusion/fix/repaint'))
  await run.click()
  expect((await sent).postDataJSON().strokes).toHaveLength(2)
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})

test('[FIX-060] the jobs are asked about one question at a time: a late answer does not put them back to what they were', async ({ page, request }) => {
  await opened(page, request, 660009, 'Inpaint')
  let [now, most] = [0, 0]
  await page.route('**/nyxdiffusion/jobs', async (route) => {
    most = Math.max(most, ++now)
    await new Promise((done) => setTimeout(done, 1500))
    now -= 1
    await route.fallback()
  })
  await side(page).getByLabel('What should be here').fill('a flower')
  const box = (await canvas(page).locator('img').first().boundingBox())!
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.5)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.5, { steps: 5 })
  await page.mouse.up()
  const asked = page.waitForRequest('**/nyxdiffusion/jobs')
  await side(page).getByRole('button', { name: /^Inpaint · / }).click()
  await asked
  // Another job asked for while that question is on its way.
  await goTo(page, 'Generate')
  await page.locator('aside').getByLabel('Prompt', { exact: true }).fill('a stone bridge at night')
  await page.locator('aside').getByLabel('Prompt', { exact: true }).press('Control+Enter')
  await expect(page.locator('main [data-tile] img').first()).toBeVisible({ timeout: 30_000 })
  await page.waitForTimeout(4000)
  expect(most).toBe(1)
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})

test('Inpaint: the eraser takes a stroke of colour whole, and only one it touches', async ({ page, request }) => {
  await opened(page, request, 660007, 'Inpaint')
  await page.locator('input[type=color]').fill('#2266cc', { force: true })
  const image = (await canvas(page).locator('img').first().boundingBox())!
  const draw = async (y: number) => {
    await page.mouse.move(image.x + image.width * 0.3, image.y + image.height * y)
    await page.mouse.down()
    await page.mouse.move(image.x + image.width * 0.7, image.y + image.height * y, { steps: 5 })
    await page.mouse.up()
  }
  const colours = canvas(page).locator('svg polyline[stroke="#2266cc"]')
  await draw(0.2)
  await draw(0.8)
  await expect(colours).toHaveCount(2)
  await page.getByRole('radio', { name: 'Eraser' }).click()
  await draw(0.5)
  await expect(colours).toHaveCount(2)
  await draw(0.21)
  await expect(colours).toHaveCount(1)
  await top(page, 'Undo').click()
  await expect(colours).toHaveCount(2)
})

test('Change: an example of each kind is a line put into the prompt, to be written over', async ({ page, request }) => {
  await opened(page, request, 660008, 'Change')
  const words = side(page).getByLabel('What to change')
  const examples = side(page).getByRole('group', { name: 'Examples' })
  await expect(examples.getByRole('button')).toHaveText(['Lighting', 'Background', 'Clothes', 'Material', 'Style'])
  await examples.getByRole('button', { name: 'Clothes' }).click()
  await expect(words).toHaveValue('change the clothes to a red coat')
  await expect(words).toBeFocused()
  // What was written is not lost to an example.
  await words.fill('add a lantern')
  await examples.getByRole('button', { name: 'Style' }).click()
  await expect(words).toHaveValue(/add a lantern[\s\S]*make it a watercolour painting/)
})

test('Relight: a light switched off is neither shown nor sent, and comes back as it was', async ({ page, request }) => {
  await opened(page, request, 660009, 'Relight')
  const lights = side(page).getByRole('list', { name: 'Lights' })
  const preview = (check: (light: Record<string, unknown>) => boolean) =>
    page.waitForRequest((call) => call.url().endsWith('/nyxdiffusion/relight/preview') && check(call.postDataJSON().light))
  let sent = preview((light) => !!light.more)
  await side(page).getByRole('button', { name: 'Add a light' }).click()
  const both = (await sent).postDataJSON().light
  sent = preview((light) => !light.more)
  await lights.getByRole('button', { name: 'Turn light 2 off' }).click()
  expect((await sent).postDataJSON().light.strength).toBe(both.strength)
  sent = preview((light) => !!light.more)
  await lights.getByRole('button', { name: 'Turn light 2 on' }).click()
  expect((await sent).postDataJSON().light).toEqual(both)
  // The first off too: the second alone lights the picture. A step for Undo.
  sent = preview((light) => light.strength === 0 || light.colour === both.more[0].colour)
  await lights.getByRole('button', { name: 'Turn light 1 off' }).click()
  await sent
  await top(page, 'Undo').click()
  await expect(lights.getByRole('button', { name: 'Turn light 1 off' })).toBeVisible()
  // The sphere is lit: its two sides are not alike.
  const sides = await page.getByTestId('light-dial').locator('canvas').evaluate((node) => {
    const sphere = node as unknown as { width: number; getContext(kind: '2d'): { getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray } } }
    const size = sphere.width
    const bright = (x: number, y: number) => sphere.getContext('2d').getImageData(Math.round(size * x), Math.round(size * y), 1, 1).data[0]
    return [bright(0.25, 0.25), bright(0.75, 0.75)]
  })
  expect(sides[0]).toBeGreaterThan(sides[1])
})

test('Anatomy: the tools in groups with their keys, the one in hand named, the model pass open once something is marked', async ({ page, request }) => {
  await opened(page, request, 660010, 'Anatomy')
  const rail = page.getByRole('navigation', { name: 'Tools of Anatomy' })
  for (const [group, names] of [['Mark', ['Mask', 'Separate fingers']], ['Hands and limbs', ['Bones', 'Fan of five', '3D model']], ['Face', ['Eye', 'Teeth']], ['Copy and move', ['Donor', 'Move']]] as const)
    for (const name of names) await expect(rail.getByRole('group', { name: group }).getByRole('button', { name, exact: true })).toBeVisible()
  const hand = page.locator('[data-tool-in-hand]')
  await page.keyboard.press('e')
  await expect(hand).toContainText('Eye')
  await expect(hand).toContainText('Redraw an eye from its corners and iris')
  await rail.getByRole('button', { name: 'Mask' }).click()
  await expect(hand).toContainText('Paint over the bad area')
  const pass = side(page).getByRole('button', { name: 'Model pass' })
  await expect(pass).toHaveAttribute('aria-expanded', 'false')
  const image = (await canvas(page).locator('img').first().boundingBox())!
  await page.mouse.move(image.x + 100, image.y + 100)
  await page.mouse.down()
  await page.mouse.move(image.x + 160, image.y + 130, { steps: 4 })
  await page.mouse.up()
  await expect(pass).toHaveAttribute('aria-expanded', 'true')
  // Folded by hand: it stays folded.
  await pass.click()
  await page.mouse.move(image.x + 100, image.y + 200)
  await page.mouse.down()
  await page.mouse.move(image.x + 160, image.y + 230, { steps: 4 })
  await page.mouse.up()
  await expect(pass).toHaveAttribute('aria-expanded', 'false')
})

test('Pixel art: each palette with its colours, each size with its pixels', async ({ page, request }) => {
  await opened(page, request, 660011, 'Pixel art')
  const swatches = (name: string) => side(page).getByRole('radio', { name }).locator('[data-swatches]')
  await expect(swatches('PICO-8')).toHaveAttribute('data-swatches', '16')
  await expect(swatches('Game Boy')).toHaveAttribute('data-swatches', '4')
  await expect(swatches('Its own')).not.toHaveAttribute('data-swatches', '0')
  const count = await slider(page, 'How many colours').getAttribute('aria-valuenow')
  await expect(swatches('Greys')).toHaveAttribute('data-swatches', count!)
  await expect(side(page).getByRole('radio', { name: 'As large as the picture' })).toContainText('512 × 768')
  await expect(side(page).getByRole('radio', { name: 'One pixel each' })).toContainText('64 × 96')
})

test('Adjust: the curve large and small, a point told by numbers, a channel and the whole set straight', async ({ page, request }) => {
  await opened(page, request, 660012, 'Adjust')
  const curve = side(page).getByLabel('Tone curve')
  if (!(await curve.count())) await side(page).getByRole('button', { name: /^Tone/ }).click()
  const said = side(page).locator('[data-curve-point]')
  await expect(said).toContainText('Click to add a point')
  await expect(side(page).getByRole('button', { name: 'Reset channel' })).toHaveCount(0)
  await curve.scrollIntoViewIfNeeded()
  const low = (await curve.boundingBox())!
  await side(page).getByRole('button', { name: 'Large curve' }).click()
  await expect.poll(async () => (await curve.boundingBox())!.height).toBeGreaterThan(low.height * 1.2)
  await side(page).getByRole('button', { name: 'Large curve' }).click()
  await expect.poll(async () => (await curve.boundingBox())!.height).toBe(low.height)
  const box = (await curve.boundingBox())!
  await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.25)
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.25)
  await expect(said).toHaveText(/^In 1[12]\d · Out 1[89]\d$/)
  await expect(top(page, 'Undo')).toBeEnabled()
  await side(page).getByRole('button', { name: 'Reset channel' }).click()
  await expect(side(page).getByRole('button', { name: 'Reset channel' })).toHaveCount(0)
  await expect(top(page, 'Keep')).toBeDisabled()
})

test('Motion: the video under its player, held on a place, looped or not; its size and length said', async ({ page, request }) => {
  await opened(page, request, 660013, 'Motion')
  const player = page.getByRole('group', { name: 'Player' })
  await expect(side(page).locator('[data-video-facts]')).toContainText('512 × 768')
  await side(page).getByRole('radio', { name: 'Zoom' }).click()
  const video = page.locator('video[aria-label="Video from a still"]')
  await expect(video).toHaveAttribute('src', /^blob:/, { timeout: 60_000 })
  await player.getByRole('button', { name: 'Pause' }).click()
  const time = player.locator('[data-player-time]')
  // The place is read of the video itself: the time beside it is written a little after.
  const place = () => video.evaluate((node) => (node as unknown as { currentTime: number }).currentTime)
  await expect.poll(() => video.evaluate((node) => (node as unknown as { paused: boolean }).paused)).toBe(true)
  const held = await place()
  await page.waitForTimeout(400)
  expect(await place()).toBe(held)
  await expect(time).toHaveText(new RegExp(`^${held.toFixed(1).replace('.', '\\.')} of`))
  await player.getByRole('slider', { name: 'Place in the video' }).focus()
  await page.keyboard.press('Home')
  await expect(time).toHaveText(/^0\.0 of/)
  const loops = () => video.evaluate((node) => (node as unknown as { loop: boolean }).loop)
  await player.getByRole('button', { name: 'Loop', exact: true }).click()
  expect(await loops()).toBe(false)
  // The place where the loop closes: from a second before the end, over and on.
  await player.getByRole('button', { name: 'Loop point' }).click()
  expect(await loops()).toBe(true)
  await expect(player.getByRole('button', { name: 'Pause' })).toBeVisible()
  await expect.poll(() => video.evaluate((node) => { const film = node as unknown as { currentTime: number; duration: number }; return film.currentTime > film.duration - 1.2 || film.currentTime < 1 })).toBe(true)
})

test('Puppet warp: a step ticked once done, the next one a button away', async ({ page, request }) => {
  await opened(page, request, 660014, 'Puppet warp', { width: 512, height: 512 })
  const done = side(page).locator('[data-step-done]')
  const next = (name: string) => side(page).getByRole('button', { name })
  await expect(done).toHaveCount(0)
  await expect(next('Next: pins')).toBeDisabled()
  const image = (await canvas(page).locator('img').first().boundingBox())!
  await page.getByRole('radio', { name: 'Brush' }).click()
  await page.mouse.move(image.x + image.width * 0.4, image.y + image.height * 0.5)
  await page.mouse.down()
  await page.mouse.move(image.x + image.width * 0.6, image.y + image.height * 0.5, { steps: 5 })
  await page.mouse.up()
  await expect(done).toHaveCount(1)
  await next('Next: pins').click()
  await expect(next('Next: pose')).toBeDisabled()
  await page.mouse.click(image.x + image.width * 0.5, image.y + image.height * 0.5)
  await expect(done).toHaveCount(2)
  await next('Next: pose').click()
  await expect(page.getByText('Drag the pins to where they go.')).toBeVisible()
  await expect(side(page).getByRole('radio', { name: 'Pose' })).toHaveAttribute('aria-checked', 'true')
})

test('no words run out of their button, in Russian and in the narrowest panel too', async ({ page, request }) => {
  await opened(page, request, 660015, 'Crop')
  const names: Record<string, string> = { Anatomy: 'Анатомия', Text: 'Текст', Inpaint: 'Inpaint', Outpaint: 'Outpaint', img2img: 'img2img', Change: 'Изменить', Relight: 'Освещение', Adjust: 'Коррекция', Crop: 'Обрезка', 'Pixel art': 'Пиксель-арт', Motion: 'Движение', 'Puppet warp': 'Марионетка' }
  await page.evaluate("localStorage.setItem('nyxdiffusion.language', 'ru')")
  for (const width of [328, 288]) {
    await page.evaluate(`localStorage.setItem('nyxdiffusion.toolPanel', '${width}')`)
    await page.reload()
    for (const name of Object.values(names)) {
      await page.getByRole('group', { name: 'Инструмент раздела «Правка»' }).getByRole('button', { name, exact: true }).click()
      await expect(side(page)).toBeVisible()
      const over = await side(page).evaluate((panel) => {
        type Box = { textContent: string | null; scrollHeight: number; clientHeight: number; scrollWidth: number; clientWidth: number }
        const all = Array.from((panel as unknown as { querySelectorAll(what: string): Iterable<Box> }).querySelectorAll('button, [data-row-name]'))
        return all.filter((one) => one.clientHeight > 0 && (one.scrollHeight > one.clientHeight + 1 || one.scrollWidth > one.clientWidth + 1)).map((one) => one.textContent)
      })
      expect(over, `${name} at ${width}`).toEqual([])
    }
  }
})

test('Text: an area found that is no text is excluded, and all of them come back', async ({ page, request }) => {
  // The search of the fake engine finds nothing: two areas are put into its answer.
  const area = (x: number, y: number) => ({ outline: [[x, y], [x + 160, y], [x + 160, y + 60], [x, y + 60]], quad: [[x, y], [x + 160, y], [x + 160, y + 60], [x, y + 60]], corners: [[x, y], [x + 160, y], [x + 160, y + 60], [x, y + 60]], bend: 0, color: '#222222', width: 160, height: 60 })
  await page.route('**/nyxdiffusion/text/session**', async (route) => {
    const answer = await route.fetch()
    await route.fulfill({ response: answer, json: { ...(await answer.json()), found: [area(60, 100), area(60, 400)] } })
  })
  await opened(page, request, 660020, 'Text')
  const line = side(page).locator('[data-found-areas]')
  await expect(line).toHaveText('Possible text areas: 2')
  const box = (await canvas(page).locator('svg.size-full').boundingBox())!
  const over = (x: number, y: number) => page.mouse.move(box.x + (x / 512) * box.width, box.y + (y / 768) * box.height)
  const exclude = page.getByRole('button', { name: 'Not text: exclude this area' })
  await expect(exclude).toHaveCount(0)
  await over(140, 130)
  await exclude.click()
  await expect(line).toContainText('Possible text areas: 1')
  // Put aside: pointed at again it is nothing, the other one still can be.
  await over(300, 300)
  await over(140, 130)
  await expect(exclude).toHaveCount(0)
  await over(140, 430)
  await exclude.click()
  await expect(line).toContainText('Possible text areas: 0')
  await side(page).getByRole('button', { name: 'Bring back the excluded: 2' }).click()
  await expect(line).toHaveText('Possible text areas: 2')
})

test('img2img says what of the picture’s making it does not use', async ({ page, request }) => {
  // The picture is told to have been made with two regions and a Pose reference.
  await page.route('**/nyxdiffusion/library', async (route) => {
    const answer = await route.fetch()
    const body = await answer.json()
    const told = JSON.parse(JSON.stringify(body), (key, value) =>
      key === 'params' && value && typeof value === 'object' ? { ...value, regions: { split: 'columns', prompts: ['a cat', 'a dog'], ratios: [1, 1] }, refs: [{ id: 'one' }] } : value,
    )
    await route.fulfill({ response: answer, json: told })
  })
  await opened(page, request, 660021, 'img2img')
  await expect(side(page).locator('[data-left-out]')).toHaveText('Not used here from how the picture was made: 2 regions, 1 reference image.')
})

/** A stroke over the picture, from and to in shares of it. */
async function paint(page: Page, from: [number, number], to: [number, number]) {
  const box = (await canvas(page).getByRole('application').boundingBox())!
  await page.mouse.move(box.x + from[0] * box.width, box.y + from[1] * box.height)
  await page.mouse.down()
  await page.mouse.move(box.x + to[0] * box.width, box.y + to[1] * box.height, { steps: 6 })
  await page.mouse.up()
}
const strokes = (page: Page) => canvas(page).locator('[data-stroke]')

test('Retouch: strokes are painted, taken back, wiped one by one, and kept as a new version', async ({ page, request }) => {
  await opened(page, request, 660101, 'Retouch')
  await expect(top(page, 'Keep')).toBeDisabled()
  const asked: { strokes: { how: string; size: number; strength: number }[]; detail: number }[] = []
  page.on('request', (call) => { if (call.url().endsWith('/retouch/preview')) asked.push(call.postDataJSON().retouch) })
  await paint(page, [0.3, 0.3], [0.5, 0.3])
  await expect(page.getByRole('img', { name: 'The picture retouched' })).toBeVisible()
  await side(page).getByRole('radio', { name: 'Tones' }).click()
  await type(page, 'Strength', '35')
  await paint(page, [0.3, 0.6], [0.6, 0.6])
  await expect.poll(() => asked.at(-1)?.strokes.map(({ how, strength }) => [how, strength])).toEqual([['spot', 100], ['tone', 35]])
  // Each brush has its own size.
  expect(asked.at(-1)!.strokes[1].size).toBeGreaterThan(asked.at(-1)!.strokes[0].size)

  await page.keyboard.press('Control+z')
  await expect.poll(() => asked.at(-1)?.strokes.length).toBe(1)
  await page.keyboard.press('Control+y')
  await expect.poll(() => asked.at(-1)?.strokes.length).toBe(2)

  // The strokes are seen with the eraser in hand; a click takes one, beside them nothing.
  await expect(strokes(page)).toHaveCount(0)
  await page.getByRole('radio', { name: 'Eraser' }).click()
  await expect(strokes(page)).toHaveCount(2)
  await paint(page, [0.9, 0.9], [0.9, 0.9])
  await expect(strokes(page)).toHaveCount(2)
  await paint(page, [0.4, 0.3], [0.4, 0.3])
  await expect(strokes(page)).toHaveCount(1)
  await expect.poll(() => asked.at(-1)?.strokes.map(({ how }) => how)).toEqual(['tone'])

  await expect(top(page, 'Keep')).toBeEnabled()
  await top(page, 'Keep').click()
  await expect(strokes(page)).toHaveCount(0)
  await expect(top(page, 'Keep')).toBeDisabled()
  const { tray } = await (await request.get('/nyxdiffusion/library')).json()
  expect(tray.some((entry: { params: { seed: number }; final?: string }) => entry.params.seed === 660101 && entry.final)).toBe(true)
})

test('Retouch: with every stroke cleared there is nothing to keep', async ({ page, request }) => {
  await opened(page, request, 660102, 'Retouch')
  const clear = side(page).getByRole('button', { name: 'Clear the strokes' })
  await expect(clear).toBeDisabled()
  await paint(page, [0.5, 0.5], [0.5, 0.5]) // one dot is a stroke
  await expect(page.getByRole('img', { name: 'The picture retouched' })).toBeVisible()
  await clear.click()
  await expect(page.getByRole('img', { name: 'The picture retouched' })).toHaveCount(0)
  await expect(top(page, 'Keep')).toBeDisabled()
})

test('Colorize by strokes: a colour, none, the eyes and the settings reach the server, and Keep', async ({ page, request }) => {
  await opened(page, request, 660103, 'Colorize')
  await side(page).getByRole('radio', { name: 'Strokes' }).click()
  const asked: { way: string; strokes: { colour: string | null }[]; gap: number; lines: number }[] = []
  page.on('request', (call) => { if (call.url().endsWith('/colour/preview')) asked.push(call.postDataJSON().colour) })
  // An area left as it is alone colours nothing.
  await side(page).getByRole('button', { name: 'No colour: leave the area as it is' }).click()
  await paint(page, [0.2, 0.2], [0.3, 0.2])
  await expect(strokes(page)).toHaveCount(1)
  await expect(top(page, 'Keep')).toBeDisabled()
  await side(page).getByRole('button', { name: '#4263c4' }).click()
  await paint(page, [0.6, 0.6], [0.7, 0.6])
  await expect(page.getByRole('img', { name: 'The picture coloured' })).toBeVisible()
  await type(page, 'Close gaps', '20')
  await expect.poll(() => asked.at(-1)).toMatchObject({ way: 'strokes', gap: 20, lines: 50, strokes: [{ colour: null }, { colour: '#4263c4' }] })
  await side(page).getByRole('button', { name: 'Hide the strokes' }).click()
  await expect(strokes(page)).toHaveCount(0)
  await side(page).getByRole('button', { name: 'Show the strokes' }).click()
  await expect(strokes(page)).toHaveCount(2)
  await expect(top(page, 'Keep')).toBeEnabled()
  await top(page, 'Keep').click()
  await expect(strokes(page)).toHaveCount(0)
})

test('Colorize like a picture: another picture is chosen, variants are made, one is laid under the lines', async ({ page, request }) => {
  const own = await opened(page, request, 660104, 'Colorize')
  const { settings } = await (await request.get('/nyxdiffusion/options')).json()
  await request.post('/nyxdiffusion/sheet', { data: { request: { ...settings, prompt: 'a red door', count: 1, width: 512, height: 512, seed: 660105, cards: [], refs: [] } } })
  await settled(request)
  const other = (await sheets(request))[0].pictures[0].id as string
  expect((await request.post('/nyxdiffusion/mark', { data: { id: other, picked: true } })).ok()).toBe(true)
  await page.reload()
  await tool(page, 'Colorize')
  await side(page).getByRole('radio', { name: 'Reference' }).click()
  const run = side(page).getByRole('button', { name: 'Colour it' })
  await expect(run).toBeDisabled()
  const choose = async (seed: string) => {
    await side(page).getByRole('button', { name: /^Choose/ }).click()
    await page.getByRole('dialog', { name: 'Picture to follow' }).getByRole('button', { name: `Seed ${seed}` }).click()
  }
  // Its own picture is no reference.
  await choose('660104')
  await expect(side(page).getByText('Pick another picture: this is the one being coloured.')).toBeVisible()
  await expect(run).toBeDisabled()
  await choose('660105')
  const sent = page.waitForRequest((call) => call.url().endsWith('/nyxdiffusion/fix/instruct'))
  await side(page).getByRole('textbox', { name: 'Colours in words' }).fill(' silver hair ')
  await run.click()
  const body = (await sent).postDataJSON()
  expect(body).toMatchObject({ id: own, references: [other], count: 1 })
  expect(body.words).toMatch(/^Color image 1 .* of image 1\. silver hair$/)
  const laid = page.waitForRequest((call) => call.url().endsWith('/colour/preview'))
  expect((await laid).postDataJSON().colour).toMatchObject({ way: 'picture', own_lines: false, strength: 1 })
  await expect(page.getByRole('img', { name: 'The picture coloured' })).toBeVisible()
  const next = page.waitForRequest((call) => call.url().endsWith('/colour/preview'))
  await side(page).getByRole('switch', { name: 'Keep my lines' }).click()
  expect((await next).postDataJSON().colour.own_lines).toBe(true)
  await expect(top(page, 'Keep')).toBeEnabled()
})

test('[FIX-001] Inpaint: what makes the mask stands in a column beside the picture, once', async ({ page, request }) => {
  await opened(page, request, 660020, 'Inpaint')
  const bar = page.getByRole('toolbar', { name: 'Mask' })
  await expect(bar.getByRole('radio', { name: 'Brush', exact: true })).toHaveAttribute('data-state', 'on')
  for (const name of ['Brush', 'Eraser', 'Colour']) await expect(page.getByRole('radio', { name, exact: true })).toHaveCount(1)
  await expect(page.getByRole('button', { name: 'Invert', exact: true })).toHaveCount(1)
  // One under another, left of the canvas, and over none of it.
  const box = (await bar.boundingBox())!
  const room = (await canvas(page).boundingBox())!
  expect(box.x + box.width).toBeLessThanOrEqual(room.x)
  expect(box.height).toBeGreaterThan(box.width * 2)
  // With the keyboard, and only what the chosen action has.
  await bar.getByRole('radio', { name: 'Brush', exact: true }).focus()
  await page.keyboard.press('ArrowDown')
  await expect(bar.getByRole('radio', { name: 'Eraser' })).toBeFocused()
  await side(page).getByRole('radio', { name: 'Remove it' }).click()
  await expect(bar.getByRole('radio', { name: 'Colour' })).toHaveCount(0)
})

test('[FIX-072] a closed stroke keeps its shape', () => {
  const circle = Array.from({ length: 41 }, (_, i): [number, number] => [100 + 50 * Math.cos((i * Math.PI) / 20), 100 + 50 * Math.sin((i * Math.PI) / 20)])
  const kept = simplify(circle, 0.75)
  expect(kept.length).toBeGreaterThan(8)
  expect(Math.max(...kept.map((p) => p[0])) - Math.min(...kept.map((p) => p[0]))).toBeGreaterThan(95)
  expect(simplify([[0, 0], [50, 0.2], [100, 0]], 0.75)).toEqual([[0, 0], [100, 0]])
})
