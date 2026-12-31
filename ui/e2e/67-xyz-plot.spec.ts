import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

import { choose, goTo, open, results, settled, sheets } from './helpers'

// The X/Y/Z plot: three axes, a field for each kind of value, the plot shown
// before it is made, and what a made one gives back to the form.

const aside = (page: Page) => page.locator('aside').first()
const axis = (page: Page, letter: 'X' | 'Y' | 'Z') => page.getByRole('combobox', { name: `${letter} axis` })
const add = (page: Page, letter: 'X' | 'Y' | 'Z') => page.getByLabel(`${letter} axis: add a value`)
const run = (page: Page) => aside(page).getByRole('button', { name: /^Generate/ })
const values = (page: Page, letter: 'X' | 'Y' | 'Z') => page.getByRole('group', { name: `${letter} axis`, exact: true }).locator('[data-value]')
const asked = (page: Page) => page.waitForRequest((asking) => asking.url().endsWith('/nyxdiffusion/matrix') && asking.method() === 'POST')
interface Sent {
  request: { prompt: string; seed: number; cfg: number; steps: number }
  x: unknown
  y: unknown
  z: unknown
  sheet?: string
  places?: number[][]
}

async function plot(page: Page, prompt = 'a lighthouse at dusk') {
  await open(page)
  await goTo(page, 'X/Y/Z plot')
  await page.getByLabel('Prompt', { exact: true }).fill(prompt)
}
async function put(page: Page, letter: 'X' | 'Y' | 'Z', kind: string, text: string) {
  await choose(page, axis(page, letter), kind)
  await add(page, letter).fill(text)
  await add(page, letter).press('Enter')
}
interface Made {
  id: string
  pictures: { id: string; width: number; height: number; params: { seed: number; steps: number; prompt: string } }[]
}
const newest = async (request: APIRequestContext) => (await sheets(request))[0] as unknown as Made
/** Press Generate and wait for its pictures: the answer first, or the queue is still empty. */
async function make(page: Page, request: APIRequestContext) {
  const answer = page.waitForResponse((got) => got.url().endsWith('/nyxdiffusion/matrix'))
  await run(page).click()
  expect((await answer).status()).toBe(200)
  await settled(request)
}

test('[GEN-017] a cell of a plot keeps its own picture after Hires fix: the table compares like with like', async ({ page, request }) => {
  await plot(page, 'a mill by a stream')
  await put(page, 'X', 'CFG', '3, 5')
  await make(page, request)
  const [first] = (await newest(request)).pictures
  await request.post('/nyxdiffusion/mark', { data: { id: first.id, picked: true } })
  await request.post('/nyxdiffusion/finish', { data: { ids: [first.id], how: { scale: 1.5, denoise: 0.4 } } })
  await settled(request)
  await page.reload()
  const cell = page.getByRole('region', { name: 'CFG', exact: true }).first().locator('.tile-box').first()
  await expect(cell.locator('img')).toHaveAttribute('src', new RegExp(first.id))
  // The same among the results of Generate.
  await goTo(page, 'Generate')
  await results(page)
  await expect(page.locator('main .tile-box').first().locator('img')).toHaveAttribute('src', new RegExp(first.id))
})

test('three axes: the plot shows before it is made, then a table for each value of Z', async ({ page, request }) => {
  await plot(page)
  await expect(run(page)).toBeDisabled()
  await expect(page.getByText('X axis: add a value.')).toBeVisible()
  await put(page, 'X', 'CFG', '3, 5')
  const preview = page.getByRole('region', { name: 'Preview of the plot' })
  await expect(preview.getByRole('table')).toHaveCount(1)
  await expect(preview.getByRole('cell')).toHaveCount(2)
  await expect(preview.getByRole('columnheader')).toHaveText(['CFG 3', 'CFG 5'])
  await put(page, 'Y', 'Steps', '10, 12')
  await put(page, 'Z', 'Sampler', 'euler a')
  // A name in any case is the one the list has.
  await expect(values(page, 'Z')).toHaveText(['Euler a'])
  await add(page, 'Z').fill('Euler')
  await add(page, 'Z').press('Enter')
  await expect(preview.getByRole('table')).toHaveCount(2)
  await expect(preview.getByRole('cell')).toHaveCount(8)
  await expect(page.locator('[data-estimate]')).toContainText('2 × 2 × 2 · 8 pictures')

  const sent = asked(page)
  await run(page).click()
  const body = (await sent).postDataJSON() as Sent
  expect([body.x, body.y, body.z]).toEqual([{ kind: 'cfg', values: '3\n5' }, { kind: 'steps', values: '10\n12' }, { kind: 'sampler', values: 'Euler a\nEuler' }])
  await expect(preview).toHaveCount(0)
  await settled(request)
  const made = page.getByRole('region', { name: 'CFG × Steps × Sampler' }).first()
  await expect(made.getByRole('table')).toHaveCount(2)
  await expect(made.locator('[data-tile]')).toHaveCount(8)
  await expect(made.getByRole('heading', { level: 3 })).toHaveText(['SamplerEuler a', 'SamplerEuler'])
  const pictures = (await newest(request)).pictures
  expect(new Set(pictures.map((one) => one.params.seed)).size).toBe(1)

  // The pointer on a cell lights its row's and its column's headings, in its own table alone.
  await made.getByRole('table').nth(1).getByRole('cell').nth(1).hover()
  await expect(made.locator('[data-lit]')).toHaveText(['CFG 5', 'Steps 10'])
  // Every table is in view as a whole, in the middle of the room.
  const table = await made.getByRole('table').first().boundingBox()
  const main = await page.locator('main').boundingBox()
  expect(table!.height).toBeLessThan(main!.height)
  // A change of the form shows the next plot; the form as it was asked for does not.
  await values(page, 'Z').getByRole('button').first().click()
  await expect(preview).toHaveCount(1)
  // Without the middle axis X and Z are the two of a plain plot.
  await choose(page, axis(page, 'Y'), 'Nothing')
  await expect(preview.getByRole('columnheader')).toHaveCount(3)
  await expect(preview.getByRole('rowheader')).toHaveText(['Euler'])
})

test('numbers: A1111’s ranges, a pasted list, From-To-Step, and what is out of the limits', async ({ page }) => {
  await plot(page)
  await choose(page, axis(page, 'X'), 'CFG')
  const typed = async (text: string, made: string[]) => {
    await add(page, 'X').fill(text)
    await add(page, 'X').press('Enter')
    await expect(values(page, 'X')).toHaveText(made)
    for (let left = made.length; left > 0; left--) await add(page, 'X').press('Backspace')
    await expect(values(page, 'X')).toHaveCount(0)
  }
  await typed('1-5', ['1', '2', '3', '4', '5'])
  await typed('1-5 (+2)', ['1', '3', '5'])
  await typed('10-5 (-3)', ['10', '7'])
  await typed('1-2 [3]', ['1', '1.5', '2'])
  await typed('3 5 5 7', ['3', '5', '7'])
  // A comma puts in what is before it, and the field goes on.
  await add(page, 'X').pressSequentially('3,4.5,')
  await expect(values(page, 'X')).toHaveText(['3', '4.5'])
  await expect(add(page, 'X')).toHaveValue('')
  await page.evaluate(`(() => {
    const field = document.querySelector('[aria-label="X axis: add a value"]')
    const data = new DataTransfer(); data.setData('text', '6\\n7; 8')
    field.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  })()`)
  await expect(values(page, 'X')).toHaveText(['3', '4.5', '6', '7', '8'])
  await aside(page).getByRole('button', { name: 'Clear', exact: true }).click()

  await page.getByRole('button', { name: 'X axis: a range' }).click()
  await page.getByLabel('X axis: Start value').fill('4')
  await page.getByLabel('X axis: End value').fill('5')
  await page.getByLabel('X axis: Increment').fill('0')
  await expect(page.getByRole('button', { name: 'Add 0' })).toBeDisabled()
  await page.getByLabel('X axis: Increment').fill('0.5')
  await expect(aside(page).getByText('4 · 4.5 · 5')).toBeVisible()
  await page.getByRole('button', { name: 'Add 3' }).click()
  await expect(values(page, 'X')).toHaveText(['4', '4.5', '5'])

  await add(page, 'X').fill('99')
  await add(page, 'X').press('Enter')
  await expect(page.getByText('99 is outside 1 to 30.')).toBeVisible()
  await expect(run(page)).toBeDisabled()
  await page.getByRole('button', { name: 'Remove 99' }).click()
  await add(page, 'X').fill('many')
  await add(page, 'X').press('Enter')
  await expect(page.getByText('“many” is not a number.')).toBeVisible()
  // Another kind starts empty.
  await choose(page, axis(page, 'X'), 'Steps')
  await expect(values(page, 'X')).toHaveCount(0)
})

test('prompts in rows, the original beside them, Prompt S/R, and axes that change places', async ({ page, request }) => {
  await plot(page, 'a red coat')
  const row = (number: number) => page.getByLabel(`X axis: prompt ${number}`)
  await row(1).fill('rain')
  await row(1).press('Enter')
  await expect(row(2)).toBeFocused()
  await row(2).fill('snow\nfog')
  await expect(row(3)).toHaveValue('fog')
  await page.getByRole('button', { name: 'Remove prompt 2' }).click()
  await expect(row(2)).toHaveValue('fog')
  await expect(row(3)).toHaveCount(0)
  await page.getByLabel('With the original beside them').check()
  const preview = page.getByRole('region', { name: 'Preview of the plot' })
  await expect(preview.getByRole('columnheader')).toHaveText(['Original', 'rain', 'fog'])

  await choose(page, axis(page, 'Y'), 'Prompt S/R')
  await page.getByLabel('Y axis: prompt 1').fill('red')
  await expect(page.getByText('Prompt S/R: enter the replacement text.')).toBeVisible()
  await page.getByLabel('Y axis: prompt 2').fill('blue')
  await page.getByRole('button', { name: 'Swap X axis and Y axis' }).click()
  await expect(axis(page, 'X')).toHaveText('Prompt S/R')
  await expect(preview.getByRole('columnheader')).toHaveText(['Text', 'red', 'blue'])
  await expect(preview.getByRole('rowheader')).toHaveText(['Original', 'rain', 'fog'])
  await make(page, request)
  const pictures = (await newest(request)).pictures
  expect(pictures.map((one) => one.params.prompt).sort()).toEqual(['a blue coat', 'a blue coat, fog', 'a blue coat, rain', 'a red coat', 'a red coat, fog', 'a red coat, rain'])

  // What is not in the prompt is said by the server.
  await page.getByLabel('X axis: prompt 1').fill('violin')
  await run(page).click()
  await expect(page.getByText('Prompt S/R did not find “violin” in the prompt or the negative prompt.')).toBeVisible()
  // The same thing on two axes is not made.
  await put(page, 'X', 'CFG', '3, 5')
  await put(page, 'Y', 'CFG', '4')
  await expect(page.getByText('Two axes use the same setting. Change one.')).toBeVisible()
  await expect(run(page)).toBeDisabled()
})

test('a picture’s place is applied to the form, with Undo; its seed only when asked', async ({ page, request }) => {
  await plot(page)
  await page.getByLabel('Seed', { exact: true }).fill('-1')
  await put(page, 'X', 'CFG', '3, 7.5')
  await choose(page, axis(page, 'Y'), 'Added to the prompt')
  await page.getByLabel('Y axis: prompt 1').fill('rain')
  await make(page, request)
  const made = page.getByRole('region', { name: 'CFG × Text' }).first()
  await expect(made.locator('[data-tile]')).toHaveCount(2)
  await made.getByRole('cell').nth(1).hover()
  await made.getByRole('cell').nth(1).getByRole('button', { name: /apply its settings/ }).click()
  await expect(page.getByText('Applied: CFG 7.5, Text: rain.')).toBeVisible()
  await expect(page.getByLabel('Prompt', { exact: true })).toHaveValue('a lighthouse at dusk, rain')
  await expect(page.getByLabel('Seed', { exact: true })).toHaveValue('')
  await page.getByRole('button', { name: 'Undo', exact: true }).last().click()
  await expect(page.getByLabel('Prompt', { exact: true })).toHaveValue('a lighthouse at dusk')
  // By the key as well.
  await made.locator('[data-tile]').first().focus()
  await page.keyboard.press('a')
  await expect(page.getByText('Applied: CFG 3, Text: rain.')).toBeVisible()
  // The number is in the settings themselves, not in the notice alone.
  await goTo(page, 'Generate')
  await expect(page.getByRole('button', { name: /^Generation settings:.* CFG 3 ·/ })).toBeVisible()
  await goTo(page, 'X/Y/Z plot')
  const seed = String((await newest(request)).pictures[0].params.seed)
  await made.getByRole('button', { name: `seed ${seed}`, exact: true }).click()
  await expect(page.getByLabel('Seed', { exact: true })).toHaveValue(seed)
  await page.getByRole('button', { name: 'Random seed' }).click()
  await expect(page.getByLabel('Seed', { exact: true })).toHaveValue('')
  await page.getByRole('button', { name: 'Seed of the last picture' }).click()
  await expect(page.getByLabel('Seed', { exact: true })).toHaveValue(seed)
})

test('a plot again with a new seed, the missing ones made into it after a reload, and saved as one PNG', async ({ page, request }) => {
  await plot(page)
  await put(page, 'X', 'Steps', '10, 11, 12')
  await make(page, request)
  const first = await newest(request)
  const made = page.getByRole('region', { name: 'Steps', exact: true })
  await expect(made.first().locator('[data-tile]')).toHaveCount(3)
  await made.first().getByRole('button', { name: 'New seed' }).click()
  await expect(made.first().locator('[data-tile]')).toHaveCount(3)
  await expect.poll(async () => (await newest(request)).id).not.toBe(first.id)
  await settled(request)
  const second = await newest(request)
  expect(second.pictures.map((one) => one.params.steps).sort()).toEqual([10, 11, 12])
  expect(second.pictures[0].params.seed).not.toBe(first.pictures[0].params.seed)

  // A run that made only two of its three: only the third is made, with the plot's seed.
  const id = 'c0ffee'.repeat(5) + String(Date.now() % 100).padStart(2, '0')
  await page.route('**/nyxdiffusion/matrix', (route) => route.continue({ postData: JSON.stringify({ ...route.request().postDataJSON(), sheet: id, places: [[0, 0, 0], [2, 0, 0]] }) }), { times: 1 })
  await run(page).click()
  await expect.poll(async () => (await newest(request)).id).toBe(id)
  await settled(request)
  const third = await newest(request)
  expect(third.pictures.map((one) => one.params.steps).sort()).toEqual([10, 12])
  await page.reload()
  await goTo(page, 'X/Y/Z plot')
  const sent = asked(page)
  await made.first().getByRole('button', { name: 'Make the missing 1' }).click()
  const body = (await sent).postDataJSON() as Sent
  expect([body.sheet, body.places, body.request.seed]).toEqual([id, [[1, 0, 0]], third.pictures[0].params.seed])
  await settled(request)
  await expect(made.first().locator('[data-tile]')).toHaveCount(3)
  await expect(made.first().getByRole('button', { name: /Make the missing/ })).toHaveCount(0)

  const saving = page.waitForEvent('download')
  await made.first().getByRole('button', { name: 'Save as PNG' }).click()
  const file = await saving
  expect(file.suggestedFilename()).toMatch(/^xyz-\d+-[0-9a-f]{8}\.png$/)
  const stream = await file.createReadStream()
  const parts: Uint8Array[] = []
  for await (const part of stream) parts.push(part as Uint8Array)
  const bytes = new DataView(Uint8Array.from(parts.flatMap((part) => Array.from(part))).buffer)
  // Three pictures side by side and the headings above them.
  const { width, height } = second.pictures[0]
  expect(bytes.getUint32(0)).toBe(0x89504e47)
  expect(bytes.getUint32(16)).toBeGreaterThan(width * 3)
  expect(bytes.getUint32(20)).toBeGreaterThan(height)
  expect(bytes.getUint32(20)).toBeLessThan(height * 1.5)
})

test('[PLOT-006] New seed on a plot with a Seed axis draws new seeds for it', async ({ page, request }) => {
  await plot(page, 'a windmill in the fog')
  await put(page, 'X', 'Seed', '1, 2, 3')
  await make(page, request)
  const first = await newest(request)
  expect(first.pictures.map((one) => one.params.seed).sort()).toEqual([1, 2, 3])
  await page.getByRole('region', { name: 'Seed', exact: true }).first().getByRole('button', { name: 'New seed' }).click()
  await expect.poll(async () => (await newest(request)).id).not.toBe(first.id)
  await settled(request)
  const seeds = (await newest(request)).pictures.map((one) => one.params.seed)
  expect(new Set(seeds).size).toBe(3)
  expect(seeds.filter((seed) => seed <= 3)).toEqual([])
})

test('[PLOT-007] block weights that cannot be read are red and say why, and nothing is made without them', async ({ page }) => {
  await page.route('**/nyxdiffusion/options', async (route) => {
    const answer = await (await route.fetch()).json()
    // One LoRA's name begins the other's: what is typed after it stays in the field.
    return route.fulfill({ json: { ...answer, loras: ['detail', 'detail_slider', ...answer.loras], loraBlocks: { ...answer.loraBlocks, can: true } } })
  })
  await plot(page, 'a windmill in the fog')
  await choose(page, axis(page, 'X'), 'LoRA blocks')
  await page.getByLabel('Which LoRA').pressSequentially('detail_slider', { delay: 30 })
  await expect(page.getByLabel('Which LoRA')).toHaveValue('detail_slider')
  const type = async (text: string) => {
    await add(page, 'X').fill(text)
    await add(page, 'X').press('Enter')
  }
  await type('STYLE')
  await type('1, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 0.5')
  await expect(run(page)).toBeEnabled()
  for (const [bad, why] of [
    ['1,0,0,0,0.5', /12, 17, 20 or 26 numbers/],
    ['1,0,0,0,0,0,0,0,1,1,1,x', /“x” is not a number/],
    ['1,0,0,0,0,0,0,0,1,1,1,9', /9 is outside -2 to 2/],
  ] as const) {
    await type(bad)
    const chip = page.locator(`[data-value="${bad}"]`)
    // Under the pointer the page's own tooltip takes the title over.
    await expect.poll(() => chip.evaluate((one) => one.getAttribute('title') || one.getAttribute('aria-description'))).toMatch(why)
    await expect(run(page)).toBeDisabled()
    await chip.getByRole('button').click()
    await expect(run(page)).toBeEnabled()
  }
})

test('every picture of a plot is zoomed at the same place, moved together, and whole again', async ({ page, request }) => {
  await page.setViewportSize({ width: 1600, height: 1000 })
  await plot(page, 'a harbour wall')
  await put(page, 'X', 'CFG', '3, 5')
  await make(page, request)
  // This plot, not one of the tests before: that one is moved down while it is measured.
  const { pictures } = await newest(request)
  const made = page.getByRole('region', { name: 'CFG', exact: true }).filter({ has: page.locator(`img[src*="${pictures[0].id}"]`) })
  const cells = made.locator('[data-tile]')
  await expect(cells).toHaveCount(2)
  // Until a picture is there its place has another height.
  for (const index of [0, 1]) await expect.poll(() => cells.nth(index).locator('img').evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true)
  /** What part of its picture a cell shows: how large, and where its left top corner is. */
  const seen = async (index: number) => {
    const cell = (await cells.nth(index).boundingBox())!
    const picture = (await cells.nth(index).locator('img').boundingBox())!
    return { scale: picture.width / cell.width, left: (cell.x - picture.x) / picture.width, top: (cell.y - picture.y) / picture.height }
  }
  const alike = async () => {
    const [a, b] = [await seen(0), await seen(1)]
    for (const key of ['scale', 'left', 'top'] as const) expect(Math.abs(a[key] - b[key]), key).toBeLessThan(0.01)
    return a
  }
  expect((await alike()).scale).toBeCloseTo(1, 1)
  const box = (await cells.first().boundingBox())!
  // The wheel alone scrolls the page; with Ctrl it zooms about the pointer.
  await page.mouse.move(box.x + box.width * 0.25, box.y + box.height * 0.25)
  await page.mouse.wheel(0, -100)
  expect((await alike()).scale).toBeCloseTo(1, 1)
  await page.keyboard.down('Control')
  for (let step = 0; step < 4; step++) await page.mouse.wheel(0, -100)
  await page.keyboard.up('Control')
  await expect(made.getByRole('button', { name: 'Reset zoom · 244%' })).toHaveAttribute('aria-pressed', 'true')
  const near = await alike()
  expect(near.scale).toBeCloseTo(1.25 ** 4, 1)
  expect(near.left + 0.25 / near.scale).toBeCloseTo(0.25, 1)
  // A drag in one moves both, and picks neither.
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.05, box.y + box.height * 0.1, { steps: 5 })
  await page.mouse.up()
  const moved = await alike()
  expect(moved.left).toBeGreaterThan(near.left + 0.05)
  await expect(cells.first()).toHaveAttribute('aria-pressed', 'false')
  await expect(cells.nth(1)).toHaveAttribute('aria-pressed', 'false')
  // Never past the edge of the picture.
  await page.mouse.down()
  await page.mouse.move(box.x - box.width * 4, box.y - 200, { steps: 5 })
  await page.mouse.up()
  const edge = await alike()
  expect(edge.left).toBeCloseTo(1 - 1 / edge.scale, 1)
  // A click without a drag still picks.
  await cells.first().click()
  await expect(cells.first()).toHaveAttribute('aria-pressed', 'true')
  await made.getByRole('button', { name: /^Reset zoom/ }).click()
  expect((await alike()).scale).toBeCloseTo(1, 1)
  // The button alone, without a wheel.
  await made.getByRole('button', { name: 'Zoom all' }).click()
  expect((await alike()).scale).toBeCloseTo(2, 1)
})

test('emotions: a drawn face each, chosen by a press, and one of one’s own', async ({ page }) => {
  await plot(page)
  await choose(page, axis(page, 'X'), 'Emotions of one character')
  const faces = page.getByRole('group', { name: /: emotions$/ })
  const all = await faces.getByRole('button').count()
  expect(all).toBeGreaterThan(5)
  await expect(faces.locator('svg[data-face]')).toHaveCount(all)
  // No two are the same drawing.
  const drawn = await faces.locator('svg[data-face] path').evaluateAll((paths) => paths.map((path) => path.getAttribute('d')))
  expect(new Set(drawn).size).toBe(all)
  await faces.getByRole('button', { name: 'sad' }).click()
  await expect(faces.getByRole('button', { name: 'sad' })).toHaveAttribute('aria-pressed', 'true')
  await add(page, 'X').fill('bored')
  await add(page, 'X').press('Enter')
  await expect(faces.getByRole('button', { name: 'sad' })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('region', { name: 'Preview of the plot' }).getByRole('columnheader')).toHaveText(['sad', 'bored'])
  // Pressed again a face is taken off, and what was typed stays.
  await faces.getByRole('button', { name: 'sad' }).click()
  await expect(faces.getByRole('button', { name: 'sad' })).toHaveAttribute('aria-pressed', 'false')
  await expect(page.getByRole('region', { name: 'Preview of the plot' }).getByRole('columnheader')).toHaveText(['bored'])
})

test('[PLOT-001] cells stand close, the one pressed shows at the right with its settings, the negative prompt is open', async ({ page, request }) => {
  await page.setViewportSize({ width: 1600, height: 950 })
  await plot(page, 'a paper boat')
  // The negative prompt is a field under the prompt, not behind anything, and is sent.
  const negative = page.getByLabel('Negative prompt', { exact: true })
  await expect(negative).toBeVisible()
  await negative.fill('blurry')
  await put(page, 'X', 'CFG', '3, 5')
  await put(page, 'Y', 'Steps', '10, 12')
  const sent = asked(page)
  await make(page, request)
  expect(((await sent).postDataJSON() as { request: { negative: string } }).request.negative).toBe('blurry')

  const made = page.getByRole('region', { name: 'CFG × Steps' }).first()
  const boxes = await Promise.all([0, 1, 2].map(async (index) => (await made.getByRole('cell').nth(index).boundingBox())!))
  expect(boxes[1].x - boxes[0].x - boxes[0].width).toBeLessThanOrEqual(2)
  expect(boxes[2].y - boxes[0].y - boxes[0].height).toBeLessThanOrEqual(2)

  const chosen = page.getByRole('complementary', { name: 'Selected picture' })
  await expect(chosen).toContainText('Click a picture of the plot')
  await made.locator('[data-tile]').nth(3).click()
  const row = (name: string) => chosen.locator('dl > div').filter({ has: page.getByText(name, { exact: true }) }).locator('dd')
  await expect(row('CFG')).toHaveText('5')
  await expect(row('Steps')).toHaveText('12')
  await expect(row('Seed')).toHaveText(/^\d+$/)
  await chosen.getByRole('button', { name: 'Apply these settings' }).click()
  await expect(page.getByText('Applied: CFG 5, Steps 12.')).toBeVisible()
  await chosen.getByRole('button', { name: 'View large' }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('Escape')

  // [PLOT-003] After another station the same picture is at the right, and no preview of what is made already.
  await goTo(page, 'Library')
  await goTo(page, 'X/Y/Z plot')
  await expect(row('Steps')).toHaveText('12')

  // Put away, and it stays so; the plot takes its room.
  const toggle = page.getByRole('button', { name: 'Selected picture', exact: true })
  const before = (await made.getByRole('cell').first().boundingBox())!.width
  await toggle.click()
  await expect(chosen).toHaveCount(0)
  await expect.poll(async () => (await made.getByRole('cell').first().boundingBox())!.width).toBeGreaterThanOrEqual(before)
  await page.reload()
  await expect(toggle).toHaveAttribute('aria-pressed', 'false')
})

test('[PLOT-002] in a small window the selected picture is folded until it is asked for', async ({ page, request }) => {
  await page.setViewportSize({ width: 1000, height: 700 })
  await plot(page, 'a small kite')
  await put(page, 'X', 'CFG', '3, 5')
  await make(page, request)
  const chosen = page.getByRole('complementary', { name: 'Selected picture' })
  await expect(page.getByRole('region', { name: 'CFG', exact: true }).first().locator('[data-tile]')).toHaveCount(2)
  await expect(chosen).toHaveCount(0)
  await page.getByRole('button', { name: 'Selected picture', exact: true }).click()
  await expect(chosen).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0)
})

test('[PLOT-008] a plot is pinned, its pictures kept and it is taken off the screen on its own line; what goes next is said', async ({ page, request }) => {
  await plot(page, 'a windmill at noon')
  await put(page, 'X', 'CFG', '3, 5')
  await make(page, request)
  const { id } = await newest(request)
  // As the last of those kept, with one of its pictures deleted; a pin answers with the batches too.
  await page.route(/\/nyxdiffusion\/library(\/pin)?$/, async (route) => {
    const answer = await route.fetch()
    const json = await answer.json()
    const sheet = json.sheets.find((one: { id: string }) => one.id === id)
    if (sheet && sheet.pictures.length > 1) Object.assign(sheet, { pictures: sheet.pictures.slice(0, 1), deletable: 1, gone: [[1, 0, 0]] })
    await route.fulfill({ response: answer, json: { ...json, keep: 1, sheets: json.sheets.filter((one: { id: string; trial?: boolean }) => !one.trial || one.id === id) } })
  })
  await page.reload()
  await goTo(page, 'X/Y/Z plot')
  const block = page.getByRole('main').getByRole('region', { name: 'CFG' }).last()
  await expect(block.locator('[data-going]')).toHaveText(' · the next plot or comparison deletes 1 draft')
  await expect(block.getByRole('cell').nth(1)).toHaveText('deleted')
  await expect(block.getByRole('button', { name: 'Make the missing 1' })).toBeVisible()
  await block.getByRole('button', { name: 'Pin beside the new ones' }).click()
  await expect(block.getByRole('button', { name: 'Unpin' })).toBeVisible()
  await block.getByRole('button', { name: 'Unpin' }).click()
  await block.getByRole('button', { name: /^Batch: / }).click()
  await page.getByRole('menuitem', { name: 'Take off this screen' }).click()
  await expect(page.locator(`[data-going]`)).toHaveCount(0)
  await page.getByRole('button', { name: 'Show the 1 cleared batch again' }).click()
  await expect(block.locator('[data-going]')).toBeVisible()
  // Results warn of the next batch of Generate apart from it.
  const { sheets: kept } = await (await request.get('/nyxdiffusion/library')).json()
  expect(kept.find((one: { id: string }) => one.id === id).trial).toBe(true)
})

test('[PLOT-014] a list of samplers and schedules as another program names them is taken', async ({ page, request }) => {
  await plot(page, 'a ferry at dawn')
  const paste = (letter: 'X' | 'Y', text: string) =>
    add(page, letter).evaluate((field, text) => {
      const data = new DataTransfer()
      data.setData('text', text)
      field.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
    }, text)
  await choose(page, axis(page, 'X'), 'Sampler')
  await paste('X', 'euler_ancestral, EULER, Euler a karras, Euler b')
  await expect(values(page, 'X')).toHaveText(['Euler a', 'Euler', 'Euler a Karras', 'Euler b'])
  // A name nobody knows stays, red, and nothing is made with it.
  await expect(aside(page).getByText('“Euler b” is not here.')).toBeVisible()
  await expect(run(page)).toBeDisabled()
  await page.getByRole('button', { name: 'Remove Euler b' }).click()
  await expect(run(page)).toBeEnabled()

  // A schedule axis takes schedules alone, and cannot stand beside a sampler that names one.
  await choose(page, axis(page, 'Y'), 'Schedule type')
  await paste('Y', 'karras, Euler Karras')
  await expect(values(page, 'Y')).toHaveText(['Karras', 'Euler Karras'])
  await expect(values(page, 'Y').nth(1)).toHaveAttribute('title', '“Euler Karras” names a sampler. This axis takes schedule types only.')
  await page.getByRole('button', { name: 'Remove Euler Karras' }).click()
  await expect(aside(page).getByText('“Euler a Karras” sets the schedule type too, and another axis changes it.').first()).toBeVisible()
  await expect(run(page)).toBeDisabled()
  await choose(page, axis(page, 'Y'), 'Nothing')
  await make(page, request)
  const params = (await newest(request)).pictures.map((picture) => picture.params as unknown as { sampler: string; scheduler: string })
  expect(params.map((one) => one.sampler)).toEqual(['Euler a', 'Euler', 'Euler a'])
  expect(params[2].scheduler).toBe('Karras')
  expect(params[0].scheduler).not.toBe('Karras')
})

test('[PLOT-015] after a cell that failed the one being made is the next, not the failed one', async ({ page, request }) => {
  await plot(page, 'a mill in the rain')
  await put(page, 'X', 'CFG', '3, 5, 7')
  await make(page, request)
  const { id, pictures } = await newest(request)
  const second = (pictures as unknown as { id: string; params: { matrix: { x: number } } }[]).find((one) => one.params.matrix.x === 1)!
  // As it stands half-way: the first failed, the second is there, the third is being made.
  await page.route('**/nyxdiffusion/library', async (route) => {
    const answer = await route.fetch()
    const json = await answer.json()
    const sheet = json.sheets.find((one: { id: string }) => one.id === id)
    sheet.pictures = sheet.pictures.filter((one: { params: { matrix: { x: number } } }) => one.params.matrix.x === 1)
    await route.fulfill({ response: answer, json })
  })
  await page.route('**/nyxdiffusion/jobs', async (route) => {
    const answer = await route.fetch()
    const json = await answer.json()
    const job = json.jobs.find((one: { sheet: string }) => one.sheet === id)
    Object.assign(job, { state: 'running', done: 1, total: 3, progress: 0.5, notes: { failed: 1 } })
    await route.fulfill({ response: answer, json: { ...json, jobs: [job] } })
  })
  await page.reload()
  await goTo(page, 'X/Y/Z plot')
  const cells = page.getByRole('region', { name: 'CFG', exact: true }).filter({ has: page.locator(`img[src*="${second.id}"]`) }).getByRole('cell')
  await expect(cells).toHaveCount(3)
  await expect(cells.nth(2)).toContainText('being made')
  await expect(cells.nth(0)).not.toContainText('being made')
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})
