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
async function two(page: Page, request: APIRequestContext, seed: number, name: string, count = 2) {
  const { settings } = await (await request.get('/nyxdiffusion/options')).json()
  const { tray } = await (await request.get('/nyxdiffusion/library')).json()
  for (const entry of tray) await request.post('/nyxdiffusion/mark', { data: { id: entry.id, picked: false } })
  expect((await request.post('/nyxdiffusion/sheet', { data: { request: { ...settings, prompt: 'a stone bridge', count, width: 512, height: 768, seed, cards: [], refs: [], controls: [] } } })).ok()).toBe(true)
  await settled(request)
  const ids = (await sheets(request))[0].pictures.map((picture) => picture.id)
  for (const id of ids) expect((await request.post('/nyxdiffusion/mark', { data: { id, picked: true } })).ok()).toBe(true)
  await page.addInitScript((kept) => {
    if (sessionStorage.getItem('begun')) return
    sessionStorage.setItem('begun', '1')
    sessionStorage.setItem('nyxdiffusion.begun', '1'); localStorage.setItem('nyxdiffusion.station', JSON.stringify(kept))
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

for (const name of ['Anatomy', 'Text'] as const)
  test(`[FIX-107] ${name}: what was made on a picture is there after four others were worked on`, async ({ page, request }) => {
    test.setTimeout(120_000)
    const ids = await two(page, request, 1030021, name, 5)
    const make = async (at: number) => {
      if (name === 'Text') return void (await line(page, `LINE ${at}`))
      await page.getByRole('navigation', { name: 'Tools of Anatomy' }).getByRole('button', { name: 'Mask' }).click()
      await paint(page, [0.3, 0.3], [0.5, 0.35])
      await expect(top(page, 'Undo')).toBeEnabled()
    }
    await make(0)
    for (const at of [1, 2, 3, 4]) {
      await fix(page, ids[at])
      await expect(top(page, 'Undo')).toBeDisabled()
      await make(at)
    }
    await fix(page, ids[0])
    if (name === 'Text') await expect(side(page).getByRole('textbox').first()).toHaveValue('LINE 0')
    else await expect(page.getByRole('button', { name: 'Clear all marks' })).toBeEnabled()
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

/* An answer that comes late, a session the engine has let go of, one step back for one action. */

/** The engine no longer knows the sessions opened so far: it was started again, or others took their room. */
async function forget(page: Page, kind: 'text' | 'anatomy') {
  const known = new Set<string>()
  const note = async (route: Route) => {
    const body = route.request().postDataJSON() as { session: string }
    if (!fresh.has(body.session)) known.add(body.session)
    await route.continue(known.has(body.session) ? { postData: JSON.stringify({ ...body, session: 'gone' }) } : {})
  }
  const fresh = new Set<string>()
  await page.route(new RegExp(`/nyxdiffusion/${kind}/(?!session|settings|options|presets|models|image|font)`), note)
  await page.route(new RegExp(`/nyxdiffusion/${kind}/session`), async (route) => {
    const answer = await route.fetch()
    fresh.add((await answer.json()).session)
    await route.fulfill({ response: answer })
  })
}
/** Whether closing the program would ask first. */
const asks = (page: Page) => page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })))
const blended = (version: number, variants = 0) => ({ json: { version, blended: true, warning: '', ...(variants ? { variants, seeds: Array.from({ length: variants }, (_, index) => 7000 + index) } : {}) } })
const status = (page: Page, text: string | RegExp) => page.getByText(text).first()
const marking = (page: Page, name: string) => page.getByRole('navigation', { name: 'Tools of Anatomy' }).getByRole('button', { name, exact: true }).click()
/** A session of the anatomy tool as the engine answers it, a step on. */
const stepped = (session: string, history: number) => ({ json: { session, width: 512, height: 768, name: 'x', prompt: '', negative: '', history, version: history + 1, found: [] } })

test('[FIX-013] Text: a picture left while the model blends has the result on its return, the next one is as it was', async ({ page, request }) => {
  const [first, second] = await two(page, request, 1030101, 'Text')
  const previews: string[] = []
  await line(page, 'FIRST')
  let go: () => void = () => undefined
  const gone = new Promise<void>((done) => { go = done })
  await page.route('**/nyxdiffusion/text/blend', async (route) => { await gone; await route.fulfill(blended(90, 2)).catch(() => undefined) })
  await page.waitForTimeout(400)
  await side(page).getByRole('textbox').first().press('Control+Enter')
  await expect(status(page, 'The model is blending the letters in…')).toBeVisible()
  await fix(page, second)
  const field = await line(page, 'SECOND')
  await page.waitForTimeout(400)
  page.on('request', (call) => { if (call.url().endsWith('/text/preview')) previews.push(call.postData()!) })
  // The model works on the first picture: this one is not held up by it.
  await expect(side(page).getByRole('button', { name: /^Fit the text in/ })).toBeEnabled()
  const answer = page.waitForResponse('**/nyxdiffusion/text/blend')
  go()
  await answer
  await page.waitForTimeout(400)
  await expect(page.getByRole('img', { name: 'Variant 1' })).toHaveCount(0)
  await expect(field).toHaveValue('SECOND')
  expect(previews).toEqual([])
  await fix(page, first)
  await expect(field).toHaveValue('FIRST')
  await expect(page.getByRole('img', { name: 'Variant 2' })).toBeVisible()
  await expect(status(page, /^2 variants\./)).toBeVisible()
})

test('[FIX-014] Text left while the model blends, and opened again: the result is there', async ({ page, request }) => {
  await two(page, request, 1030111, 'Text')
  await line(page, 'LATE')
  let go: () => void = () => undefined
  const gone = new Promise<void>((done) => { go = done })
  await page.route('**/nyxdiffusion/text/blend', async (route) => { await gone; await route.fulfill(blended(90, 2)).catch(() => undefined) })
  await page.waitForTimeout(400)
  await side(page).getByRole('textbox').first().press('Control+Enter')
  await expect(status(page, 'The model is blending the letters in…')).toBeVisible()
  await tool(page, 'Crop')
  const answer = page.waitForResponse('**/nyxdiffusion/text/blend')
  go()
  await answer
  await page.waitForTimeout(200)
  await tool(page, 'Text')
  await expect(page.getByRole('img', { name: 'Variant 2' })).toBeVisible()
  await expect(side(page).getByRole('button', { name: /^Fit the text in/ })).toBeEnabled()
})

for (const [name, kind] of [['Text', 'text'], ['Anatomy', 'anatomy']] as const) {
  /** Something made in the tool, and whether it is there. */
  const make = async (page: Page) => {
    if (name === 'Text') return void (await line(page, 'STAYS'))
    await marking(page, 'Mask')
    const drawn = page.waitForResponse(/\/draft$/)
    await paint(page, [0.3, 0.3], [0.5, 0.35])
    await drawn
  }
  const there = async (page: Page) => {
    if (name === 'Text') await expect(side(page).getByRole('textbox').first()).toHaveValue('STAYS')
    else {
      await expect(top(page, 'Undo')).toBeEnabled()
      await expect(page.getByRole('button', { name: 'Clear all marks' })).toBeEnabled()
    }
  }

  test(`[FIX-015] ${name}: the engine has let go of the picture, and what was made on it is put on it again`, async ({ page, request }) => {
    const [first, second] = await two(page, request, 1030121, name)
    await make(page)
    await fix(page, second)
    await expect(top(page, 'Undo')).toBeDisabled()
    await forget(page, kind)
    await fix(page, first)
    await expect(status(page, /^The engine no longer had this picture/)).toBeVisible()
    await there(page)
  })

  test(`[FIX-016] ${name}: one request that fails on the way back loses nothing`, async ({ page, request }) => {
    const [first, second] = await two(page, request, 1030131, name)
    await make(page)
    await fix(page, second)
    await expect(top(page, 'Undo')).toBeDisabled()
    await page.route(name === 'Text' ? '**/nyxdiffusion/text/resolve' : /\/run\/state$/, (route) => route.fulfill({ status: 500, json: { error: 'The server is busy.' } }))
    await fix(page, first)
    await expect(status(page, 'The server is busy.')).toBeVisible()
    await there(page)
  })

  test(`[FIX-017] ${name}: a result gone on from is work not kept, and is asked about until it is kept`, async ({ page, request }) => {
    const [first, second] = await two(page, request, 1030141, name)
    let session = ''
    await page.route(`**/nyxdiffusion/${kind}/apply`, (route) => { session = route.request().postDataJSON().session; return route.fulfill(stepped(session, 1)) })
    if (name === 'Text') {
      await line(page, 'GONE ON')
      await page.getByRole('button', { name: 'Use as the image' }).click()
      await expect(side(page).getByText('Click the text to replace on the image.')).toBeVisible()
    } else {
      const run = { run: true, done: true, count: 1, made: 1, expected: null, error: '', variants: [{ seed: 7, tips: null, asymmetry: null }] }
      await page.route(/\/anatomy\/run(\/state)?$/, (route) => route.fulfill({ json: run }))
      await page.route('**/nyxdiffusion/anatomy/pick', (route) => route.fulfill({ json: { version: 1 } }))
      await make(page)
      await side(page).getByRole('button', { name: /^Fix · / }).click()
      await canvas(page).page().locator('button').filter({ has: page.locator('img[src*="variant-7"]') }).first().click()
      await page.getByRole('button', { name: 'Continue here' }).click()
      await expect(top(page, 'Undo')).toBeDisabled()
    }
    expect(await asks(page)).toBe(true)
    await tool(page, 'Crop')
    expect(await asks(page)).toBe(true)
    await tool(page, name)
    // Kept: nothing to ask about, also after another picture.
    await page.route('**/nyxdiffusion/fix/keep', async (route) => {
      const { tray } = await (await request.get('/nyxdiffusion/library')).json()
      await route.fulfill({ json: { tray, picture: tray[0] } })
    })
    await top(page, 'Keep').click()
    await expect.poll(() => asks(page)).toBe(false)
    await fix(page, second)
    await expect(top(page, 'Keep')).toBeDisabled()
    await fix(page, first)
    await expect(top(page, 'Keep')).toBeEnabled()
    expect(await asks(page)).toBe(false)
  })
}

test('[FIX-018] Text: with the tool open and the picture let go of, the press does what it says', async ({ page, request }) => {
  await two(page, request, 1030151, 'Text')
  await line(page, 'STAYS')
  await page.waitForTimeout(400)
  await forget(page, 'text')
  let asked = 0
  await page.route('**/nyxdiffusion/text/blend', async (route) => {
    asked += 1
    await (asked === 1 ? route.fulfill({ status: 404, json: { error: 'This image is no longer open on the server. Open it again.' } }) : route.fulfill(blended(90)))
  })
  await side(page).getByRole('textbox').first().press('Control+Enter')
  await expect(status(page, 'Blended in.')).toBeVisible()
  await expect(side(page).getByRole('textbox').first()).toHaveValue('STAYS')
  expect(asked).toBe(2)
})

test('[FIX-019] a step back or on that ends after another picture was opened is not shown on it', async ({ page, request }) => {
  const [, second] = await two(page, request, 1030161, 'Text')
  await line(page, 'SOUP')
  await expect(page.getByRole('button', { name: 'Use as the image' })).toBeEnabled()
  let go: () => void = () => undefined
  const gone = new Promise<void>((done) => { go = done })
  await page.route('**/nyxdiffusion/text/apply', async (route) => { await gone; await route.fulfill(stepped(route.request().postDataJSON().session, 1)).catch(() => undefined) })
  await page.getByRole('button', { name: 'Use as the image' }).click()
  await fix(page, second)
  const field = await line(page, 'SECOND')
  const answer = page.waitForResponse('**/nyxdiffusion/text/apply')
  go()
  await answer
  await page.waitForTimeout(300)
  await expect(field).toHaveValue('SECOND')
  await expect(top(page, 'Undo')).toBeDisabled()
})

test('[FIX-020] Text: two quick strokes of the brush are both kept', async ({ page, request }) => {
  await two(page, request, 1030171, 'Text')
  const paints: { points: number[][] }[][] = []
  await page.route('**/nyxdiffusion/text/resolve', async (route) => {
    const { items } = route.request().postDataJSON()
    if (items[0]?.recipe.paint) paints.push(items[0].recipe.paint)
    await new Promise((done) => setTimeout(done, 500))
    await route.fulfill({ json: { selections: items.map(() => area(60, 100)) } })
  })
  await line(page, 'SOUP')
  await page.getByRole('radio', { name: 'Brush' }).click()
  await paint(page, [0.2, 0.3], [0.4, 0.3])
  await paint(page, [0.2, 0.4], [0.4, 0.4])
  await expect(side(page).getByRole('button', { name: /Strokes\s*2/ })).toBeVisible()
  expect(paints.at(-1)).toHaveLength(2)
})

test('[FIX-021] Text: a long stroke goes to the engine whole', async ({ page, request }) => {
  await two(page, request, 1030181, 'Text')
  let stroke: number[][] = []
  await page.route('**/nyxdiffusion/text/resolve', async (route) => {
    const { items } = route.request().postDataJSON()
    stroke = items[0]?.recipe.paint?.[0].points ?? stroke
    await route.fulfill({ json: { selections: items.map(() => area(60, 100)) } })
  })
  await line(page, 'SOUP')
  await page.getByRole('radio', { name: 'Brush' }).click()
  const box = (await canvas(page).locator('img').first().boundingBox())!
  await page.mouse.move(box.x + 20, box.y + 40)
  await page.mouse.down()
  for (let row = 0; row < 5; row += 1) await page.mouse.move(box.x + (row % 2 ? 20 : box.width - 20), box.y + 60 + row * 40, { steps: 160 })
  await page.mouse.up()
  await expect.poll(() => stroke.length).toBeGreaterThan(5)
  expect(stroke.length).toBeLessThanOrEqual(400)
  const scale = 512 / box.width
  expect(Math.abs(stroke.at(-1)![1] - (60 + 4 * 40) * scale)).toBeLessThan(3)
  // The turns are where they were drawn.
  expect(Math.max(...stroke.map(([x]) => x))).toBeGreaterThan(512 - 24 * scale)
})

test('[FIX-022] Text: lines joined and split again have each its own text and strokes', async ({ page, request }) => {
  await two(page, request, 1030191, 'Text')
  await page.route('**/nyxdiffusion/text/preview', (route) => route.fulfill({ json: { version: 1, empty: false, count: 1 } }))
  await page.route('**/nyxdiffusion/text/resolve', (route) => {
    const { items } = route.request().postDataJSON()
    return route.fulfill({ json: { selections: items.map((_: unknown, index: number) => area(60, 100 + index * 150)) } })
  })
  let picked = 0
  await page.route('**/nyxdiffusion/text/pick', (route) => { picked += 1; return route.fulfill({ json: { recipe: { at: [140, picked * 150] }, selection: area(60, picked * 150 - 50), reading: '' } }) })
  await page.getByRole('radio', { name: 'Add a line' }).click()
  for (const y of [0.17, 0.37, 0.56]) { await paint(page, [0.25, y], [0.25, y]); await expect(side(page).locator('ol').getByRole('textbox')).toHaveCount(picked) }
  const fields = side(page).locator('ol').getByRole('textbox')
  await fields.nth(0).fill('ONE')
  await fields.nth(2).fill('THREE')
  await page.getByRole('radio', { name: 'Brush' }).click()
  await paint(page, [0.2, 0.7], [0.4, 0.7])
  await expect(side(page).getByRole('button', { name: /Strokes\s*1/ })).toBeVisible()
  await side(page).getByRole('button', { name: 'Join' }).click()
  await expect(fields).toHaveCount(1)
  await expect(fields.first()).toHaveValue('ONE\nTHREE')
  await side(page).getByRole('button', { name: /^Split/ }).click()
  await expect(fields).toHaveCount(3)
  expect(await fields.evaluateAll((all) => all.map((field) => (field as HTMLTextAreaElement).value))).toEqual(['ONE', '', 'THREE'])
  await expect(side(page).getByRole('button', { name: /Strokes\s*1/ })).toHaveCount(1)
})

test('[FIX-023] Anatomy: one drag of a slider is one step back', async ({ page, request }) => {
  await two(page, request, 1030201, 'Anatomy')
  await marking(page, 'Mask')
  await paint(page, [0.3, 0.3], [0.5, 0.35])
  await marking(page, '3D model')
  await paint(page, [0.4, 0.6], [0.4, 0.4])
  const spread = side(page).getByRole('slider', { name: 'Turn (yaw)', exact: true })
  const thumb = (await spread.boundingBox())!
  await page.mouse.move(thumb.x + thumb.width / 2, thumb.y + thumb.height / 2)
  await page.mouse.down()
  await page.mouse.move(thumb.x + 70, thumb.y + thumb.height / 2, { steps: 20 })
  await page.mouse.up()
  await expect(spread).not.toHaveAttribute('aria-valuenow', '0')
  await top(page, 'Undo').click()
  await expect(spread).toHaveAttribute('aria-valuenow', '0')
  await top(page, 'Undo').click()
  await expect(spread).toHaveCount(0)
  await top(page, 'Undo').click()
  await expect(top(page, 'Undo')).toBeDisabled()
})

test('[FIX-024] Anatomy: Escape and letters in an open list are the list\'s', async ({ page, request }) => {
  await two(page, request, 1030211, 'Anatomy')
  await marking(page, '3D model')
  await paint(page, [0.4, 0.6], [0.4, 0.4])
  const list = side(page).getByRole('combobox').first()
  await list.click()
  await expect(page.getByRole('listbox')).toBeVisible()
  await page.keyboard.press('m')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('listbox')).toHaveCount(0)
  await expect(page.getByRole('navigation', { name: 'Tools of Anatomy' })).toBeVisible()
  await expect(side(page).locator('[data-tool-in-hand]')).toContainText('3D model')
})

test('[FIX-025] Anatomy: a colour chosen stays with its picture, and is of no other', async ({ page, request }) => {
  const [first, second] = await two(page, request, 1030221, 'Anatomy')
  const chosen = () => side(page).getByRole('button', { name: 'Sample instead' })
  const bone = async () => { await marking(page, 'Bones'); await paint(page, [0.4, 0.6], [0.4, 0.4]) }
  await bone()
  if (!(await side(page).locator('input[type=color]').count())) await side(page).getByRole('button', { name: /^Draft/ }).first().click()
  await side(page).locator('input[type=color]').fill('#336699')
  await expect(chosen()).toBeVisible()
  await fix(page, second)
  await expect(top(page, 'Undo')).toBeDisabled()
  await expect(chosen()).toHaveCount(0)
  await bone()
  await goTo(page, 'Library')
  await fix(page, first)
  await side(page).getByRole('button', { name: /^Draft/ }).first().click()
  await expect(chosen()).toBeVisible()
})

test('[FIX-032] Anatomy: Undo image brings back the marks of the picture gone on from, with their own Undo', async ({ page, request }) => {
  const [first, second] = await two(page, request, 1030231, 'Anatomy')
  const run = { run: true, done: true, count: 1, made: 1, expected: null, error: '', variants: [{ seed: 7, tips: null, asymmetry: null }] }
  await page.route(/\/anatomy\/run(\/state)?$/, (route) => route.fulfill({ json: run }))
  await page.route('**/nyxdiffusion/anatomy/pick', (route) => route.fulfill({ json: { version: 1 } }))
  for (const [step, history] of [['apply', 1], ['undo', 0]] as const)
    await page.route(`**/nyxdiffusion/anatomy/${step}`, (route) => route.fulfill(stepped(route.request().postDataJSON().session, history)))
  const bones = side(page).locator('[data-tool-in-hand]')
  const bone = (x: number) => paint(page, [x, 0.6], [x, 0.4])
  const drawn = () => canvas(page).locator('svg line, svg polyline, svg path').count()
  await marking(page, 'Bones')
  await expect(bones).toContainText('Bones')
  const none = await drawn()
  await bone(0.3)
  const one = await drawn()
  await bone(0.6)
  const both = await drawn()
  expect(none < one && one < both).toBe(true)
  await side(page).getByRole('button', { name: /^Fix · / }).click()
  await canvas(page).page().locator('button').filter({ has: page.locator('img[src*="variant-7"]') }).first().click()
  await page.getByRole('button', { name: 'Continue here' }).click()
  await expect(top(page, 'Undo')).toBeDisabled()
  await expect.poll(drawn).toBe(none)
  // Also after another picture.
  await fix(page, second)
  await fix(page, first)
  await side(page).getByRole('button', { name: 'Undo image' }).click()
  await expect.poll(drawn).toBeGreaterThanOrEqual(both)
  await expect(top(page, 'Undo')).toBeEnabled()
  await top(page, 'Undo').click()
  await expect(top(page, 'Undo')).toBeEnabled()
  await top(page, 'Undo').click()
  await expect(top(page, 'Undo')).toBeDisabled()
  await expect.poll(drawn).toBe(none)
})

test('[FIX-076] Anatomy: Undo image brings back the prompt of the spot, and what was drawn before with another checkpoint is still named', async ({ page, request }) => {
  await two(page, request, 1030251, 'Anatomy')
  const run = { run: true, done: true, count: 1, made: 1, expected: null, error: '', variants: [{ seed: 7, tips: null, asymmetry: null }] }
  await page.route(/\/anatomy\/run(\/state)?$/, (route) => route.fulfill({ json: run }))
  await page.route('**/nyxdiffusion/anatomy/pick', (route) => route.fulfill({ json: { version: 1 } }))
  for (const [step, history] of [['apply', 1], ['undo', 0]] as const)
    await page.route(`**/nyxdiffusion/anatomy/${step}`, (route) => route.fulfill(stepped(route.request().postDataJSON().session, history)))
  const kept: { model?: string }[] = []
  await page.route('**/nyxdiffusion/fix/keep', async (route) => {
    kept.push(route.request().postDataJSON())
    const { tray } = await (await request.get('/nyxdiffusion/library')).json()
    await route.fulfill({ json: { tray, picture: tray[0] } })
  })
  const words = side(page).getByPlaceholder('e.g. an open hand, five fingers')
  const checkpoint = side(page).getByRole('combobox', { name: 'Checkpoint for this repair' })
  const goOn = async () => {
    await marking(page, 'Bones')
    await paint(page, [0.4, 0.6], [0.4, 0.4])
    await words.fill('a closed fist')
    await side(page).getByRole('button', { name: /^Fix · / }).click()
    await canvas(page).page().locator('button').filter({ has: page.locator('img[src*="variant-7"]') }).first().click()
    await page.getByRole('button', { name: 'Continue here' }).click()
    await expect(top(page, 'Undo')).toBeDisabled()
  }
  await side(page).getByRole('button', { name: 'Model pass', exact: true }).click()
  await checkpoint.click()
  await page.getByRole('option', { name: 'fake-b' }).click()
  await goOn()
  await expect(words).toHaveValue('')
  await side(page).getByRole('button', { name: 'Undo image' }).click()
  await expect(words).toHaveValue('a closed fist')
  // With the other one, then with the picture's own: the version says the other one.
  await goOn()
  await checkpoint.click()
  await page.getByRole('option', { name: /^The picture’s own/ }).click()
  await goOn()
  await top(page, 'Keep').click()
  await expect.poll(() => kept.length).toBe(1)
  expect(kept[0].model).toMatch(/^fake-b/)
})

test('[FIX-077] Anatomy: Strength says that a value is not the usual one, and puts all back at one press', async ({ page, request }) => {
  await two(page, request, 1030261, 'Anatomy')
  const reset = side(page).getByRole('button', { name: 'Reset', exact: true })
  await expect(reset).toHaveCount(0)
  await side(page).getByRole('button', { name: 'Strength', exact: true }).click()
  const erased = side(page).getByRole('slider', { name: 'Erased place' })
  const usual = await erased.getAttribute('aria-valuenow')
  await erased.focus()
  await page.keyboard.press('End')
  await expect(side(page).getByText('not the usual values')).toBeVisible()
  await side(page).getByRole('button', { name: 'Strength', exact: true }).click() // said with the part shut too
  await reset.click()
  await expect(reset).toHaveCount(0)
  await side(page).getByRole('button', { name: 'Strength', exact: true }).click()
  await expect(erased).toHaveAttribute('aria-valuenow', usual!)
})

test('[FIX-033] Text: a step back from “Use as the image” brings back the lines written before it', async ({ page, request }) => {
  await two(page, request, 1030241, 'Text')
  for (const [step, history] of [['apply', 1], ['undo', 0]] as const)
    await page.route(`**/nyxdiffusion/text/${step}`, (route) => route.fulfill(stepped(route.request().postDataJSON().session, history)))
  await page.route('**/nyxdiffusion/text/resolve', (route) => route.fulfill({ json: { selections: (route.request().postDataJSON().items as unknown[]).map(() => area(60, 100)) } }))
  await line(page, 'WAS HERE')
  await page.getByRole('button', { name: 'Use as the image' }).click()
  await expect(side(page).getByText('Click the text to replace on the image.')).toBeVisible()
  await expect(side(page).getByRole('textbox')).toHaveCount(0)
  await top(page, 'Undo').click()
  await expect(side(page).getByRole('textbox').first()).toHaveValue('WAS HERE')
  await expect(top(page, 'Undo')).toBeDisabled()
})

const shownVariants = (page: Page) => page.getByRole('group', { name: 'Variants made' })
/** How many pictures of the variants' strip are really there. */
const seen = (page: Page) => shownVariants(page).locator('img').evaluateAll((all) => all.filter((one) => (one as HTMLImageElement).complete && (one as HTMLImageElement).naturalWidth > 0).length)

test('[FIX-035] variants of Inpaint are there to be kept after img2img made its own', async ({ page, request }) => {
  await two(page, request, 1030301, 'Inpaint')
  await page.getByRole('radio', { name: 'Brush', exact: true }).click()
  await paint(page, [0.3, 0.4], [0.6, 0.4])
  await side(page).getByLabel('What should be here').fill('a flower')
  await side(page).getByRole('button', { name: /^Inpaint · \d+ variants?$/ }).click()
  await expect(top(page, 'Keep')).toBeEnabled()
  await settled(request)
  await tool(page, 'img2img')
  await side(page).getByRole('textbox').first().fill('a dog')
  await side(page).getByRole('button', { name: /^img2img · \d+ variants?$/ }).click()
  await expect(top(page, 'Keep')).toBeEnabled()
  await settled(request)

  await tool(page, 'Inpaint')
  const ids = await shownVariants(page).locator('img').evaluateAll((all) => all.map((one) => (one as HTMLImageElement).src))
  for (const address of ids) expect((await request.get(address)).status()).toBe(200)
  await expect.poll(() => seen(page)).toBe(ids.length)
  await top(page, 'Keep').click()
  await expect(page.getByText('Kept: the repainted picture stands in the tray')).toBeVisible()
  await expect(page.getByText('That variant is no longer there')).toHaveCount(0)
})

test('[FIX-034] after Keep img2img starts from the words the picture was drawn with; Keep pressed twice keeps once', async ({ page, request }) => {
  await two(page, request, 1030311, 'img2img')
  const field = side(page).getByRole('textbox').first()
  await expect(field).toHaveValue('a stone bridge')
  await field.fill('a lighthouse')
  await side(page).getByRole('button', { name: /^img2img · \d+ variants?$/ }).click()
  await expect(top(page, 'Keep')).toBeEnabled()
  await settled(request)
  let kept = 0
  await page.route('**/nyxdiffusion/fix/promote', async (route) => {
    kept += 1
    await new Promise((done) => setTimeout(done, 400))
    await route.continue()
  })
  await top(page, 'Keep').dblclick()
  await expect(page.getByText('Kept: the redrawn picture stands in the tray')).toBeVisible()
  await expect(field).toHaveValue('a lighthouse')
  await page.waitForTimeout(500)
  await expect(page.getByText('That variant is no longer there')).toHaveCount(0)
  expect(kept).toBe(1)
})

test('[FIX-036] Outpaint: Ctrl+Enter while it draws asks for nothing more', async ({ page, request }) => {
  await two(page, request, 1030321, 'Outpaint')
  const left = side(page).getByRole('spinbutton').first()
  await left.fill('128')
  await left.press('Enter')
  let asked = 0
  await page.route(/\/nyxdiffusion\/jobs(\?|$)/, async (route) => {
    const answer = await route.fetch()
    const body = (await answer.json()) as { jobs: { kind: string; state: string }[] }
    for (const job of body.jobs) if (job.kind === 'extend' && asked) job.state = 'running'
    await route.fulfill({ json: body })
  })
  await page.route('**/nyxdiffusion/fix/extend', async (route) => {
    asked += 1
    const answer = await route.fetch()
    const body = (await answer.json()) as { job: { state: string } }
    body.job.state = 'running'
    await route.fulfill({ json: body })
  })
  await page.mouse.click(700, 5)
  await page.keyboard.press('Control+Enter')
  await expect.poll(() => asked).toBe(1)
  await expect(side(page).getByRole('button', { name: 'Cancel', exact: true })).toBeVisible() // it draws
  await page.waitForTimeout(400)
  await page.keyboard.press('Control+Enter')
  await page.waitForTimeout(400)
  expect(asked).toBe(1)
  await settled(request)
})

/** The model asked for four variants in a tool of Fix. */
async function asked(page: Page, name: 'img2img' | 'Change' | 'Relight') {
  if (name === 'Relight') await side(page).getByRole('button', { name: 'Sunset' }).click()
  else await side(page).getByRole('textbox').first().fill(name === 'Change' ? 'make it winter' : 'a stone bridge in the snow')
  await side(page).getByRole('spinbutton', { name: 'Variants' }).fill('4')
  await side(page).getByRole('button', { name: name === 'Relight' ? /^Apply light\b.*4/ : new RegExp(`^${name}\\b.*4`) }).click()
  await expect(side(page).getByRole('button', { name: 'Cancel', exact: true })).toBeVisible()
}
for (const [at, name] of (['img2img', 'Change', 'Relight'] as const).entries()) {
  test(`[FIX-054] ${name} left while its variants are made: leaving the page asks, also once they are there`, async ({ page, request }) => {
    await two(page, request, 1030201 + at * 10, name)
    expect(await asks(page)).toBe(false)
    await asked(page, name)
    await goTo(page, 'Settings')
    expect(await asks(page)).toBe(true)
    await settled(request)
    await page.waitForTimeout(1500) // the page has heard of the end
    expect(await asks(page)).toBe(true)
    await goTo(page, 'Fix')
    await expect(page.getByRole('button', { name: 'Variant 4' })).toBeVisible()
    await expect(top(page, 'Keep')).toBeEnabled()
    await top(page, 'Keep').click()
    await expect.poll(() => asks(page)).toBe(false)
  })

  test(`[FIX-056] ${name} left, and its job cancelled before the first variant: leaving the page asks nothing`, async ({ page, request }) => {
    await two(page, request, 1030251 + at * 10, name)
    // Another batch is before it: it waits, and nothing of it is made.
    const { settings } = await (await request.get('/nyxdiffusion/options')).json()
    const before = await request.post('/nyxdiffusion/sheet', { data: { request: { ...settings, prompt: 'a long wall', count: 40, cards: [], refs: [], controls: [] } } })
    expect(before.ok()).toBe(true)
    await asked(page, name)
    await goTo(page, 'Settings')
    expect(await asks(page)).toBe(true)
    const { jobs } = (await (await request.get('/nyxdiffusion/jobs')).json()) as { jobs: { id: string; kind: string; state: string; pictures: string[] }[] }
    const mine = jobs.filter((job) => job.kind === (name === 'img2img' ? 'redraw' : 'instruct') && job.state === 'waiting')
    expect(mine.map((job) => job.pictures.length)).toEqual([0])
    expect((await request.post('/nyxdiffusion/jobs/cancel', { data: { job: mine[0].id } })).ok()).toBe(true)
    await request.post('/nyxdiffusion/jobs/cancel', { data: { job: (await before.json()).job.id } })
    await settled(request)
    await expect.poll(() => asks(page)).toBe(false)
  })
}

type Waiting = { id: string; kind: string; state: string; pictures: string[] }
for (const [at, name] of (['img2img', 'Change', 'Relight'] as const).entries()) {
  test(`[FIX-059] ${name}: the variants of before are shown again when the next job is taken out of the queue`, async ({ page, request }) => {
    await two(page, request, 1030301 + at * 10, name)
    await asked(page, name)
    await settled(request)
    const variant = (number: number) => page.getByRole('button', { name: `Variant ${number}`, exact: true })
    await expect(variant(4)).toBeVisible()
    const { settings } = await (await request.get('/nyxdiffusion/options')).json()
    const before = await request.post('/nyxdiffusion/sheet', { data: { request: { ...settings, prompt: 'a long wall', count: 40, cards: [], refs: [], controls: [] } } })
    expect(before.ok()).toBe(true)
    await asked(page, name)
    await expect(variant(1)).toHaveCount(0) // places for the new ones
    const { jobs } = (await (await request.get('/nyxdiffusion/jobs')).json()) as { jobs: Waiting[] }
    const mine = jobs.filter((job) => job.kind === (name === 'img2img' ? 'redraw' : 'instruct') && job.state === 'waiting')
    expect(mine).toHaveLength(1)
    // Left meanwhile: what of before is there is still something to ask about.
    await goTo(page, 'Settings')
    expect((await request.post('/nyxdiffusion/jobs/cancel', { data: { job: mine[0].id } })).ok()).toBe(true)
    await request.post('/nyxdiffusion/jobs/cancel', { data: { job: (await before.json()).job.id } })
    await settled(request)
    await page.waitForTimeout(1500) // the page has heard of it
    expect(await asks(page)).toBe(true)
    await goTo(page, 'Fix')
    await expect(variant(4)).toBeVisible()
    await variant(2).click()
    expect(await variant(2).locator('img').evaluate((image: HTMLImageElement) => image.decode().then(() => image.naturalWidth))).toBeGreaterThan(0)
    await top(page, 'Keep').click()
    await expect.poll(() => asks(page)).toBe(false)
    await expect(variant(1)).toHaveCount(0)
  })
}

test('[FIX-059] Inpaint: a press the server refuses, and a job that fails, leave the variants of before on the page', async ({ page, request }) => {
  await two(page, request, 1030341, 'Inpaint')
  await page.getByRole('radio', { name: 'Brush', exact: true }).click()
  await paint(page, [0.3, 0.4], [0.6, 0.4])
  await side(page).getByLabel('What should be here').fill('a red kite')
  await side(page).getByRole('spinbutton', { name: 'Variants' }).fill('2')
  const go = side(page).getByRole('button', { name: /^Inpaint\b.*2/ })
  const variant = (number: number) => page.getByRole('button', { name: `Variant ${number}`, exact: true })
  await go.click()
  await settled(request)
  await expect(variant(2)).toBeVisible()
  await page.route('**/nyxdiffusion/fix/repaint', (route) => route.fulfill({ status: 400, json: { error: 'not in this test' } }))
  await go.click()
  await expect(page.getByRole('alert').filter({ hasText: 'not in this test' })).toBeVisible()
  await expect(variant(2)).toBeVisible()
  // One that failed before its first picture.
  const failed = 'f'.repeat(32)
  await page.unroute('**/nyxdiffusion/fix/repaint')
  await page.route('**/nyxdiffusion/fix/repaint', (route) => route.fulfill({ json: { job: { id: failed, kind: 'repaint', state: 'failed', total: 2, done: 0, progress: 0, error: 'no memory', pictures: [], sheet: '', notes: {} } } }))
  await page.route('**/nyxdiffusion/jobs', async (route) => {
    const answer = await route.fetch()
    const body = await answer.json()
    await route.fulfill({ json: { ...body, jobs: [...body.jobs, { id: failed, kind: 'repaint', state: 'failed', total: 2, done: 0, progress: 0, error: 'no memory', pictures: [], sheet: '', notes: {} }] } })
  })
  await go.click()
  await expect(variant(2)).toBeVisible()
  await variant(2).click()
  await expect(top(page, 'Keep')).toBeEnabled()
})

for (const [at, name] of (['Inpaint', 'Outpaint'] as const).entries()) {
  test(`[FIX-062] ${name}: the steps of Undo and Redo go on after another station and another tool`, async ({ page, request }) => {
    await two(page, request, 1030501 + at * 10, name)
    const first = side(page).getByRole('spinbutton').first()
    if (name === 'Inpaint') {
      await page.getByRole('radio', { name: 'Brush', exact: true }).click()
      await paint(page, [0.3, 0.4], [0.6, 0.4])
    } else {
      await first.fill('128')
      await first.press('Enter')
    }
    const done = name === 'Inpaint' ? () => expect(mask(page)).toBeVisible() : () => expect(first).toHaveValue('128')
    const undone = name === 'Inpaint' ? () => expect(mask(page)).toHaveCount(0) : () => expect(first).not.toHaveValue('128')
    await done()
    await goTo(page, 'X/Y/Z plot')
    await goTo(page, 'Fix')
    await done()
    await expect(top(page, 'Undo')).toBeEnabled()
    await top(page, 'Undo').click()
    await undone()
    await tool(page, 'Adjust')
    await tool(page, name)
    await undone()
    await expect(top(page, 'Redo')).toBeEnabled()
    await top(page, 'Redo').click()
    await done()
  })
  test(`[FIX-063] ${name}: what the variants were made of is taken back by Undo, and leaving still asks about them`, async ({ page, request }) => {
    await two(page, request, 1030401 + at * 10, name)
    if (name === 'Inpaint') {
      await page.getByRole('radio', { name: 'Brush', exact: true }).click()
      await paint(page, [0.3, 0.4], [0.6, 0.4])
      await side(page).getByLabel('What should be here').fill('a red kite')
    } else {
      await side(page).getByRole('spinbutton').first().fill('128')
      await side(page).getByRole('spinbutton').first().press('Enter')
    }
    await side(page).getByRole('spinbutton', { name: 'Variants' }).fill('2')
    await side(page).getByRole('button', { name: new RegExp(`^${name}\\b.*2`) }).click()
    await settled(request)
    const strip = page.getByRole('group', { name: 'Variants made' })
    await expect(strip.getByRole('button', { name: 'Variant 2' })).toBeVisible()
    await strip.getByRole('button', { name: 'Picture' }).click()
    const undo = top(page, 'Undo')
    while (await undo.isEnabled()) await undo.click()
    await expect(strip.getByRole('button', { name: 'Picture' })).toHaveAttribute('aria-pressed', 'true')
    expect(await asks(page)).toBe(true)
    await goTo(page, 'Settings')
    expect(await asks(page)).toBe(true)
    await goTo(page, 'Fix')
    await strip.getByRole('button', { name: 'Variant 2' }).click()
    await top(page, 'Keep').click()
    await expect.poll(() => asks(page)).toBe(false)
  })
}
