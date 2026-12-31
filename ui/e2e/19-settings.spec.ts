import { readFileSync } from 'node:fs'

import { expect, test, type Page } from '@playwright/test'

import { current, open, results, settled, sheets, notice } from './helpers'

// The Settings page: which stations and tools of Fix are shown, in what order, and setups kept,
// handed out as files and taken in again. Each test leaves the page as it always is.
test.describe.configure({ mode: 'serial' })

// The rail: the path and the stations beside it, then the places of what is kept.
const bar = (page: Page) => page.locator('nav[aria-label="Stations"] :is([data-group="path"], [data-group="beside"])')
const sides = (page: Page) => page.locator('nav[aria-label="Stations"] [data-group="side"] button')
const usualLayout = (page: Page) => page.request.post('/nyxdiffusion/setup', { data: { setup: null } })
const openSettings = async (page: Page) => {
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await expect(page.getByRole('navigation', { name: 'Settings' })).toBeVisible()
  // Settings opens on Appearance (language and theme); the stations are a section of their own.
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Stations', exact: true }).click()
}
const row = (page: Page, id: string) => page.locator(`li[data-part="${id}"]`)

test.afterEach(async ({ page }) => {
  await usualLayout(page)
})

// A page still asking when its test ends must not fail it.
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

test('the usual layout is as it always was, a station hidden and moved, kept after a reload', async ({ page }) => {
  await usualLayout(page)
  await open(page)
  await expect(bar(page).getByRole('button')).toHaveText(['Generate', 'Fix', 'X/Y/Z plot', 'Letter', 'Video', 'Audio', '3D'])
  const before = await sides(page).allTextContents()
  expect(before.slice(0, 4)).toEqual(['Library', 'Recipes', 'Statistics', 'Catalog'])
  expect(before[before.length - 1]).toBe('Add-ons')

  await openSettings(page)
  await expect(current(page)).toHaveText('Settings')
  // Pick and Fix are always shown; the path keeps its order.
  await expect(row(page, 'pick').getByRole('switch')).toHaveCount(0)
  await expect(row(page, 'compose').getByRole('button', { name: /^Move/ })).toHaveCount(0)
  await row(page, 'compare').getByRole('switch', { name: 'Show X/Y/Z plot' }).click()
  await row(page, 'addons').getByRole('button', { name: 'Move Add-ons up' }).click()
  await expect(bar(page).getByRole('button')).toHaveText(['Generate', 'Fix', 'Letter', 'Video', 'Audio', '3D'])
  const after = await sides(page).allTextContents()
  expect(after.indexOf('Add-ons')).toBe(after.length - 2)

  await page.reload()
  await expect(bar(page).getByRole('button')).toHaveText(['Generate', 'Fix', 'Letter', 'Video', 'Audio', '3D'])
  expect(await sides(page).allTextContents()).toEqual(after)
  const kept = (await (await page.request.get('/nyxdiffusion/setup')).json()).setup
  expect(kept.places.stations.hidden).toEqual(['compare'])
  expect(kept.known).toContain('adjust')
})

test('two changes of the layout and a reload at once: both are kept', async ({ page }) => {
  // Whether the reload overtakes the requests is chance: that they outlive the page is asked of them.
  await page.addInitScript(`{
    const usual = window.fetch
    window.fetch = (url, init) => {
      if (String(url).endsWith('/setup') && init?.method === 'POST') sessionStorage.setItem('outlives', (sessionStorage.getItem('outlives') ?? '') + (init.keepalive ? 'y' : 'n'))
      return usual(url, init)
    }
  }`)
  await usualLayout(page)
  await open(page)
  await openSettings(page)
  await page.evaluate(`{
    document.querySelector('li[data-part="compare"] [role="switch"]').click()
    setTimeout(() => {
      document.querySelector('li[data-part="video"] [role="switch"]').click()
      setTimeout(() => location.reload(), 0)
    }, 0)
  }`)
  // The page that comes may ask for the layout before the second change is there: the server is asked, not that page.
  await expect.poll(async () => (await (await page.request.get('/nyxdiffusion/setup')).json()).setup?.places.stations.hidden.toSorted()).toEqual(['compare', 'video'])
  await page.waitForLoadState('networkidle')
  expect(await page.evaluate("sessionStorage.getItem('outlives')")).toBe('yy')
  await page.reload()
  await expect(bar(page).getByRole('button')).toHaveText(['Generate', 'Fix', 'Letter', 'Audio', '3D'])
})

test('two changes of the layout: a late answer to the first does not undo the second', async ({ page }) => {
  await usualLayout(page)
  await open(page)
  await openSettings(page)
  let sent = 0
  await page.route('**/nyxdiffusion/setup', async (route) => {
    const first = route.request().method() === 'POST' && ++sent === 1
    const answer = await route.fetch()
    if (first) await new Promise((done) => setTimeout(done, 600))
    await route.fulfill({ response: answer })
  })
  await row(page, 'compare').getByRole('switch', { name: 'Show X/Y/Z plot' }).click()
  await row(page, 'video').getByRole('switch', { name: 'Show Video' }).click()
  await page.waitForTimeout(900)
  await expect(bar(page).getByRole('button')).toHaveText(['Generate', 'Fix', 'Letter', 'Audio', '3D'])
})

test('a tool of Fix hidden and moved: Fix opens on the first one shown', async ({ page, request }) => {
  const answer = await request.post('/nyxdiffusion/sheet', {
    data: { request: { ...(await (await request.get('/nyxdiffusion/options')).json()).settings, prompt: 'a kettle', count: 1, cards: [], refs: [] } },
  })
  expect(answer.ok()).toBe(true)
  await settled(request)
  const id = (await sheets(request))[0].pictures[0].id
  expect((await request.post('/nyxdiffusion/mark', { data: { id, picked: true } })).ok()).toBe(true)
  await open(page)
  await openSettings(page)
  await page.getByRole('button', { name: 'Fix tools', exact: true }).click()
  await row(page, 'anatomy').getByRole('switch', { name: 'Show Anatomy' }).click()
  // A tool moves inside its group: Pixel art goes to the head of the editing tools, no further.
  for (let step = 0; step < 2; step++) await row(page, 'pixel').getByRole('button', { name: 'Move Pixel art up' }).click()
  await expect(row(page, 'pixel').getByRole('button', { name: 'Move Pixel art up' })).toBeDisabled()
  await page.locator('nav[aria-label="Stations"]').getByRole('button', { name: 'Fix', exact: true }).click()
  const tools = page.getByRole('group', { name: 'Tool of the Fix station' }).getByRole('button')
  await expect(tools).toHaveText(['Text', 'Inpaint', 'Retouch', 'Outpaint', 'img2img', 'Change', 'Relight', 'Colorize', 'Pixel art', 'Adjust', 'Crop', 'Motion', 'Puppet warp', 'LivePortrait'])
  await expect(tools.nth(0)).toHaveAttribute('aria-pressed', 'true')
})

test('a setup kept, used, handed out as a file and taken in again', async ({ page }) => {
  await usualLayout(page)
  await open(page)
  await openSettings(page)
  await row(page, 'stats').getByRole('switch', { name: 'Show Statistics' }).click()
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Layouts', exact: true }).click()
  await page.getByRole('button', { name: 'Save as a new layout' }).click()
  await page.getByLabel('Name', { exact: true }).first().fill('Quiet desk')
  await page.getByRole('button', { name: 'Save the layout' }).click()
  const card = page.locator('li[data-setup="Quiet desk"]')
  await expect(card).toBeVisible()

  await page.getByRole('button', { name: 'Restore the standard layout' }).click()
  await expect(page.getByRole('navigation', { name: 'Stations' }).getByRole('button', { name: 'Statistics', exact: true })).toBeVisible()
  await card.getByRole('button', { name: 'Use', exact: true }).click()
  await expect(page.getByRole('navigation', { name: 'Stations' }).getByRole('button', { name: 'Statistics', exact: true })).toHaveCount(0)

  const [download] = await Promise.all([page.waitForEvent('download'), card.getByRole('link', { name: 'Save as a file' }).click()])
  expect(download.suggestedFilename()).toBe('Quiet-desk.nyxd-setup.json')
  const path = await download.path()
  const file = JSON.parse(readFileSync(path, 'utf-8'))
  expect(file.kind).toBe('nyxdiffusion-setup')
  expect(file.places.stations.hidden).toEqual(['stats'])

  await card.getByRole('button', { name: 'Delete', exact: true }).click()
  await card.getByRole('button', { name: 'Delete permanently' }).click()
  await expect(card).toHaveCount(0)
  await page.locator('input[type="file"][accept=".json,application/json"]').setInputFiles(path)
  await expect(page.locator('li[data-setup="Quiet desk"]')).toBeVisible()
  await expect(notice(page)).toContainText('Imported the layout “Quiet desk”')
})

test('the request form: the usual fields in order, one hidden keeps its value and is said in use', async ({ page }) => {
  await usualLayout(page)
  await open(page)
  await results(page)
  const strip = page.getByRole('button', { name: /^Generation settings: / })
  await strip.click()
  const form = page.getByRole('region', { name: 'Generation settings' })
  const fields = form.locator('[data-field]')
  const usual = ['model', 'vae', 'asWritten', 'width', 'height', 'count', 'batch', 'transparent', 'seamless', 'steps', 'cfg', 'guidance', 'sampler', 'scheduler', 'seed', 'shift', 'prediction', 'clipSkip', 'likeness', 'sampling', 'early', 'turbo']
  expect(await fields.evaluateAll((all) => all.map((one) => one.getAttribute('data-field')))).toEqual(usual)
  await form.locator('[data-field="seamless"]').getByRole('radio', { name: 'Tile', exact: true }).click()
  await strip.click()

  await openSettings(page)
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Generation fields', exact: true }).click()
  await expect(row(page, 'model').getByRole('switch')).toHaveCount(0)
  await row(page, 'seamless').getByRole('switch', { name: 'Show Seamless tile' }).click()
  await row(page, 'seed').getByRole('button', { name: 'Move Seed (-1: random) up' }).click()
  await page.getByLabel('Numbers and lists').click()
  await page.getByRole('option', { name: 'One column' }).click()

  await results(page)
  const mark = page.getByRole('button', { name: '1 hidden setting in use' })
  await expect(mark).toBeVisible()
  await strip.click()
  await expect(form.locator('[data-field="seamless"]')).toHaveCount(0)
  expect(await fields.evaluateAll((all) => all.map((one) => one.getAttribute('data-field')))).toContain('clipSkip')
  const order = await fields.evaluateAll((all) => all.map((one) => one.getAttribute('data-field')))
  expect(order.indexOf('seed')).toBe(order.indexOf('scheduler') - 1)
  await expect(form.locator('.grid-cols-2')).toHaveCount(0)
  await strip.click()

  // The mark opens the form with the hidden fields, the value kept.
  await mark.click()
  await expect(form.locator('[data-field="seamless"]').getByRole('radio', { name: 'Tile', exact: true })).toBeChecked()
  await form.getByRole('button', { name: 'Hide the fields hidden in Settings' }).click()
  await expect(form.locator('[data-field="seamless"]')).toHaveCount(0)
  await form.getByRole('button', { name: 'Show the 1 field hidden in Settings' }).click()
  await form.locator('[data-field="seamless"]').getByRole('radio', { name: 'Off', exact: true }).click()
  await expect(mark).toHaveCount(0)
})

test('the panels of Compose and Fix: a block hidden keeps what it holds and is said in use', async ({ page, request }) => {
  await usualLayout(page)
  await open(page)
  await page.locator('nav[aria-label="Stations"]').getByRole('button', { name: 'Generate', exact: true }).click()
  const column = page.locator('aside').last()
  await column.getByLabel('Negative prompt', { exact: true }).fill('lowres')

  await openSettings(page)
  await page.getByRole('button', { name: 'Right panel of Generate', exact: true }).click()
  await expect(row(page, 'cards').getByRole('switch')).toHaveCount(0)
  await row(page, 'negative').getByRole('switch', { name: 'Show Negative prompt' }).click()
  await page.locator('nav[aria-label="Stations"]').getByRole('button', { name: 'Generate', exact: true }).click()
  await expect(column.getByLabel('Negative prompt', { exact: true })).toHaveCount(0)
  const said = column.getByRole('button', { name: '1 hidden block in use: show them' })
  await expect(said).toBeVisible()
  await said.click()
  await expect(column.getByLabel('Negative prompt', { exact: true })).toHaveValue('lowres')
  await column.getByLabel('Negative prompt', { exact: true }).fill('')
  await column.getByRole('button', { name: 'Hide optional blocks again' }).click()
  await expect(column.getByRole('button', { name: 'Show the 1 block hidden in Settings' })).toBeVisible()

  // Fix: a section of the panel of Anatomy hidden, and shown again from the panel.
  const answer = await request.post('/nyxdiffusion/sheet', {
    data: { request: { ...(await (await request.get('/nyxdiffusion/options')).json()).settings, prompt: 'a teapot', count: 1, cards: [], refs: [] } },
  })
  expect(answer.ok()).toBe(true)
  await settled(request)
  const id = (await sheets(request))[0].pictures[0].id
  expect((await request.post('/nyxdiffusion/mark', { data: { id, picked: true } })).ok()).toBe(true)
  await page.reload()
  await openSettings(page)
  await page.getByRole('button', { name: 'Anatomy panel', exact: true }).click()
  await expect(row(page, 'tool').getByRole('switch')).toHaveCount(0)
  await row(page, 'strength').getByRole('switch', { name: 'Show Strength' }).click()
  await page.locator('nav[aria-label="Stations"]').getByRole('button', { name: 'Fix', exact: true }).click()
  const panel = page.locator('aside').last()
  await expect(panel.getByRole('button', { name: 'Draft', exact: true })).toBeVisible()
  await expect(panel.getByRole('button', { name: 'Strength', exact: true })).toHaveCount(0)
  await panel.getByRole('button', { name: 'Show the 1 section hidden in Settings' }).click()
  await expect(panel.getByRole('button', { name: 'Strength', exact: true })).toBeVisible()
})

test('section 3a: Tag suggestions: where the tags come from, Danbooru fetched again with its progress, stopped', async ({ page }) => {
  const base = { phase: '', pages: 0, of: 0, tags: 0, aliases: 0, error: '', updated: null, file: 'D:/data/tags/danbooru.csv' }
  let now: Record<string, unknown> = { ...base, state: 'idle' }
  const started: unknown[] = []
  let cancels = 0
  await page.route('**/nyxdiffusion/tags/refresh', (route) => {
    if (route.request().method() === 'POST') {
      started.push(route.request().postDataJSON())
      now = { ...base, state: 'running', phase: 'tags', of: 50 }
    }
    return route.fulfill({ json: now })
  })
  await page.route('**/nyxdiffusion/tags/refresh/cancel', (route) => {
    cancels += 1
    now = { ...base, state: 'cancelled', pages: 3, of: 50, tags: 3000 }
    return route.fulfill({ json: { cancelled: true } })
  })
  await open(page)
  await openSettings(page)
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Tag suggestions' }).click()
  await expect(page.getByRole('heading', { name: 'Where the tags come from' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Danbooru’s tags' })).toBeVisible()

  await page.getByRole('combobox', { name: 'How many tags' }).click()
  await page.getByRole('option', { name: '50 000' }).click()
  await page.getByRole('button', { name: 'Fetch from Danbooru' }).click()
  await expect.poll(() => started).toEqual([{ most: 50000 }])
  await expect(page.getByRole('status')).toHaveText('Tags: page 0 of 50, 0 so far')
  now = { ...base, state: 'running', phase: 'aliases', pages: 7, of: 0, tags: 50000, aliases: 4210 }
  await expect(page.getByRole('status')).toHaveText(`Aliases: page 7, 4 210 kept`)
  await expect(page.getByRole('combobox', { name: 'How many tags' })).toBeDisabled()

  await page.getByRole('button', { name: 'Stop' }).click()
  await expect.poll(() => cancels).toBe(1)
  await expect(page.getByRole('status')).toHaveText('Stopped; the old list stays.')
  await expect(page.getByRole('button', { name: 'Fetch from Danbooru' })).toBeEnabled()

  // A failure says why and that the old list stays; a refresh that ends says what came.
  now = { ...base, state: 'failed', error: 'Danbooru answered 503.' }
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Layouts', exact: true }).click()
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Tag suggestions' }).click()
  await expect(page.getByRole('status')).toHaveText('Danbooru answered 503. The old list stays.')
  now = { ...base, state: 'done', tags: 100000, aliases: 61000, updated: 1797000000 }
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Layouts', exact: true }).click()
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Tag suggestions' }).click()
  await expect(page.getByRole('status')).toHaveText(`Done: 100 000 tags, 61 000 aliases.`)
  await expect(page.getByText(/^Last updated: /)).toBeVisible()
})

test('section 3a: Fonts: searched by name, kind and script, a family fetched', async ({ page }) => {
  const font = (id: string, family: string, category: string, subsets: string[], fetched = false) => ({
    id, family, category, subsets, weights: [400], styles: ['normal'], variable: false, license: 'OFL-1.1', fetched,
  })
  const all = [font('bangers', 'Bangers', 'display', ['latin']), font('comic-neue', 'Comic Neue', 'handwriting', ['latin', 'cyrillic']),
    font('roboto-slab', 'Roboto Slab', 'serif', ['latin', 'cyrillic'], true)]
  const asked: URLSearchParams[] = []
  const fetched: unknown[] = []
  let jobs: Record<string, unknown>[] = []
  await page.route('**/nyxdiffusion/fonts/catalog?*', (route) => {
    const query = new URL(route.request().url()).searchParams
    asked.push(query)
    const fonts = all.filter((one) => one.family.toLowerCase().includes(query.get('q') ?? '') && (!query.get('category') || one.category === query.get('category'))
      && (!query.get('subset') || one.subsets.includes(query.get('subset') ?? '')))
    return route.fulfill({ json: { fonts, total: fonts.length } })
  })
  await page.route('**/nyxdiffusion/fonts/download', (route) => {
    fetched.push(route.request().postDataJSON())
    jobs = [{ id: 'f1', state: 'running', error: '', version: null, model: 'bangers', name: 'Bangers', file: 'Bangers-Regular.ttf', kind: 'fonts',
      folder: 'D:/data/fonts/Bangers', size: null, done: 10, path: '', source: 'fonts', remote: 'Bangers-Regular.ttf' }]
    return route.fulfill({ json: { family: 'Bangers', folder: 'D:/data/fonts/Bangers', jobs } })
  })
  await page.route('**/nyxdiffusion/civitai/downloads', (route) => route.fulfill({ json: { jobs } }))
  await open(page)
  await openSettings(page)
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Fonts', exact: true }).click()
  const list = page.getByRole('list', { name: 'Fonts' })
  await expect(list.getByRole('listitem')).toHaveCount(3)
  await expect(list.getByRole('listitem', { name: 'Roboto Slab' })).toContainText('Installed')
  await expect(list.getByRole('listitem', { name: 'Comic Neue' })).toContainText('OFL-1.1·Handwriting · Latin, Cyrillic')

  await page.getByRole('group', { name: 'Kind of font' }).getByRole('button', { name: 'Display' }).click()
  await expect(list.getByRole('listitem')).toHaveCount(1)
  await page.getByRole('group', { name: 'Kind of font' }).getByRole('button', { name: 'All' }).click()
  await page.getByRole('combobox', { name: 'Script' }).click()
  await page.getByRole('option', { name: 'Cyrillic', exact: true }).click()
  await expect(list.getByRole('listitem')).toHaveCount(2)
  await page.getByRole('searchbox', { name: 'Search fonts' }).fill('comic')
  await expect(list.getByRole('listitem')).toHaveCount(1)
  expect(asked[asked.length - 1].toString()).toBe('q=comic&category=&subset=cyrillic&licence=')
  await page.getByRole('searchbox', { name: 'Search fonts' }).fill('nothing')
  await expect(page.getByText('No font matches.')).toBeVisible()

  await page.getByRole('searchbox', { name: 'Search fonts' }).fill('')
  await page.getByRole('combobox', { name: 'Script' }).click()
  await page.getByRole('option', { name: 'Any script' }).click()
  await list.getByRole('listitem', { name: 'Bangers' }).getByRole('button', { name: 'Install' }).click()
  await expect.poll(() => fetched).toEqual([{ id: 'bangers' }])
  await expect(list.getByRole('listitem', { name: 'Bangers' }).getByRole('button', { name: 'Installing…' })).toBeDisabled()
  // Once its files have come the list is read again and says so.
  all[0].fetched = true
  jobs = [{ ...jobs[0], state: 'done', path: 'D:/data/fonts/Bangers/Bangers-Regular.ttf' }]
  await expect(list.getByRole('listitem', { name: 'Bangers' })).toContainText('Installed')
})

test('[FONT-002] [FONT-003] Fonts: the licence on every font and to find by; one without its text is said and asked about', async ({ page }) => {
  await page.setViewportSize({ width: 960, height: 520 })
  const font = (id: string, family: string, license: string, more = {}) => ({ id, family, category: 'other', subsets: ['extra', 'latin'], weights: [400], styles: ['normal'], variable: false, license, fetched: false, licenceHere: false, ...more })
  const all = [font('aileron', 'Aileron', 'CC0-1.0'), font('pass', 'Pass', 'OFL-1.1 AND CC-BY-4.0'), font('old', 'Old', 'MIT', { fetched: true }), font('whole', 'Whole', 'MIT', { fetched: true, licenceHere: true })]
  const licences: string[] = []
  const fetched: unknown[] = []
  await page.route('**/nyxdiffusion/fonts/catalog?*', (route) => {
    const licence = new URL(route.request().url()).searchParams.get('licence') ?? ''
    licences.push(licence)
    const fonts = all.filter((one) => !licence || one.license === licence)
    return route.fulfill({ json: { fonts, total: fonts.length, licences: ['MIT', 'CC0-1.0', 'OFL-1.1 AND CC-BY-4.0'] } })
  })
  await page.route('**/nyxdiffusion/fonts/download', (route) => {
    const body = route.request().postDataJSON() as { id: string; unlicensed?: boolean }
    fetched.push(body)
    if (body.id === 'old') all[2].licenceHere = true
    return body.unlicensed || body.id === 'old'
      ? route.fulfill({ json: { family: '', folder: '', jobs: [] } })
      : route.fulfill({ status: 409, json: { error: "The text of this font's licence (CC0-1.0) could not be fetched, so the font was not installed.", unlicensed: true } })
  })
  await open(page)
  await openSettings(page)
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Fonts', exact: true }).click()
  const row = (name: string) => page.getByRole('list', { name: 'Fonts' }).getByRole('listitem', { name, exact: true })
  await expect(row('Aileron').getByRole('link', { name: 'CC0-1.0' })).toHaveAttribute('href', 'https://spdx.org/licenses/CC0-1.0.html')
  await expect(row('Pass').getByText('OFL-1.1 AND CC-BY-4.0')).toBeVisible()
  await expect(row('Pass').getByRole('link')).toHaveCount(0)

  await row('Aileron').getByRole('button', { name: 'Install' }).click()
  await expect(row('Aileron').getByRole('alert')).toContainText('The text of this font\'s licence (CC0-1.0) could not be fetched')
  await row('Aileron').getByRole('button', { name: 'Install without it' }).click()
  await expect.poll(() => fetched).toEqual([{ id: 'aileron' }, { id: 'aileron', unlicensed: true }])
  await expect(row('Aileron').getByRole('alert')).toHaveCount(0)

  // An installed one without the text: said, and the text alone is fetched.
  await expect(row('Whole')).not.toContainText('The text of its licence')
  await expect(row('Old')).toContainText('The text of its licence is not here.')
  await row('Old').getByRole('button', { name: 'Fetch it' }).click()
  await expect(row('Old')).not.toContainText('The text of its licence')

  await page.getByRole('combobox', { name: 'Licence' }).click()
  await page.getByRole('option', { name: 'MIT' }).click()
  await expect(page.getByRole('list', { name: 'Fonts' }).getByRole('listitem')).toHaveCount(2)
  expect(licences.at(-1)).toBe('MIT')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})
