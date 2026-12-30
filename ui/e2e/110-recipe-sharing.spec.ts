import { readFileSync } from 'node:fs'

import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'

import { goTo, open } from './helpers'
import { outOfReach } from './look'

/* A recipe opened from a file and one handed over as a file. */

const SHA = 'ab'.repeat(32)
const OTHER = 'cd'.repeat(32)

/** A picture drawn in the page, as base64. */
const drawn = (page: Page, width = 320, height = 480) =>
  page.evaluate(
    ([width, height]) => {
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const pen = canvas.getContext('2d')!
      const sky = pen.createLinearGradient(0, 0, 0, height)
      sky.addColorStop(0, '#24446b')
      sky.addColorStop(1, '#e0a070')
      pen.fillStyle = sky
      pen.fillRect(0, 0, width, height)
      pen.fillStyle = '#1b2433'
      pen.fillRect(0, height * 0.7, width, height * 0.3)
      return canvas.toDataURL('image/png').split(',')[1]
    },
    [width, height],
  )

const recipeFile = (more: object, name = 'evening.nyxd.json') => ({
  name,
  mimeType: 'application/json',
  buffer: Buffer.from(
    JSON.stringify({
      kind: 'nyxdiffusion-recipe',
      version: 2,
      name: 'Evening by the river',
      note: 'Works best upright.',
      request: { prompt: 'a river at dusk <lora:dusk_light:0.7>', model: 'riverXL', steps: 24, width: 832, height: 1216, cfg: 5, seed: 41, cards: [] },
      files: [
        { kind: 'checkpoint', name: 'riverXL', size: 6_900_000_000, sha256: SHA },
        { kind: 'lora', name: 'dusk_light', size: 220_000_000, sha256: OTHER },
      ],
      ...more,
    }),
  ),
})

const pick = (page: Page, file: ReturnType<typeof recipeFile>) => page.locator('aside input[type="file"]').setInputFiles(file)
const opened = (page: Page) => page.getByRole('dialog', { name: 'Recipe from a file' })
const kept = async (request: APIRequestContext) => (await (await request.get('/nyxdiffusion/recipes')).json()).recipes as { id: string; name: string; request: Record<string, unknown>; example?: object }[]
const clear = async (request: APIRequestContext) => {
  for (const { id } of await kept(request)) await request.post('/nyxdiffusion/recipes/delete', { data: { id } })
}
const row = (window: Locator, name: string) => window.locator('li').filter({ hasText: name })

test.beforeEach(async ({ request }) => clear(request))

test('[RECIPE-014] an opened recipe is read and nothing is kept, sent or changed until a button is pressed', async ({ page, request }) => {
  const asked: string[] = []
  page.on('request', (one) => one.method() === 'POST' && asked.push(new URL(one.url()).pathname.replace('/nyxdiffusion', '')))
  await open(page)
  await goTo(page, 'Recipes')
  await pick(page, recipeFile({}))
  const window = opened(page)
  await expect(window).toContainText('Evening by the river')
  await expect(window).toContainText('Works best upright.')
  await expect(window).toContainText('2 of 2 files are missing here')
  await expect(window).toContainText('832 × 1216')
  await expect(window).toContainText('The checkpoint stays the current one')
  await expect(window).toContainText('No example in the file')
  await page.keyboard.press('Escape')
  await expect(window).toHaveCount(0)
  expect(await kept(request)).toHaveLength(0)
  expect(asked.filter((path) => /import|find|download|use$/.test(path))).toEqual([])

  // Dropped anywhere on the page it is the same window.
  await goTo(page, 'Generate')
  const data = await page.evaluateHandle((text) => {
    const data = new DataTransfer()
    data.items.add(new File([text], 'dropped.nyxd.json', { type: 'application/json' }))
    return data
  }, recipeFile({}).buffer.toString())
  await page.locator('main').dispatchEvent('drop', { dataTransfer: data })
  await expect(opened(page)).toContainText('dropped.nyxd.json')
  expect(await kept(request)).toHaveLength(0)

  // Used: it is in the form, and in the list.
  await opened(page).getByRole('button', { name: 'Use', exact: true }).click()
  await expect(opened(page)).toHaveCount(0)
  await expect(page.locator('aside').getByLabel('Prompt', { exact: true })).toHaveValue(/a river at dusk/)
  expect((await kept(request)).map((one) => one.name)).toEqual(['Evening by the river'])
})

test('[RECIPE-015] a missing checkpoint is replaced and only the chosen parts are used, the file staying whole in the list', async ({ page, request }) => {
  await open(page)
  await page.locator('aside').getByLabel('Prompt', { exact: true }).fill('my own words')
  await goTo(page, 'Recipes')
  await pick(page, recipeFile({}))
  const window = opened(page)
  await expect(window.getByRole('combobox', { name: 'Use another instead of riverXL' })).toHaveText('Use another…')
  await window.getByRole('combobox', { name: 'Use another instead of riverXL' }).click()
  await page.getByRole('option', { name: 'fake-b' }).click()
  await expect(row(window, 'riverXL')).toContainText('fake-b is used instead')
  await expect(window).toContainText('1 of 2 files are missing here')
  await expect(window).not.toContainText('The checkpoint stays the current one')
  await row(window, 'riverXL').getByRole('button', { name: 'Undo' }).click()
  await expect(window).toContainText('2 of 2 files are missing here')
  await window.getByRole('combobox', { name: 'Use another instead of riverXL' }).click()
  await page.getByRole('option', { name: 'fake-b' }).click()
  await window.getByRole('button', { name: 'Use parts' }).click()
  const parts = page.getByRole('dialog', { name: 'Use parts' })
  await expect(parts.getByRole('button', { name: 'Use the chosen' })).toBeDisabled()
  await parts.getByRole('checkbox', { name: 'Generation settings' }).check()
  await parts.getByRole('button', { name: 'Use the chosen' }).click()
  await expect(window).toHaveCount(0)
  await expect(page.locator('aside').getByLabel('Prompt', { exact: true })).toHaveValue('my own words')
  const [one] = await kept(request)
  expect([one.request.model, one.request.prompt]).toEqual([expect.stringMatching(/^fake-b/), 'a river at dusk <lora:dusk_light:0.7>'])
})

test('[RECIPE-016] files are looked for on Civitai by a press; only what it names can be downloaded, by its hash', async ({ page }) => {
  const sent: Record<string, unknown>[] = []
  let down = true
  await page.route('**/nyxdiffusion/recipes/find', async (route) => {
    sent.push(route.request().postDataJSON())
    if (down) return route.fulfill({ status: 502, json: { error: 'Civitai did not answer.' } })
    return route.fulfill({ json: { found: { [OTHER]: { model: 7, version: 9, name: 'Dusk light', file: 11, size: 220_000_000, safe: true } } } })
  })
  await page.route('**/nyxdiffusion/civitai/download', async (route) => {
    sent.push(route.request().postDataJSON())
    await route.fulfill({ json: { id: 'd1' } })
  })
  await open(page)
  await goTo(page, 'Recipes')
  await pick(page, recipeFile({}))
  const window = opened(page)
  await window.getByRole('button', { name: 'Find 2 files on Civitai' }).click()
  await expect(window.getByRole('alert')).toContainText('Civitai did not answer.')
  down = false
  await window.getByRole('button', { name: 'Try again' }).click()
  await expect(row(window, 'riverXL')).toContainText('not on Civitai')
  await expect(row(window, 'riverXL').getByRole('link', { name: 'CivArchive' })).toHaveAttribute('href', `https://civarchive.com/sha256/${SHA}`)
  await expect(row(window, 'riverXL').getByRole('button', { name: 'Download' })).toHaveCount(0)
  await expect(row(window, 'dusk_light').getByRole('link', { name: 'Dusk light' })).toHaveAttribute('href', 'https://civitai.com/models/7?modelVersionId=9')
  await row(window, 'dusk_light').getByRole('button', { name: 'Download' }).click()
  await expect.poll(() => sent.length).toBe(3)
  expect(sent[1]).toEqual({ hashes: [SHA, OTHER] })
  expect(sent[2]).toMatchObject({ version: 9, file: 11, sha256: OTHER })
})

test('[RECIPE-017] another file of the same name is not taken for the right one, until it is told to be', async ({ page, request }) => {
  await page.route('**/nyxdiffusion/recipes/files', async (route) => {
    const body = route.request().postDataJSON()
    if (body.stop === true) return route.fulfill({ json: { files: [] } })
    const base = { size: 6_900_000_000, page: null, byName: false, unread: 0 }
    const stopped = !!body.stop
    return route.fulfill({
      json: {
        files: [
          { ...base, kind: 'checkpoint', name: 'riverXL', sha256: SHA, state: 'other' },
          { ...base, kind: 'lora', name: 'dusk_light', sha256: OTHER, ...(stopped ? { state: 'missing', unread: 2 } : { state: 'reading', done: 50, total: 200, at: 1, of: 2 }) },
        ],
      },
    })
  })
  await open(page)
  await goTo(page, 'Recipes')
  await pick(page, recipeFile({}))
  const window = opened(page)
  await expect(row(window, 'riverXL')).toContainText('you have another file under this name')
  await expect(row(window, 'dusk_light')).toContainText('comparing with files of the same size: 1 of 2')
  await expect(row(window, 'dusk_light')).toContainText('25%')
  await row(window, 'riverXL').getByRole('button', { name: 'Use it' }).click()
  await expect(row(window, 'riverXL')).toContainText('yours of the same name is used')
  const accepted = page.waitForRequest('**/nyxdiffusion/recipes/model')
  await window.getByRole('button', { name: 'Save to recipes' }).click()
  expect((await accepted).postDataJSON().accept).toEqual([{ kind: 'checkpoint', name: 'riverXL' }])
  await expect(window).toHaveCount(0)
  expect(await kept(request)).toHaveLength(1)
})

test('[RECIPE-018] a broken file and one of a newer version say so', async ({ page }) => {
  await open(page)
  await goTo(page, 'Recipes')
  await pick(page, { name: 'torn.nyxd.json', mimeType: 'application/json', buffer: Buffer.from('{"kind":"nyxdiffusion-rec') })
  await expect(opened(page).getByRole('alert')).toBeVisible()
  await expect(opened(page).getByRole('button', { name: 'Use', exact: true })).toBeDisabled()
  await expect(opened(page).getByRole('button', { name: 'Save to recipes' })).toBeDisabled()
  await page.keyboard.press('Escape')
  await pick(page, recipeFile({ version: 9, choir: { voices: 3 }, example: { data: 'bm90IGEgcGljdHVyZQ==' } }))
  await expect(opened(page)).toContainText('The file is of a newer version. Not read: choir')
  await expect(opened(page)).toContainText('The example in the file could not be read')
  await expect(opened(page).getByRole('button', { name: 'Use', exact: true })).toBeEnabled()
})

test('[RECIPE-019] a recipe is handed over with an example, a note and the parts chosen, and opens elsewhere blurred when it is 18+', async ({ page, request }) => {
  const { settings } = await (await request.get('/nyxdiffusion/options')).json()
  await request.post('/nyxdiffusion/recipes/save', { data: { name: 'River', note: '', request: { ...settings, prompt: 'a river', seed: 41, cards: [], refs: [] }, finish: null, axes: null } })
  await open(page)
  await goTo(page, 'Recipes')
  await page.getByRole('button', { name: 'More for this recipe' }).click()
  await page.getByRole('menuitem', { name: 'Hand over…' }).click()
  const window = page.getByRole('dialog', { name: 'Hand over the recipe' })
  await expect(window.getByRole('button', { name: 'Without an example' })).toHaveAttribute('aria-pressed', 'true')
  await expect(window.getByRole('checkbox', { name: 'Seed' })).toBeChecked()
  await window.locator('input[type="file"]').setInputFiles({ name: 'own.png', mimeType: 'image/png', buffer: Buffer.from(await drawn(page, 1600, 2400), 'base64') })
  await expect(window.getByRole('button', { name: 'Your own picture' })).toHaveAttribute('aria-pressed', 'true')
  await expect(window).toContainText('683 × 1024')
  await window.getByRole('checkbox', { name: 'The example is 18+' }).check()
  await window.getByLabel('Note').fill('Try it upright.')
  await window.getByRole('checkbox', { name: 'Seed' }).uncheck()
  const downloading = page.waitForEvent('download')
  await window.getByRole('button', { name: 'Save the file' }).click()
  const path = await (await downloading).path()
  const text = readFileSync(path, 'utf-8')
  const made = JSON.parse(text)
  expect([made.kind, made.name, made.note, made.request.seed, made.example.adult]).toEqual(['nyxdiffusion-recipe', 'River', 'Try it upright.', undefined, true])
  expect(text.length).toBeLessThan(400_000)
  await page.keyboard.press('Escape')
  await expect(window).toHaveCount(0)

  await clear(request)
  await page.reload()
  await pick(page, { name: 'river.nyxd.json', mimeType: 'application/json', buffer: Buffer.from(text) })
  await expect(opened(page)).toContainText('The author marked it as 18+')
  await opened(page).getByRole('button', { name: 'Show the example' }).click()
  await expect(opened(page)).not.toContainText('The author marked it as 18+')
  await opened(page).getByRole('button', { name: 'Save to recipes' }).click()
  // In the table the example stands first, still blurred, large when the row is unfolded.
  const article = page.locator('article')
  await expect(article).toContainText('from a file')
  await expect(article.getByRole('button', { name: 'The author’s example' })).toBeVisible()
  await expect(article).toContainText('The author marked it as 18+')
  // A copy keeps its example.
  await article.getByRole('button', { name: 'More for this recipe' }).click()
  await page.getByRole('menuitem', { name: 'Duplicate' }).click()
  await expect(page.locator('article')).toHaveCount(2)
  expect((await kept(request)).filter((one) => one.example)).toHaveLength(2)
})

test('[RECIPE-029] the window says which random styles do not go with the file, before it is saved', async ({ page, request }) => {
  const { settings } = await (await request.get('/nyxdiffusion/options')).json()
  const save = (name: string, prompt: string, negative = '') =>
    request.post('/nyxdiffusion/recipes/save', { data: { name, note: '', request: { ...settings, prompt, negative, seed: 41, cards: [], refs: [] }, finish: null, axes: null } })
  await save('Drawn', 'a mill, {sg:light}, {sgd:place:-Cave}', '{sg:light}')
  await open(page)
  await goTo(page, 'Recipes')
  await page.getByRole('button', { name: 'More for this recipe' }).click()
  await page.getByRole('menuitem', { name: 'Hand over…' }).click()
  const window = page.getByRole('dialog', { name: 'Hand over the recipe' })
  await expect(window.locator('[data-random]')).toHaveText('Random styles do not go along: light, place. Where no pack has these categories, nothing is drawn from them.')
  await expect(window.getByRole('button', { name: 'Save the file' })).toBeEnabled()
  // Without the prompt nothing is drawn.
  await window.getByRole('checkbox', { name: 'Prompt, negative and LoRAs' }).uncheck()
  await expect(window.locator('[data-random]')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await clear(request)
  // [RECIPE-032] The wildcard lists stay here too.
  await save('Lists', 'a mill, __sky__, __trees__')
  await page.reload()
  await page.getByRole('button', { name: 'More for this recipe' }).click()
  await page.getByRole('menuitem', { name: 'Hand over…' }).click()
  await expect(window.locator('[data-lists]')).toHaveText('Wildcard lists do not go along: __sky__, __trees__. Where there is no list of that name, the words stay as they are written.')
  await expect(window.locator('[data-random]')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await clear(request)
  await save('Plain', 'a mill {by day|at night}')
  await page.reload()
  await page.getByRole('button', { name: 'More for this recipe' }).click()
  await page.getByRole('menuitem', { name: 'Hand over…' }).click()
  await expect(window.getByRole('button', { name: 'Save the file' })).toBeEnabled()
  await expect(window.locator('[data-random]')).toHaveCount(0)
})

test('[RECIPE-022] a recipe goes without the hashes that were not read', async ({ page, request }) => {
  await request.post('/nyxdiffusion/recipes/import', { data: recipeFile({}).buffer, headers: { 'content-type': 'application/json' } })
  const asked: { save?: boolean; stop?: boolean }[] = []
  // A checkpoint that is read for ever: the file is made only by those who go without its hash.
  await page.route('**/nyxdiffusion/recipes/handout', async (route) => {
    const body = route.request().postDataJSON() as { save?: boolean; stop?: boolean }
    asked.push(body)
    const file = { kind: 'checkpoint', name: 'riverXL', size: 6_900_000_000, page: null, state: 'reading', done: 1, total: 100 }
    return route.fulfill({ json: { name: 'evening.nyxd.json', size: 900, tooLarge: false, files: [file], inputs: [], reading: true, example: null, ...(body.save && body.stop && { token: 'abc' }) } })
  })
  await page.route('**/nyxdiffusion/recipes/handout/abc', (route) => route.fulfill({ body: '{}', headers: { 'content-disposition': 'attachment; filename="evening.nyxd.json"' } }))
  await open(page)
  await goTo(page, 'Recipes')
  await page.getByRole('button', { name: 'More for this recipe' }).click()
  await page.getByRole('menuitem', { name: 'Hand over…' }).click()
  const window = page.getByRole('dialog', { name: 'Hand over the recipe' })
  await expect(window).toContainText('hash: 1%')
  await window.getByRole('button', { name: 'Go without the hashes' }).click()
  await expect(window).toContainText('no hash')
  await expect(window).not.toContainText('hash: 1%')
  // Nothing is asked again and again for what is not read.
  await page.waitForTimeout(700)
  const before = asked.length
  await page.waitForTimeout(1200)
  expect(asked.length).toBe(before)
  const downloading = page.waitForEvent('download')
  await window.getByRole('button', { name: 'Save the file' }).click()
  expect((await downloading).suggestedFilename()).toBe('evening.nyxd.json')
})

test('[RECIPE-023] a file compared after Civitai was asked is not said to be missing there: it can be asked about too', async ({ page }) => {
  let compared = false
  await page.route('**/nyxdiffusion/recipes/files', async (route) => {
    const base = { size: 220_000_000, page: null, byName: false, unread: 0, state: 'missing' }
    return route.fulfill({
      json: {
        files: [
          { ...base, kind: 'checkpoint', name: 'riverXL', sha256: SHA, ...(!compared && { state: 'reading', done: 50, total: 200, at: 1, of: 1 }) },
          { ...base, kind: 'lora', name: 'dusk_light', sha256: OTHER },
        ],
      },
    })
  })
  const sent: string[][] = []
  await page.route('**/nyxdiffusion/recipes/find', async (route) => {
    const { hashes } = route.request().postDataJSON() as { hashes: string[] }
    sent.push(hashes)
    const one = (name: string) => ({ model: 7, version: 9, name, file: 11, size: 220_000_000, safe: true })
    return route.fulfill({ json: { found: Object.fromEntries(hashes.map((hash) => [hash, one(hash === SHA ? 'River' : 'Dusk light')])) } })
  })
  await open(page)
  await goTo(page, 'Recipes')
  await pick(page, recipeFile({}))
  const window = opened(page)
  await window.getByRole('button', { name: 'Find 1 file on Civitai' }).click()
  await expect(row(window, 'dusk_light').getByRole('link', { name: 'Dusk light' })).toBeVisible()
  compared = true
  await expect(row(window, 'riverXL')).toHaveAttribute('data-file', 'missing')
  await expect(row(window, 'riverXL')).not.toContainText('not on Civitai')
  await window.getByRole('button', { name: 'Find 1 file on Civitai' }).click()
  await expect(row(window, 'riverXL').getByRole('link', { name: 'River' })).toBeVisible()
  await expect(row(window, 'dusk_light').getByRole('link', { name: 'Dusk light' })).toBeVisible()
  await expect(window.getByRole('button', { name: /on Civitai$/ })).toHaveCount(0)
  expect(sent).toEqual([[OTHER], [SHA]])
})

for (const theme of ['dark', 'light'] as const)
  test(`[RECIPE-020] both windows fit the smallest window, ${theme}`, async ({ page, request }) => {
    await page.addInitScript((theme) => localStorage.setItem('nyxdiffusion.theme', theme), theme)
    const picture = await (async () => {
      await open(page)
      return drawn(page)
    })()
    const long = 'averylongnameofacheckpointthatsomebodygaveitwithoutasinglespace_v12_pruned_fp16'
    await goTo(page, 'Recipes')
    const file = recipeFile({ name: long, request: { prompt: `${'a river at dusk, '.repeat(30)}<lora:dusk_light:0.7>`, model: long, steps: 24, cards: [] }, files: [{ kind: 'checkpoint', name: long, size: 6_900_000_000, sha256: SHA }], example: { data: picture } })
    for (const size of [{ width: 960, height: 520 }, { width: 1366, height: 768 }]) {
      await page.setViewportSize(size)
      await pick(page, file)
      const window = opened(page)
      await expect(window).toContainText('files are missing here')
      await expect(window.getByRole('img', { name: 'The author’s example' })).toBeVisible()
      expect(await window.evaluate((node) => [...node.querySelectorAll('*')].filter((one) => one.scrollWidth > one.clientWidth + 1 && getComputedStyle(one).overflowX === 'auto').length)).toBe(0)
      await expect(window.getByRole('button', { name: 'Save to recipes' })).toBeInViewport({ ratio: 1 })
      expect(await outOfReach(page)).toEqual([])
      await page.screenshot({ path: `test-results/recipes-look/open-${theme}-${size.width}.png` })
      await page.keyboard.press('Escape')
      await expect(window).toHaveCount(0)
    }
    await request.post('/nyxdiffusion/recipes/import', { data: file.buffer, headers: { 'content-type': 'application/json' } })
    await page.reload()
    for (const size of [{ width: 960, height: 520 }, { width: 1366, height: 768 }]) {
      await page.setViewportSize(size)
      await page.getByRole('button', { name: 'More for this recipe' }).click()
      await page.getByRole('menuitem', { name: 'Hand over…' }).click()
      const window = page.getByRole('dialog', { name: 'Hand over the recipe' })
      await expect(window.getByRole('region', { name: 'Model files' })).toBeAttached()
      await expect(window.getByRole('button', { name: 'Save the file' })).toBeInViewport({ ratio: 1 })
      expect(await outOfReach(page)).toEqual([])
      await page.screenshot({ path: `test-results/recipes-look/hand-${theme}-${size.width}.png` })
      await page.keyboard.press('Escape')
      await expect(window).toHaveCount(0)
      await page.screenshot({ path: `test-results/recipes-look/table-${theme}-${size.width}.png` })
    }
  })
