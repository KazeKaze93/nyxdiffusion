import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test, type Page, type Route } from '@playwright/test'

import { goTo, makeSheet, open, settled } from './helpers'

// Every search of the page: words in any order, by the wrong keyboard layout too; a slow or a failed
// answer never spoils what is shown.
const prompt = (page: Page) => page.locator('aside').getByLabel('Prompt', { exact: true })
const offered = (page: Page) => page.getByRole('listbox', { name: 'Tags to put in' }).getByRole('option')
const list = (page: Page, tags: [string, number, number, string][]) => page.route('**/nyxdiffusion/tags/list', (route) => route.fulfill({ json: { tags, sources: [], folder: '' } }))

test('[UI-044] the lists that are searched on the page: any order, a comma, the other layout', async ({ page }) => {
  await open(page)
  await goTo(page, 'Settings')
  const nav = page.getByRole('navigation', { name: 'Settings' })
  const find = nav.getByRole('searchbox', { name: 'Search settings' })
  const found = nav.getByRole('list', { name: 'Found settings' }).getByRole('button', { name: /^Start screen/ })
  for (const words of ['start screen', 'screen  start', 'screen, start', 'ыскуут ыефке']) {
    await find.fill(words)
    await expect(found, words).toBeVisible()
  }
  await find.fill('models')
  await nav.getByRole('button', { name: /Optional models/ }).first().click()
  const models = page.getByRole('main').getByRole('searchbox', { name: 'Find a model or a tool' })
  const shown = page.getByRole('main').locator('section h3')
  await expect(shown.first()).toBeVisible()
  const all = await shown.count()
  await models.fill('  ')
  await expect(shown).toHaveCount(all)
  await models.fill('zzz')
  await expect(shown).toHaveCount(0)
})

test('[UI-045] a filter with a search in it: Enter takes the first found, and it opens whole again', async ({ page, request }) => {
  await makeSheet(request, 'a filtered lamp', 1)
  await page.route('**/nyxdiffusion/library/search', async (route) => {
    const answer = await route.fetch()
    const json = await answer.json()
    json.choices.models = Array.from({ length: 12 }, (_, index) => ({ ...json.choices.models[0], name: index === 7 ? 'harbour_light XL.safetensors' : `other ${index}.safetensors` }))
    await route.fulfill({ response: answer, json })
  })
  await page.setViewportSize({ width: 1500, height: 900 })
  await open(page)
  await goTo(page, 'Library')
  const button = page.getByRole('search', { name: 'Search the library' }).getByRole('button', { name: /^Checkpoint: / })
  const options = page.getByRole('listbox', { name: 'Checkpoint' }).getByRole('option')
  await button.click()
  await expect(options).toHaveCount(13)
  await page.getByLabel('Find in Checkpoint').fill('xl light')
  await expect(options).toHaveCount(1)
  await page.keyboard.press('Escape')
  await button.click()
  await expect(options).toHaveCount(13)
  await page.getByLabel('Find in Checkpoint').fill('xl light')
  await page.keyboard.press('Enter')
  await expect(button).toHaveAccessibleName(/harbour_light XL/)
})

test('[UI-046] the library: a next part that fails leaves the pictures shown, a search that fails can be asked again', async ({ page, request }) => {
  await makeSheet(request, 'a patient heron', 3)
  let broken = false
  let away = true // the parts after the first
  await page.route('**/nyxdiffusion/library/search', async (route: Route) => {
    const { offset, ...asked } = route.request().postDataJSON()
    if (broken || (offset && away)) return route.fulfill({ status: 500, json: { error: 'The disk is away.' } })
    const json = await (await request.post('/nyxdiffusion/library/search', { data: asked })).json()
    // A picture made meanwhile moves the parts: the next one begins with the last of this one.
    await route.fulfill({ json: { ...json, total: 3, pictures: offset ? json.pictures.slice(1, 3) : json.pictures.slice(0, 2) } })
  })
  await open(page)
  await goTo(page, 'Library')
  const field = page.getByRole('search', { name: 'Search the library' }).getByRole('textbox', { name: 'Prompt' })
  const tiles = page.locator('[data-found]')
  await field.fill('patient heron')
  // The next part is asked for by itself; one that failed waits for a press.
  await expect(page.getByText('The disk is away.')).toBeVisible()
  await expect(tiles).toHaveCount(2)
  away = false
  await page.locator('[data-more]').getByRole('button', { name: 'Try again' }).click()
  await expect(tiles).toHaveCount(3)
  broken = true
  await field.fill('heron')
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible()
  broken = false
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(tiles).toHaveCount(3)
})

test('[UI-047] Hugging Face: any link of a repository opens it; half a typed name opens nothing', async ({ page }) => {
  const asked: string[] = []
  const models = ['maker/look', 'maker/look-two'].map((id) => ({ id, downloads: 1, likes: 1, pipeline: 'text-to-image', tags: [], gated: false, updated: '' }))
  await page.route('**/nyxdiffusion/hf/search?*', (route) => {
    const q = new URL(route.request().url()).searchParams.get('q') ?? ''
    asked.push(q)
    return route.fulfill({ json: { models: models.filter((one) => one.id.includes(q)), next: null } })
  })
  await page.route('**/nyxdiffusion/hf/model?*', (route) =>
    route.fulfill({ json: { id: new URL(route.request().url()).searchParams.get('id'), rev: 'a'.repeat(40), gated: false, pipeline: 'text-to-image', tags: [], license: '', downloads: 1, likes: 1, token: false, files: [] } }),
  )
  await open(page)
  await goTo(page, 'Catalog')
  await page.getByRole('tab', { name: 'Hugging Face' }).click()
  const field = page.getByRole('searchbox', { name: 'Search Hugging Face' })
  const side = page.getByRole('complementary', { name: 'The model on Hugging Face' })
  const link = side.getByRole('link', { name: 'On Hugging Face' })
  await field.fill('maker/lo')
  await expect.poll(() => asked[asked.length - 1]).toBe('maker/lo')
  await page.waitForTimeout(300)
  await expect(side).toHaveCount(0)
  await field.fill('maker/look')
  await expect(link).toHaveAttribute('href', 'https://huggingface.co/maker/look')
  await field.fill('https://huggingface.co/maker/look-two/blob/main/a.safetensors')
  await expect(link).toHaveAttribute('href', 'https://huggingface.co/maker/look-two')
  expect(asked[asked.length - 1]).toBe('maker/look-two')
  await field.fill('https://huggingface.co/datasets/maker/pictures')
  await expect.poll(() => asked[asked.length - 1]).toContain('datasets')
  await expect(link).toHaveAttribute('href', 'https://huggingface.co/maker/look-two')
})

test('[UI-048] Civitai: a next part that comes late stays out of another search', async ({ page }) => {
  const item = (id: number, name: string) => ({ id, name, type: 'LORA', kind: 'loras', nsfw: false, creator: 'maker', tags: [], baseModel: 'Illustrious', picture: '', stats: {}, latest: id })
  let late: (() => void) | null = null
  await page.route('**/nyxdiffusion/civitai/key', (route) => route.fulfill({ json: { set: false, from: '', end: '' } }))
  await page.route('**/nyxdiffusion/civitai/search?*', async (route) => {
    const given = new URL(route.request().url()).searchParams
    if (given.get('cursor')) {
      await new Promise<void>((done) => (late = done))
      return route.fulfill({ json: { items: [item(2, 'Late one')], next: null } })
    }
    return route.fulfill({ json: given.get('query') ? { items: [item(3, 'Other')], next: null } : { items: [item(1, 'First')], next: 'c1' } })
  })
  await open(page)
  await goTo(page, 'Catalog')
  await page.getByRole('tab', { name: 'Civitai' }).click()
  await expect.poll(() => !!late).toBe(true)
  await page.getByRole('searchbox', { name: 'Search Civitai' }).fill('other')
  const tiles = page.locator('[data-item]')
  await expect(page.locator('[data-item="3"]')).toBeVisible()
  late!()
  await page.waitForTimeout(400)
  await expect(tiles).toHaveCount(1)
})

test('[STYLE-025] styles: the next part asked for twice comes once, and a trouble that is over is not said any more', async ({ page }) => {
  let broken = false
  await page.route('**/nyxdiffusion/cards/find?*', async (route) => {
    const given = new URL(route.request().url()).searchParams
    if (given.get('favourites')) return route.fallback()
    if (broken) return route.fulfill({ status: 500, json: { error: 'The packs are away.' } })
    const offset = Number(given.get('offset'))
    if (offset) await new Promise((done) => setTimeout(done, 400))
    const cards = Array.from({ length: offset ? 5 : 200 }, (_, index) => ({ source: 'many.csv', name: `MANY_${offset + index}`, title: `Many ${offset + index}`, category: 'MANY', description: '', prompt: 'x', negative: '', picture: '', favourite: false }))
    return route.fulfill({ json: { total: 205, offset, cards, groups: [{ source: '', category: 'MANY', count: 205, without: 205, packs: [{ source: 'many.csv', count: 205 }] }] } })
  })
  await open(page)
  await goTo(page, 'Generate')
  // The end of the list comes in sight, goes and comes back while the next part is on its way.
  const cells = page.locator('main [data-cell]')
  await expect.poll(() => cells.count()).toBeGreaterThanOrEqual(200)
  await page.locator('main [data-more]').scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => undefined)
  await expect(page.locator('main [data-more]')).toHaveCount(0)
  await expect(page.locator('main [data-cell]')).toHaveCount(205)
  broken = true
  await page.getByLabel('Find a style').fill('some')
  const said = page.getByRole('alert').filter({ hasText: 'The packs are away.' })
  await expect(said).toBeVisible()
  broken = false
  await page.getByLabel('Find a style').fill('someone')
  await expect(said).toHaveCount(0)
})

test('[UI-055] a list resting far above its end does not say it is loading', async ({ page }) => {
  await page.route('**/nyxdiffusion/cards/find?*', async (route) => {
    const given = new URL(route.request().url()).searchParams
    if (given.get('favourites')) return route.fallback()
    const offset = Number(given.get('offset'))
    if (offset) await new Promise((done) => setTimeout(done, 1500))
    const cards = Array.from({ length: 200 }, (_, index) => ({ source: 'many.csv', name: `MANY_${offset + index}`, title: `Many ${offset + index}`, category: 'MANY', description: '', prompt: 'x', negative: '', picture: '', favourite: false }))
    return route.fulfill({ json: { total: 2000, offset, cards, groups: [{ source: '', category: 'MANY', count: 2000, without: 2000, packs: [{ source: 'many.csv', count: 2000 }] }] } })
  })
  await open(page)
  await goTo(page, 'Generate')
  const end = page.locator('main [data-more]')
  await expect(end).toHaveCount(1)
  await expect(end).toHaveText('')
  await end.scrollIntoViewIfNeeded()
  await expect(end.getByRole('status')).toHaveText('Loading more…')
  await expect(page.locator('main [data-cell]')).toHaveCount(400)
  await expect(end).toHaveText('')
})

test('[UI-049] tag suggestions: the tag typed whole is first, a long list scrolls, the caret moved away closes it', async ({ page, request }) => {
  await settled(request)
  await list(page, [...Array.from({ length: 24 }, (_, index): [string, number, number, string] => [`hat_${String.fromCharCode(97 + index)}`, 0, 900 - index, '']), ['hat', 0, 5, '']])
  await page.addInitScript(() => localStorage.setItem('nyxdiffusion.tags', JSON.stringify({ most: 20 })))
  await open(page)
  await goTo(page, 'Generate')
  await prompt(page).fill('')
  await prompt(page).pressSequentially('hat')
  await expect(offered(page).first()).toHaveText(/^hat\d/)
  await page.keyboard.press('ArrowUp')
  await expect(offered(page).last()).toHaveAttribute('aria-selected', 'true')
  await expect(offered(page).last()).toBeInViewport({ ratio: 0.9 })
  await page.keyboard.press('ArrowLeft')
  await expect(offered(page)).toHaveCount(0)
})

test('[UI-050] tag suggestions: tags do not wait for the styles; a style is looked for by its name alone', async ({ page }) => {
  await list(page, [['coat_hanger', 0, 900, '']])
  let let_go: (() => void) | null = null
  const asked: (string | null)[] = []
  await page.route('**/nyxdiffusion/cards/find?*', async (route) => {
    const given = new URL(route.request().url()).searchParams
    if (given.get('q') !== 'coat') return route.fallback()
    asked.push(given.get('named'))
    await new Promise<void>((done) => (let_go = done))
    return route.fallback()
  })
  await open(page)
  await goTo(page, 'Generate')
  await prompt(page).fill('')
  await prompt(page).pressSequentially('coat')
  await expect(offered(page)).toHaveText([/^coat hanger/])
  await expect.poll(() => !!let_go).toBe(true)
  let_go!()
  await expect(offered(page)).toHaveText([/^coat hanger/, /^Red Coat/])
  expect(asked).toEqual(['1'])
  await prompt(page).fill('')
})

test('[UI-051] every search field has its glass, and a cross that clears it and leaves the caret there', async ({ page }) => {
  // All of them are the one SearchField: no other field of the page is of the kind.
  const src = join(dirname(fileURLToPath(import.meta.url)), '..', 'src')
  const own = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.tsx') && /type="search"/.test(readFileSync(join(src, file), 'utf8')))
  expect(own.map((file) => file.replaceAll('\\', '/'))).toEqual(['components/ui/search.tsx'])

  await page.route('**/nyxdiffusion/hf/search?*', (route) => route.fulfill({ json: { models: [], next: null } }))
  await page.route('**/nyxdiffusion/civitai/search?*', (route) => route.fulfill({ json: { items: [], next: null } }))
  await page.route('**/nyxdiffusion/fonts/catalog?*', (route) => route.fulfill({ json: { fonts: [], total: 0 } }))
  await page.setViewportSize({ width: 1500, height: 900 })
  await open(page)
  const holds = async (name: string) => {
    const field = page.locator('input').and(page.getByLabel(name, { exact: true })).first()
    const place = field.locator('xpath=..')
    const cross = place.getByRole('button', { name: 'Clear search' })
    await expect(place.locator('svg.lucide-search'), name).toBeVisible()
    await expect(cross).toHaveCount(0)
    await field.fill('zz')
    await cross.click()
    await expect(field).toHaveValue('')
    await expect(field).toBeFocused()
    await expect(cross).toHaveCount(0)
  }
  await goTo(page, 'Generate')
  await holds('Find a style')
  await page.keyboard.press('Control+KeyK')
  await holds('Station, tool, action or setting')
  await page.keyboard.press('Escape')
  await goTo(page, 'Library')
  await holds('Prompt')
  await goTo(page, 'Settings')
  await holds('Search settings')
  const nav = page.getByRole('navigation', { name: 'Settings' })
  await nav.getByRole('button', { name: 'Optional models', exact: true }).click()
  await holds('Find a model or a tool')
  await nav.getByRole('button', { name: 'Fonts', exact: true }).click()
  await holds('Search fonts')
  await goTo(page, 'Catalog')
  await page.getByRole('tab', { name: 'Hugging Face' }).click()
  await holds('Search Hugging Face')
  await page.getByRole('tab', { name: 'Civitai' }).click()
  await holds('Search Civitai')
})

test('[UI-120] a tag with a backslash is found by it and put in escaped, so that the picture gets it whole', async ({ page }) => {
  await list(page, [['\\m/', 0, 5000, ''], ['smile_(expression)', 0, 100, '']])
  await open(page)
  await prompt(page).fill('')
  await prompt(page).pressSequentially('\\m')
  await expect(offered(page)).toHaveCount(1)
  await page.keyboard.press('Enter')
  await expect(prompt(page)).toHaveValue('\\\\m/, ')
  await prompt(page).pressSequentially('smile')
  await expect(offered(page)).toHaveCount(1)
  await page.keyboard.press('Enter')
  await expect(prompt(page)).toHaveValue('\\\\m/, smile \\(expression\\), ')
})

test('[MODEL-110] Hugging Face: what was looked for, found and opened is there again after another station', async ({ page }) => {
  let searches = 0
  await page.route('**/nyxdiffusion/hf/search?*', (route) => {
    searches += 1
    return route.fulfill({ json: { models: Array.from({ length: 40 }, (_, at) => ({ id: `maker/look-${at}`, downloads: 1, likes: 1, pipeline: 'text-to-image', tags: [], gated: false, updated: '' })), next: null } })
  })
  await page.route('**/nyxdiffusion/hf/model?*', (route) =>
    route.fulfill({ json: { id: new URL(route.request().url()).searchParams.get('id'), rev: 'a'.repeat(40), gated: false, pipeline: 'text-to-image', tags: [], license: '', downloads: 1, likes: 1, token: false, files: [] } }),
  )
  await open(page)
  await goTo(page, 'Catalog')
  await page.getByRole('tab', { name: 'Hugging Face' }).click()
  const field = page.getByRole('searchbox', { name: 'Search Hugging Face' })
  const format = page.getByRole('button', { name: /^Format: / })
  await field.fill('look')
  await format.click()
  await page.getByRole('option', { name: 'GGUF', exact: true }).click()
  const last = page.getByRole('option', { name: 'look-39' })
  await last.click()
  const link = page.getByRole('complementary', { name: 'The model on Hugging Face' }).getByRole('link', { name: 'On Hugging Face' })
  await expect(link).toHaveAttribute('href', 'https://huggingface.co/maker/look-39')
  await page.waitForTimeout(600) // the words are asked for a moment after the last key
  const asked = searches
  const box = page.getByRole('region', { name: 'Results' })
  const top = await box.evaluate((one) => one.scrollTop)
  expect(top).toBeGreaterThan(100)
  await goTo(page, 'Generate')
  await goTo(page, 'Catalog')
  await expect(field).toHaveValue('look')
  await expect(format).toHaveAccessibleName(/GGUF/)
  await expect(link).toHaveAttribute('href', 'https://huggingface.co/maker/look-39')
  expect(await box.evaluate((one) => one.scrollTop)).toBe(top)
  await page.waitForTimeout(600)
  expect(searches).toBe(asked)
  // One closed stays closed, a link that opened it or not.
  await field.fill('https://huggingface.co/maker/look-two')
  await expect(link).toHaveAttribute('href', 'https://huggingface.co/maker/look-two')
  await page.waitForTimeout(300)
  await page.getByRole('complementary', { name: 'The model on Hugging Face' }).getByRole('button').first().click()
  await expect(link).toHaveCount(0)
  await goTo(page, 'Generate')
  await goTo(page, 'Catalog')
  await expect(field).toHaveValue('https://huggingface.co/maker/look-two')
  await expect(link).toHaveCount(0)
})

test('[MODEL-128] Civitai: what was looked for, found and opened is there again after another station', async ({ page }) => {
  let searches = 0
  const item = (id: number) => ({ id, name: `Look ${id}`, type: 'LORA', kind: 'loras', nsfw: false, creator: 'maker', tags: [], baseModel: 'Illustrious', picture: '', stats: {}, latest: id })
  await page.route('**/nyxdiffusion/civitai/key', (route) => route.fulfill({ json: { set: false, from: '', end: '' } }))
  await page.route('**/nyxdiffusion/civitai/model*', (route) => route.fulfill({ status: 404, json: { error: 'No such model.' } }))
  await page.route('**/nyxdiffusion/civitai/search?*', (route) => {
    searches += 1
    return route.fulfill({ json: { items: Array.from({ length: 60 }, (_, at) => item(at + 1)), next: null } })
  })
  await open(page)
  await goTo(page, 'Catalog')
  await page.getByRole('tab', { name: 'Civitai' }).click()
  const field = page.getByRole('searchbox', { name: 'Search Civitai' })
  await field.fill('look')
  await page.waitForTimeout(600) // the words are asked for a moment after the last key
  const last = page.locator('[data-item="60"]')
  await last.click()
  const beside = page.getByRole('complementary', { name: 'The model on Civitai' })
  await expect(beside).toBeVisible()
  const box = page.getByRole('region', { name: 'Results' })
  const top = await box.evaluate((one) => one.scrollTop)
  expect(top).toBeGreaterThan(100)
  const asked = searches
  await goTo(page, 'Generate')
  await goTo(page, 'Catalog')
  await expect(field).toHaveValue('look')
  await expect(beside).toBeVisible()
  await expect(last).toBeVisible()
  expect(await box.evaluate((one) => one.scrollTop)).toBe(top)
  await page.waitForTimeout(600)
  expect(searches).toBe(asked)
  await beside.getByRole('button', { name: 'Close the model' }).click()
  await goTo(page, 'Generate')
  await goTo(page, 'Catalog')
  await expect(field).toHaveValue('look')
  await expect(beside).toHaveCount(0)
})

test('[MODEL-110] Hugging Face: going back to the words before while the next search is on its way does not leave it searching', async ({ page }) => {
  await page.route('**/nyxdiffusion/hf/search?*', async (route) => {
    const q = new URL(route.request().url()).searchParams.get('q') ?? ''
    if (q === 'slow') await new Promise((done) => setTimeout(done, 4000))
    await route.fulfill({ json: { models: [{ id: `maker/${q || 'first'}`, downloads: 1, likes: 1, pipeline: 'text-to-image', tags: [], gated: false, updated: '' }], next: null } }).catch(() => undefined)
  })
  await page.route('**/nyxdiffusion/hf/model?*', (route) => route.fulfill({ status: 404, json: { error: 'No such model.' } }))
  await open(page)
  await goTo(page, 'Catalog')
  await page.getByRole('tab', { name: 'Hugging Face' }).click()
  const field = page.getByRole('searchbox', { name: 'Search Hugging Face' })
  const found = page.getByRole('listbox', { name: 'Models on Hugging Face' })
  await expect(found.getByRole('option')).toHaveCount(1)
  await field.fill('slow')
  await expect(found).toHaveAttribute('aria-busy', 'true')
  await field.fill('')
  await expect(found).toHaveAttribute('aria-busy', 'false', { timeout: 2000 })
  await expect(found.getByRole('option', { name: 'first' })).toBeVisible()
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})
