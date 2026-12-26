import { expect, test, type APIRequestContext, type Page, type Route } from '@playwright/test'

import { goTo, open, settled, sheets } from './helpers'

/* What is being made in a tool of Fix stays with its picture: another tool, another picture and
 * another station may be opened meanwhile, and an answer that comes late never lands on another. */

const tools = (page: Page) => page.getByRole('group', { name: 'Tool of the Fix station' })
const tool = (page: Page, name: string) => tools(page).getByRole('button', { name, exact: true }).click()
const side = (page: Page) => page.locator('[data-tool-panel] aside')
const canvas = (page: Page) => page.locator('[data-canvas]')
const top = (page: Page, name: string) => page.locator('header').first().getByRole('button', { name, exact: true })
const mask = (page: Page) => canvas(page).locator('rect[data-mask]')

/** Two pictures of 512 × 768 in the tray, the first of them in Fix with a tool open. */
async function two(page: Page, request: APIRequestContext, seed: number, name: string) {
  const { settings } = await (await request.get('/nyxdiffusion/options')).json()
  const { tray } = await (await request.get('/nyxdiffusion/library')).json()
  for (const entry of tray) await request.post('/nyxdiffusion/mark', { data: { id: entry.id, picked: false } })
  expect((await request.post('/nyxdiffusion/sheet', { data: { request: { ...settings, prompt: 'a stone bridge', count: 2, width: 512, height: 768, seed, cards: [], refs: [], controls: [] } } })).ok()).toBe(true)
  await settled(request)
  const ids = (await sheets(request))[0].pictures.map((picture) => picture.id)
  for (const id of ids) expect((await request.post('/nyxdiffusion/mark', { data: { id, picked: true } })).ok()).toBe(true)
  await page.addInitScript((kept) => {
    if (sessionStorage.getItem('begun')) return
    sessionStorage.setItem('begun', '1')
    localStorage.setItem('nyxdiffusion.station', JSON.stringify(kept))
  }, { station: 'fix', fixing: ids[0] })
  await page.setViewportSize({ width: 1600, height: 1000 })
  await open(page)
  await tool(page, name)
  await expect(side(page)).toBeVisible()
  await expect(canvas(page).locator('img, svg').first()).toBeVisible()
  return ids
}
/** The picture of the tray sent to Fix. */
async function fix(page: Page, id: string) {
  await page.locator('footer').getByRole('button', { name: /^Seed/ }).filter({ has: page.locator(`img[src*="${id}"]`) }).hover()
  await page.locator('[data-tray-panel]').getByRole('button', { name: 'Fix', exact: true }).click()
  await page.mouse.move(700, 5)
}
async function paint(page: Page, from: [number, number], to: [number, number]) {
  const box = (await canvas(page).locator('img').first().boundingBox())!
  await page.mouse.move(box.x + box.width * from[0], box.y + box.height * from[1])
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * to[0], box.y + box.height * to[1], { steps: 5 })
  await page.mouse.up()
}
/** Answers of an address are held back until `go`. */
async function held(page: Page, address: string | RegExp) {
  let go: () => void = () => undefined
  const gone = new Promise<void>((done) => { go = done })
  await page.route(address, async (route: Route) => { await gone; await route.continue().catch(() => undefined) })
  return () => go()
}
const area = (x: number, y: number) => ({ outline: [[x, y], [x + 160, y], [x + 160, y + 60], [x, y + 60]], quad: [[x, y], [x + 160, y], [x + 160, y + 60], [x, y + 60]], corners: [[x, y], [x + 160, y], [x + 160, y + 60], [x, y + 60]], bend: 0, color: '#222222', width: 160, height: 60 })
/** A line of old text picked in the Text tool, and its new text. */
async function line(page: Page, text: string, plain = false) {
  await page.route('**/nyxdiffusion/text/pick', (route) => route.fulfill({ json: { recipe: { at: [140, 130] }, selection: area(60, 100), reading: '' } }))
  if (!plain) await page.route('**/nyxdiffusion/text/preview', (route) => route.fulfill({ json: { version: 1, empty: false, count: 1 } }))
  await paint(page, [0.25, 0.17], [0.25, 0.17])
  const field = side(page).getByRole('textbox').first()
  await field.fill(text)
  return field
}

test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

test('[FIX-002] strokes, marks, sides and settings are there after another tool, another picture and another station', async ({ page, request }) => {
  const [first, second] = await two(page, request, 1030001, 'Inpaint')
  await page.getByRole('radio', { name: 'Brush', exact: true }).click()
  await paint(page, [0.3, 0.4], [0.6, 0.4])
  await expect(mask(page)).toBeVisible()
  await side(page).getByLabel('What should be here').fill('a red kite')

  await tool(page, 'Retouch')
  await paint(page, [0.3, 0.3], [0.5, 0.3])
  await expect(page.getByRole('img', { name: 'The picture retouched' })).toBeVisible()
  await tool(page, 'Outpaint')
  const left = side(page).getByRole('spinbutton').first()
  await left.fill('128')
  await left.press('Enter')
  await expect(left).toHaveValue('128')
  await tool(page, 'Puppet warp')
  await page.getByRole('radio', { name: 'Brush' }).click()
  await paint(page, [0.4, 0.5], [0.6, 0.5])
  await expect(side(page).locator('[data-step-done]')).toHaveCount(1)
  await tool(page, 'Adjust')
  const exposure = side(page).getByRole('slider', { name: 'Saturation', exact: true }).first()
  if (!(await exposure.count())) await side(page).getByRole('button', { name: /^Colour/ }).first().click()
  await exposure.focus()
  for (let press = 0; press < 5; press += 1) await page.keyboard.press('ArrowRight')
  const lit = await exposure.getAttribute('aria-valuenow')

  // Another picture has none of it.
  await fix(page, second)
  await expect(exposure).not.toHaveAttribute('aria-valuenow', lit!)
  await tool(page, 'Inpaint')
  await expect(page.getByRole('button', { name: 'Undo stroke' })).toBeDisabled()
  await expect(mask(page)).toHaveCount(0)
  await tool(page, 'Outpaint')
  await expect(left).toHaveValue('0')
  await goTo(page, 'Library')
  await fix(page, first)

  await expect(left).toHaveValue('128')
  await tool(page, 'Inpaint')
  await expect(mask(page)).toBeVisible()
  await expect(side(page).getByLabel('What should be here')).toHaveValue('a red kite')
  await tool(page, 'Retouch')
  await expect(page.getByRole('img', { name: 'The picture retouched' })).toBeVisible()
  await tool(page, 'Puppet warp')
  await expect(side(page).locator('[data-step-done]')).toHaveCount(1)
  await tool(page, 'Adjust')
  await expect(exposure).toHaveAttribute('aria-valuenow', lit!)
  await expect(top(page, 'Undo')).toBeEnabled()
})

test('[FIX-003] marks of Anatomy and lines of Text stay with their picture', async ({ page, request }) => {
  const [first, second] = await two(page, request, 1030011, 'Anatomy')
  await page.getByRole('navigation', { name: 'Tools of Anatomy' }).getByRole('button', { name: 'Mask' }).click()
  await paint(page, [0.3, 0.3], [0.5, 0.35])
  await expect(top(page, 'Undo')).toBeEnabled()
  await tool(page, 'Text')
  await line(page, 'OPEN LATE')
  await fix(page, second)
  await expect(side(page).getByText('Click the text to replace on the image.')).toBeVisible()
  await tool(page, 'Anatomy')
  await expect(top(page, 'Undo')).toBeDisabled()
  await goTo(page, 'Library')
  await fix(page, first)
  await expect(top(page, 'Undo')).toBeEnabled()
  await expect(page.getByRole('button', { name: 'Clear all marks' })).toBeEnabled()
  await tool(page, 'Text')
  await expect(side(page).getByRole('textbox').first()).toHaveValue('OPEN LATE')
})

test('[FIX-004] while the next picture is opened there is nothing to keep of the last one', async ({ page, request }) => {
  const [, second] = await two(page, request, 1030021, 'Text')
  await line(page, 'SOUP')
  await expect(top(page, 'Keep')).toBeEnabled()
  const go = await held(page, '**/nyxdiffusion/text/session**')
  await fix(page, second)
  await expect(top(page, 'Keep')).toBeDisabled()
  go()
  await expect(side(page).getByText('Click the text to replace on the image.')).toBeVisible()
})

test('[FIX-005] a search for text leaves the lines written', async ({ page, request }) => {
  await two(page, request, 1030031, 'Text')
  const field = await line(page, 'TEA AND CAKE')
  await page.route('**/nyxdiffusion/text/find', (route) => route.fulfill({ json: { found: [area(60, 400)] } }))
  await page.getByRole('button', { name: 'Find text' }).click()
  await expect(page.getByText(/^Possible text areas: 1/).first()).toBeAttached()
  await expect(field).toHaveValue('TEA AND CAKE')
})

test('[FIX-006] what the model blended is not covered by a plain preview; what was typed last is kept', async ({ page, request }) => {
  await two(page, request, 1030041, 'Text')
  const order: string[] = []
  await page.route('**/nyxdiffusion/text/preview', (route) => { order.push(`preview ${route.request().postDataJSON().items[0]?.text}`); return route.fulfill({ json: { version: order.length, empty: false } }) })
  await page.route('**/nyxdiffusion/text/blend', async (route) => { order.push('blend'); await new Promise((done) => setTimeout(done, 600)); await route.fulfill({ json: { version: 90, blended: true, warning: '' } }) })
  await page.route('**/nyxdiffusion/fix/keep', (route) => { order.push('keep'); return route.fulfill({ status: 500, json: { error: 'not in this test' } }) })
  const field = await line(page, 'ONE', true)
  await expect.poll(() => order).toContain('preview ONE')
  // The tool is left and opened again: the result is still the blended one.
  await field.press('Control+Enter')
  await expect(page.getByText('Blended in.')).toBeVisible()
  const count = order.length
  await tool(page, 'Crop')
  await tool(page, 'Text')
  await expect(field).toHaveValue('ONE')
  await page.waitForTimeout(500)
  expect(order.slice(count)).toEqual([])
  // Kept a moment after the last letter: with it.
  await field.fill('TWO')
  await top(page, 'Keep').click()
  await expect.poll(() => order.at(-1)).toBe('keep')
  expect(order.at(-2)).toBe('preview TWO')
})

test('[FIX-007] an answer about the subject does not undo what was done meanwhile', async ({ page, request }) => {
  await two(page, request, 1030051, 'Crop')
  let go: () => void = () => undefined
  const gone = new Promise<void>((done) => { go = done })
  await page.route('**/nyxdiffusion/frame/**', async (route) => {
    if (!route.request().url().includes('/frame/fit')) return route.continue()
    await gone
    return route.fulfill({ json: { crop: [100, 100, 200, 200] } })
  })
  await side(page).getByRole('button', { name: 'Fit the subject' }).click()
  await expect(side(page).getByText('Finding the subject…')).toBeVisible()
  const width = side(page).getByRole('spinbutton', { name: 'W', exact: true })
  await width.fill('320')
  await width.press('Enter')
  await expect(width).toHaveValue('320')
  go()
  await expect(side(page).getByText('Finding the subject…')).toHaveCount(0)
  await expect(width).toHaveValue('320')
})

for (const [name, button, address] of [
  ['Inpaint', /^Inpaint · \d+ variants?$/, '**/nyxdiffusion/fix/repaint'],
  ['img2img', /^img2img · \d+ variants?$/, '**/nyxdiffusion/fix/redraw'],
  ['Outpaint', /^Outpaint .* · \d+ variants?$/, '**/nyxdiffusion/fix/extend'],
] as const) {
  test(`[FIX-008] ${name}: pressed twice before the answer, it is asked for once`, async ({ page, request }) => {
    await two(page, request, 1030061, name)
    if (name === 'Inpaint') {
      await page.getByRole('radio', { name: 'Brush', exact: true }).click()
      await paint(page, [0.3, 0.4], [0.6, 0.4])
      await side(page).getByLabel('What should be here').fill('a flower')
    }
    if (name === 'Outpaint') {
      await side(page).getByRole('spinbutton').first().fill('128')
      await side(page).getByRole('spinbutton').first().press('Enter')
    }
    let asked = 0
    await page.route(address, async (route) => {
      asked += 1
      await new Promise((done) => setTimeout(done, 500))
      await route.continue()
    })
    await side(page).getByRole('button', { name: button }).dblclick()
    await page.waitForTimeout(300)
    expect(asked).toBe(1)
    await expect(page.getByRole('group', { name: 'Variants made' }).getByRole('button', { name: 'Variant 1' })).toBeVisible()
    await settled(request)
  })
}

test('[FIX-009] Anatomy: a draft that comes after the marks went is not shown; one lost answer does not end the wait for variants', async ({ page, request }) => {
  await two(page, request, 1030071, 'Anatomy')
  await page.getByRole('navigation', { name: 'Tools of Anatomy' }).getByRole('button', { name: 'Mask' }).click()
  const go = await held(page, /\/draft$/)
  const asked = page.waitForRequest(/\/draft$/)
  await paint(page, [0.3, 0.3], [0.5, 0.35])
  await asked
  await page.getByRole('button', { name: 'Clear all marks' }).click()
  const answer = page.waitForResponse(/\/draft$/)
  go()
  await answer
  await page.waitForTimeout(200)
  await expect(side(page).getByRole('button', { name: /^Fix · / })).toBeDisabled()
  await page.unroute(/\/draft$/)

  await paint(page, [0.3, 0.3], [0.5, 0.35])
  const run = side(page).getByRole('button', { name: /^Fix · / })
  await expect(run).toBeEnabled()
  let states = 0
  await page.route(/\/run\/state$/, (route) => ((states += 1) === 1 ? route.fulfill({ status: 500, json: { error: 'The server is busy.' } }) : route.continue()))
  await run.click()
  await expect.poll(() => states).toBeGreaterThan(1)
  await expect(run).toBeVisible()
  await settled(request)
})

test('[FIX-010] Change: Ctrl+Enter makes what the panel shows', async ({ page, request }) => {
  await two(page, request, 1030081, 'Change')
  const asked: string[] = []
  page.on('request', (call) => { if (call.method() === 'POST' && /\/fix\//.test(call.url())) asked.push(call.postData()!) })
  await side(page).getByRole('textbox').first().fill('make it snow')
  await side(page).getByRole('radio', { name: 'Clothes, pose' }).click()
  await side(page).getByRole('group', { name: 'Clothes from' }).getByRole('button').first().click()
  await side(page).getByRole('radio', { name: 'By words' }).click()
  await expect(side(page).getByLabel('What to change')).toHaveValue('make it snow')
  await page.keyboard.press('Control+Enter')
  await expect.poll(() => asked.length).toBe(1)
  expect(asked[0]).toContain('make it snow')
  await settled(request)
})
