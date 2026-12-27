import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

import { goTo, makeSheet, open, results, sheets } from './helpers'

/* The next batch leans to the pictures picked in this one: its settings, new seeds, and the picked
 * as Character references, over those the batch had. */

// The menu of one batch, by its id: which stands on top changes as the next one comes in.
const menu = async (page: Page, sheet: string) => {
  await page.locator(`[data-sheet="${sheet}"]`).getByRole('button', { name: /^Batch: / }).click()
  return page.getByRole('menuitem', { name: /^New batch from the picked/ })
}
const pick = (request: APIRequestContext, id: string, picked = true) => request.post('/nyxdiffusion/mark', { data: { id, picked } })

test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

test('[GEN-073] New batch from the picked: the last three take turns as Character, taken in once, the ones of the batch before giving way', async ({ page, request }) => {
  await makeSheet(request, 'a lighthouse keeper', 4)
  const [first] = await sheets(request)
  await page.setViewportSize({ width: 1600, height: 1000 })
  await open(page)
  await goTo(page, 'Generate')
  await results(page)
  // Nothing picked yet: said, not hidden.
  let item = await menu(page, first.id)
  await expect(item).toContainText('Pick a picture of this batch first.')
  await expect(item).toBeDisabled()
  await page.keyboard.press('Escape')

  const ids = first.pictures.map((picture: { id: string }) => picture.id)
  for (const id of ids) await pick(request, id)
  await page.reload()
  await results(page)
  const sent: { refs: { id: string; kind: string; weight: number; turn?: boolean; start?: number }[]; seed: number; prompt: string; count: number }[] = []
  page.on('request', (one) => {
    if (one.method() === 'POST' && one.url().endsWith('/nyxdiffusion/sheet')) sent.push(one.postDataJSON().request)
  })
  item = await menu(page, first.id)
  await expect(item).toContainText('Leans to the last 3 of the 4 picked, each picture to one of them.')
  await item.click()
  await expect.poll(() => sent.length).toBe(1)
  expect(sent[0]).toMatchObject({ seed: -1, prompt: 'a lighthouse keeper', count: 4 })
  expect(sent[0].refs.map((one) => [one.kind, one.turn, one.start! > 0])).toEqual([0, 1, 2].map(() => ['character', true, true]))
  const cards = async () => (await (await request.get('/nyxdiffusion/references')).json()).cards as { id: string; from?: string }[]
  const from = (all: { id: string; from?: string }[], id: string) => all.find((card) => card.id === id)?.from
  const kept = await cards()
  expect(sent[0].refs.map((one) => from(kept, one.id))).toEqual(ids.slice(1, 4))

  // Pressed again: the same cards, no copies of them.
  const newest = async () => (await sheets(request))[0]
  await expect.poll(async () => { const one = await newest(); return one.id !== first.id && one.pictures.length }).toBe(4)
  const second = await newest()
  // Never two people read out of two pictures: each picture followed one, in turn.
  const followed = second.pictures.map((one) => (one as unknown as { params: { refs: { id: string }[] } }).params.refs.map((ref) => ref.id))
  expect(followed).toEqual([0, 1, 2, 0].map((place) => [sent[0].refs[place].id]))
  await (await menu(page, first.id)).click()
  await expect.poll(() => sent.length).toBe(2)
  expect(sent[1].refs).toEqual(sent[0].refs)
  expect((await cards()).length).toBe(kept.length)

  // Its settings taken into the form: all the references it had, not the one of its first picture, and how they are followed is said.
  await page.locator(`[data-sheet="${second.id}"]`).getByRole('button', { name: /^Batch: / }).click()
  await page.getByRole('menuitem', { name: 'Use its prompt and settings' }).click()
  const panel = page.locator('[data-chosen-references]')
  await expect(panel.getByText('Followed from 20% of the steps on: the frame is laid out without it. Takes turns: each picture of the batch follows one such reference.')).toHaveCount(3)

  // The batch made of them: its own picked take their place, the count of references does not grow.
  const fresh = second.pictures[0].id
  await pick(request, fresh)
  await page.reload()
  await results(page)
  // The third batch stands above it; the first may be off the screen.
  await expect.poll(async () => { const one = await newest(); return one.id !== second.id && one.pictures.length }).toBe(4)
  await (await menu(page, second.id)).click()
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
    const item = await menu(page, sheet.id)
    await expect(item).toContainText(words)
    await expect(item).toBeDisabled()
  }
})
