import { expect, test, type Page } from '@playwright/test'

import { goTo, makeSheet, open, settled, sheets } from './helpers'

// The user's words of 26.12: filters by family, the tag that pushed the text of a card, the
// model chosen from the top bar, and what the family of a checkpoint is for.
const packs = (page: Page) => page.getByRole('navigation', { name: /./ }).filter({ has: page.getByText(/^(LoRAs?|Checkpoints|Чекпоинты|检查点.*|.*模型)$/) }).first()
const card = (page: Page) => page.locator('main [data-model-file]')
const LONG = 'a_very_long_name_of_a_model_that_has_no_place_to_break_and_goes_on_and_on_v12_final_fp16'

type Entry = { kind: string; name: string; file: string; folder: string; base: string; line: string; picture: boolean; description: string; use?: unknown; mine: Record<string, unknown> }
/** Models of several families in the answers of the shelf: `rows` are name, base, line. */
async function families(page: Page, kind: string, rows: [string, string, string][], picture = false) {
  await page.route(`**/nyxdiffusion/models?kind=${kind}*`, async (route) => {
    const answer = await route.fetch()
    const body = (await answer.json()) as { models: Entry[] }
    const like = body.models[0]
    if (like) body.models = [...body.models.slice(0, 1).map((one) => ({ ...one, picture })), ...rows.map(([name, base, line]) => ({ ...like, name, base, line, picture, description: '', file: `${name}.safetensors`, folder: '', mine: {} }))]
    await route.fulfill({ response: answer, json: body })
  })
}
const MANY: [string, string, string][] = [['one_anima', 'Anima', ''], ['two_flux', 'FLUX.2', ''], ['three_noob', 'SDXL', 'NoobAI'], ['four_pony', 'SDXL', 'Pony'], ['five_unknown', '', ''], ['six_anima', 'Anima', '']]

test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

for (const [kind, name] of [['checkpoints', 'Checkpoints'], ['loras', 'LoRAs'], ['embeddings', 'Embeddings']] as const)
  test(`[MODEL-010] ${kind} are filtered by family, several at once, and by the line of SDXL; one press takes a filter off`, async ({ page }) => {
    await families(page, kind, MANY)
    await open(page)
    await packs(page).getByRole('button', { name: new RegExp(`^${name}`) }).click()
    await expect(card(page).first()).toBeVisible()
    const all = await page.evaluate((kind) => fetch(`/nyxdiffusion/models?kind=${kind}`).then((answer) => answer.json()).then((body) => body.models.length), kind)
    const menu = page.getByRole('button', { name: 'Model family: Any' })
    await menu.click()
    const rows = page.getByRole('group', { name: 'Model family' }).getByRole('checkbox')
    // With how many of each, the one that says nothing last.
    await expect(rows.filter({ hasText: 'Anima' })).toHaveText('Anima2')
    await expect(rows.last()).toContainText('not stated')
    await rows.filter({ hasText: 'Anima' }).click()
    await expect(card(page)).toHaveCount(2)
    await rows.filter({ hasText: 'FLUX.2' }).click()
    await expect(card(page)).toHaveCount(3)
    await page.keyboard.press('Escape')
    await expect(page.getByRole('button', { name: 'Model family: Anima, FLUX.2' })).toBeVisible()
    await expect(page.getByText(`3 of ${all}`, { exact: true }).or(page.getByText(`3 of ${all} ·`))).toBeVisible()
    // Of these none is SDXL: no line to choose by.
    await expect(page.getByRole('button', { name: /^SDXL family/ })).toHaveCount(0)
    await page.getByRole('button', { name: 'Clear the filter Model family' }).click()

    await page.getByRole('button', { name: 'SDXL family: Any' }).click()
    await page.getByRole('group', { name: 'SDXL family' }).getByRole('checkbox', { name: /^Pony/ }).click()
    await expect(card(page)).toHaveCount(1)
    await expect(card(page)).toHaveAttribute('data-model-file', 'four_pony.safetensors')
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'Clear the filter SDXL family' }).click()

    // By family instead of by folder.
    await page.getByRole('combobox', { name: 'Sort' }).click()
    await page.getByRole('option', { name: 'By model family' }).click()
    await expect(page.locator('main h3').first()).toContainText('Anima')
    if (kind === 'checkpoints') await expect(page.locator('main h3').last()).toContainText('Family not stated')
  })

test('[MODEL-011] an empty answer names the filter that gave it, and takes it off', async ({ page }) => {
  await families(page, 'checkpoints', MANY)
  await open(page)
  await packs(page).getByRole('button', { name: /^Checkpoints/ }).click()
  await page.getByRole('button', { name: 'Model family: Any' }).click()
  await page.getByRole('group', { name: 'Model family' }).getByRole('checkbox', { name: /^Anima/ }).click()
  await page.keyboard.press('Escape')
  await page.unrouteAll({ behavior: 'ignoreErrors' })
  await families(page, 'checkpoints', [['three_noob', 'SDXL', 'NoobAI']])
  await page.getByRole('searchbox', { name: 'Find Checkpoints' }).fill('fake')
  await expect(page.getByText('No Checkpoints match the filter Anima.')).toBeVisible()
  await page.getByRole('button', { name: 'Clear the filters' }).click()
  await expect(card(page).first()).toBeVisible()
})

for (const language of ['en', 'ru', 'zh-CN'])
  for (const kind of ['checkpoints', 'loras'] as const)
    test(`[MODEL-012] the tag “in use” moves nothing on a card of ${kind}, ${language}`, async ({ page }) => {
      await page.setViewportSize({ width: 960, height: 600 })
      const { options } = { options: await (await page.request.get('/nyxdiffusion/options')).json() }
      const used = kind === 'checkpoints' ? options.model.replace(/^.*[\\/]/, '').replace(/\.safetensors.*$/, '') : LONG
      await families(page, kind, kind === 'checkpoints' ? [['other_model', 'SDXL', '']] : [[LONG, '', ''], [`${LONG}2`, '', '']])
      await page.addInitScript((language) => localStorage.setItem('nyxdiffusion.language', language), language)
      await page.goto('/nyxdiffusion/ui')
      await page.locator('nav button').filter({ hasText: kind === 'loras' ? /LoRA/ : /Checkpoints|Чекпоинты|Checkpoint|大模型|检查点|模型/ }).first().click()
      const tag = card(page).locator('[data-in-use]')
      if (kind === 'loras') {
        await expect(tag).toHaveCount(0)
        const own = page.locator(`[data-model-file="${used}.safetensors"]`)
        const before = await own.boundingBox()
        await own.click()
        const beside = page.locator('aside').filter({ has: page.getByRole('heading', { name: used }) }).first()
        await beside.locator('button:has(svg.lucide-plus)').last().click() // `Use it`, in any language
        await beside.locator('h2 ~ button').last().click()
        await expect(tag).toHaveCount(1)
        expect((await own.boundingBox())!.height).toBe(before!.height)
      }
      await expect(tag).toHaveCount(1)
      const places = await card(page).evaluateAll((all) =>
        all.map((one) => {
          const [name, line] = one.querySelectorAll('[title]:not([role="checkbox"])')
          const box = one.getBoundingClientRect()
          const tag = one.querySelector('[data-in-use]')?.getBoundingClientRect()
          return { name: name.getBoundingClientRect().left - box.left, line: line.getBoundingClientRect().left - box.left, top: line.getBoundingClientRect().top - box.top, tag: tag ? tag.right <= box.right && tag.width > 20 && tag.height < 24 : true }
        }),
      )
      expect(places.length).toBeGreaterThan(1)
      for (const place of places) expect(place).toEqual({ ...places[0], tag: true })
    })

test('[MODEL-013] the pill in the top bar is a plain list of the models; a press chooses one, everywhere at once', async ({ page }) => {
  await open(page)
  const pill = page.locator('header').getByRole('combobox', { name: 'Model' })
  const { model, models } = await (await page.request.get('/nyxdiffusion/options')).json()
  await expect(pill).toContainText(model)
  await expect(pill.locator('[data-loaded]')).toHaveCount(1)
  await pill.click()
  await expect(page.getByRole('option')).toHaveText(models.map((one: string) => (one === model ? `${one}loaded` : one)))
  await expect(page.getByRole('listbox').getByRole('textbox')).toHaveCount(0)
  const other = models.find((one: string) => one !== model)
  await page.getByRole('option', { name: other, exact: true }).click()
  await expect(page.getByRole('listbox')).toHaveCount(0)
  await expect(pill).toContainText(other)
  await expect(pill.locator('[data-loaded]')).toHaveCount(0)
  // One state: the generation's own field says the same.
  await page.locator('aside').getByRole('button', { name: /^(Generation settings|Settings)/ }).first().click()
  await expect(page.getByRole('combobox', { name: 'Model', exact: true }).last()).toContainText(other)
  await page.keyboard.press('Escape')

  // Video, Audio and 3D: their own models.
  for (const [station, key] of [['Video', 'video'], ['Audio', 'audio'], ['3D', 'mesh']] as const) {
    const options = await (await page.request.get('/nyxdiffusion/options')).json()
    if ((options[key]?.models.length ?? 0) < 2) continue
    await goTo(page, station)
    await pill.click()
    const names = await page.getByRole('option').allTextContents()
    expect(names.length).toBeGreaterThan(0)
    expect(names.some((one) => models.includes(one))).toBe(false)
    await page.getByRole('option').last().click()
    await expect(pill).toContainText(names[names.length - 1])
    await expect(page.locator('main, aside').getByRole('combobox', { name: 'Model', exact: true }).first()).toContainText(names[names.length - 1])
  }
})

test('[MODEL-014] the family of an SDXL checkpoint says what it is for, and that “not set” matters', async ({ page }) => {
  await families(page, 'checkpoints', [['plain_sdxl', 'SDXL', ''], ['an_anima', 'Anima', '']])
  await open(page)
  await packs(page).getByRole('button', { name: /^Checkpoints/ }).click()
  await page.locator('[data-model-file="plain_sdxl.safetensors"]').click()
  await expect(page.locator('[data-family-why]')).toHaveText('Not set: LoRAs of every family are offered. Only SDXL models have one.')
  await page.locator('[data-model-file="an_anima.safetensors"]').click()
  await expect(page.locator('[data-family-why]')).toHaveCount(0)
})

test('[MODEL-015] [MODEL-229] Library and Statistics are filtered by the family of the checkpoint', async ({ page, request }) => {
  await makeSheet(request, 'a kettle of one family', 2)
  const kettles = (await sheets(request))[0].pictures.map((one) => one.id)
  // A batch of a checkpoint of another family.
  const { settings, models } = (await (await request.get('/nyxdiffusion/options')).json()) as { settings: Record<string, unknown>; models: string[] }
  const foreign = models.find((one) => /fake-b/.test(one))!
  expect((await request.post('/nyxdiffusion/sheet', { data: { request: { ...settings, model: foreign, prompt: 'a lamp of the other family', count: 1, cards: [], refs: [], controls: [], regions: null } } })).ok()).toBe(true)
  await settled(request)
  const [lamp] = (await sheets(request))[0].pictures.map((one) => one.id)
  await page.route('**/nyxdiffusion/models?kind=checkpoints*', async (route) => {
    const answer = await route.fetch()
    const body = (await answer.json()) as { models: Entry[] }
    // The checkpoint the picture was made with is of one family, another one has a picture too.
    body.models = body.models.map((one) => ({ ...one, base: /fake-a/.test(one.file) ? 'Anima' : 'SDXL' }))
    await route.fulfill({ response: answer, json: body })
  })
  const add = async (at: string, change: (body: Record<string, never>) => void) =>
    page.route(at, async (route) => {
      const answer = await route.fetch()
      const body = await answer.json()
      change(body)
      await route.fulfill({ response: answer, json: body })
    })
  const other = { name: 'gone_from_disk.safetensors', count: 3 }
  // The checkpoints with pictures, as the server names them: those of the family are what is asked for.
  const offered: Record<'library' | 'stats', string[]> = { library: [], stats: [] }
  // [MODEL-229] A picture of A1111 names its checkpoint without the ending: it is of the family too.
  const plain = (models: { name: string; count: number }[]) => models.some((one) => one.name === 'fake-a') || models.push({ name: 'fake-a', count: 1 })
  const ofFamily = (at: keyof typeof offered) => offered[at].filter((name) => /fake-a/.test(name)).sort()
  await add('**/nyxdiffusion/library/search', (body: any) => {
    if (!body.choices) return
    plain(body.choices.models)
    offered.library = body.choices.models.map((one: { name: string }) => one.name)
    body.choices.models.push(other)
  })
  await add('**/nyxdiffusion/stats*', (body: any) => {
    plain(body.all.models)
    offered.stats = body.all.models.map((one: { name: string }) => one.name)
    body.all.models.push(other)
  })
  await open(page)
  await goTo(page, 'Library')
  const field = page.getByRole('search', { name: 'Search the library' })
  const asked = page.waitForRequest((one) => one.url().endsWith('/library/search') && !!one.postDataJSON().models)
  await field.getByRole('button', { name: 'Model family: Any' }).click()
  await page.getByRole('option', { name: /^Anima/ }).click()
  expect(ofFamily('library').length).toBeGreaterThan(0)
  expect(offered.library.some((name) => /fake-b/.test(name))).toBe(true)
  expect([...(await asked).postDataJSON().models].sort()).toEqual(ofFamily('library'))
  // Its own pictures are found, those of the other family are not.
  await expect(page.locator(`[data-found="${lamp}"]`)).toHaveCount(0)
  for (const id of kettles) await expect(page.locator(`[data-found="${id}"]`)).toHaveCount(1)
  // The checkpoints offered are those of the family.
  await field.getByRole('button', { name: 'Checkpoint: Any' }).click()
  await expect(page.getByRole('option', { name: /gone_from_disk/ })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Clear the filter Model family' }).first().click()
  // A checkpoint that is gone from the disk tells no family.
  await field.getByRole('button', { name: 'Model family: Any' }).click()
  await expect(page.locator(`[data-found="${kettles[0]}"]`)).toBeVisible()
  await page.getByRole('option', { name: /^not stated/ }).click()
  // Others may be there: a watched folder of another file has pictures of a checkpoint that is not on the disk.
  for (const id of kettles) await expect(page.locator(`[data-found="${id}"]`)).toHaveCount(0)

  await goTo(page, 'Statistics')
  const counted = page.waitForRequest((one) => /\/stats\?.*models=/.test(one.url()))
  await page.getByRole('group', { name: 'What is counted' }).getByRole('button', { name: /^Model family/ }).click()
  await page.getByRole('option', { name: /^Anima/ }).click()
  const sent = new URL((await counted).url()).searchParams.get('models')!.split('\n')
  expect(ofFamily('stats').length).toBeGreaterThan(0)
  expect(offered.stats.some((name) => /fake-b/.test(name))).toBe(true)
  expect(sent.sort()).toEqual(ofFamily('stats'))
})

test('[MODEL-016] in the smallest window the chosen model lies over the list whole, and its × gives the list back', async ({ page }) => {
  await page.setViewportSize({ width: 960, height: 600 })
  await open(page)
  await packs(page).getByRole('button', { name: /^Checkpoints/ }).click()
  await card(page).last().click()
  const chosen = page.getByRole('complementary', { name: 'The chosen model' })
  // Nothing of the list shows through or beside it.
  const over = await chosen.evaluate((one) => {
    const [box, whole] = [one.getBoundingClientRect(), one.parentElement!.getBoundingClientRect()]
    const at = document.elementFromPoint(whole.left + 20, whole.top + 150)
    return { all: Math.abs(box.width - whole.width) < 1, inside: one.contains(at), solid: getComputedStyle(one).backgroundColor }
  })
  expect(over).toMatchObject({ all: true, inside: true })
  expect(over.solid).not.toMatch(/, 0\)$/)
  await chosen.getByRole('button', { name: /^Close/ }).click()
  await expect(chosen).toHaveCount(0)
  await card(page).last().click({ trial: true })
})
