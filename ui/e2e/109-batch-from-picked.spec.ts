import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

import { goTo, makeSheet, open, results, sheets } from './helpers'

/* The next batch leans to the pictures picked in this one: its settings, new seeds, and the picked
 * as Character references, over those the batch had. */

const menu = async (page: Page) => {
  await page.getByRole('button', { name: /^Batch: / }).first().click()
  return page.getByRole('menuitem', { name: /^New batch from the picked/ })
}
const pick = (request: APIRequestContext, id: string, picked = true) => request.post('/nyxdiffusion/mark', { data: { id, picked } })

test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

test('[GEN-073] New batch from the picked: the last two as Character, taken in once, the ones of the batch before giving way', async ({ page, request }) => {
  await makeSheet(request, 'a lighthouse keeper', 3)
  const [first] = await sheets(request)
  await page.setViewportSize({ width: 1600, height: 1000 })
  await open(page)
  await goTo(page, 'Generate')
  await results(page)
  // Nothing picked yet: said, not hidden.
  let item = await menu(page)
  await expect(item).toContainText('Pick a picture of this batch first.')
  await expect(item).toBeDisabled()
  await page.keyboard.press('Escape')

  const ids = first.pictures.map((picture: { id: string }) => picture.id)
  for (const id of ids.slice(0, 3)) await pick(request, id)
  await page.reload()
  await results(page)
  const sent: { refs: { id: string; kind: string; weight: number }[]; seed: number; prompt: string; count: number }[] = []
  page.on('request', (one) => {
    if (one.method() === 'POST' && one.url().endsWith('/nyxdiffusion/sheet')) sent.push(one.postDataJSON().request)
  })
  item = await menu(page)
  await expect(item).toContainText('Leans to the last 2 of the 3 picked, as Character.')
  await item.click()
  await expect.poll(() => sent.length).toBe(1)
  expect(sent[0]).toMatchObject({ seed: -1, prompt: 'a lighthouse keeper', count: 3 })
  expect(sent[0].refs.map((one) => [one.kind, one.weight])).toEqual([['character', 0.55], ['character', 0.55]])
  const cards = async () => (await (await request.get('/nyxdiffusion/references')).json()).cards as { id: string; from?: string }[]
  const from = (all: { id: string; from?: string }[], id: string) => all.find((card) => card.id === id)?.from
  const kept = await cards()
  expect(sent[0].refs.map((one) => from(kept, one.id))).toEqual(ids.slice(1, 3))

  // Pressed again: the same cards, no copies of them.
  const newest = async () => (await sheets(request))[0]
  await expect.poll(async () => { const one = await newest(); return one.id !== first.id && one.pictures.length }).toBe(3)
  const second = await newest()
  await page.getByRole('button', { name: /^Batch: / }).nth(1).click()
  await page.getByRole('menuitem', { name: /^New batch from the picked/ }).click()
  await expect.poll(() => sent.length).toBe(2)
  expect(sent[1].refs).toEqual(sent[0].refs)
  expect((await cards()).length).toBe(kept.length)

  // The batch made of them: its own picked take their place, the count of references does not grow.
  const fresh = second.pictures[0].id
  await pick(request, fresh)
  await page.reload()
  await results(page)
  // The third batch stands above it; the first may be off the screen.
  await expect.poll(async () => { const one = await newest(); return one.id !== second.id && one.pictures.length }).toBe(3)
  await page.getByRole('button', { name: /^Batch: / }).nth(1).click()
  await page.getByRole('menuitem', { name: /^New batch from the picked/ }).click()
  await expect.poll(() => sent.length).toBe(3)
  expect(sent[2].refs).toHaveLength(1)
  expect(from(await cards(), sent[2].refs[0].id)).toBe(fresh)
})

test('[GEN-074] New batch from the picked says why it cannot', async ({ page, request }) => {
  await makeSheet(request, 'a quiet harbour', 1)
  const [sheet] = await sheets(request)
  await pick(request, sheet.pictures[0].id)
  let more: Record<string, unknown> = {}
  let ways: unknown[] = [{ kind: 'pose', with: 'x' }]
  await page.route(/\/nyxdiffusion\/references(\?|$)/, async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...(await response.json()), ways } })
  })
  await page.route(/\/nyxdiffusion\/library(\?|$)/, async (route) => {
    const response = await route.fetch()
    const library = await response.json()
    for (const one of library.sheets ?? []) if (one.id === sheet.id) for (const picture of one.pictures) Object.assign(picture.params, more)
    await route.fulfill({ response, json: library })
  })
  const refs = [1, 2, 3].map((place) => ({ id: `${place}`.repeat(32), kind: 'pose', weight: 1 }))
  const follow = [{ kind: 'character', with: 'x' }]
  for (const [params, able, words] of [
    [{}, ways, 'This model cannot follow a Character reference.'],
    [{ refs }, follow, 'This batch has three reference images already.'],
    [{ refs: [], switch: { model: 'fake-b', at: 0.5 } }, follow, 'Not when the pass goes on with a second model.'],
    [{ switch: undefined, regions: { prompts: ['a', 'b'], negatives: ['', ''], ratios: [1, 1] } }, follow, 'Not with regions.'],
  ] as const) {
    more = { ...more, ...params }
    ways = [...able]
    await open(page)
    await goTo(page, 'Generate')
    await results(page)
    const item = await menu(page)
    await expect(item).toContainText(words)
    await expect(item).toBeDisabled()
  }
})
