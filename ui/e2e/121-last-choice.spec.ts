import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

import { goTo, makeSheet, open, results, sheets } from './helpers'

// Two choices made one right after the other, the server slow with the first: the last one
// stays, on the page and after a reload.

/** The first POST to `path` is held back until `let go`: its answer, or the request itself. */
async function hold(page: Page, path: string, what: 'answer' | 'request') {
  let free = () => {}
  const freed = new Promise<void>((go) => (free = go))
  let done = () => {}
  const over = new Promise<void>((go) => (done = go))
  let first = true
  await page.route(`**/nyxdiffusion${path}`, async (route) => {
    if (route.request().method() !== 'POST' || !first) return route.continue()
    first = false
    const answer = what === 'answer' ? await route.fetch() : null
    await freed
    await route.fulfill({ response: answer ?? (await route.fetch()) })
    done()
  })
  return {
    /** The second one has had its time to come first; now the held one goes. */
    letGo: async () => {
      await page.waitForTimeout(600)
      free()
      await over
      await page.waitForTimeout(600)
    },
  }
}
const usual = (request: APIRequestContext) => request.post('/nyxdiffusion/setup', { data: { setup: null } })

test.afterEach(async ({ page, request }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' })
  await usual(request)
})

for (const what of ['answer', 'request'] as const)
  test(`[UI-115] a layout chosen right after the standard one was restored stays (the first ${what} late)`, async ({ page, request }) => {
    const { setup } = await (await request.post('/nyxdiffusion/setup', { data: { setup: { kind: 'nyxdiffusion-setup', name: 'Quiet corner', places: { stations: { hidden: ['stats'] } } } } })).json()
    expect(setup.places.stations.hidden).toEqual(['stats'])
    const { saved } = await (await request.post('/nyxdiffusion/setups/save', { data: { setup } })).json()
    await open(page)
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Layouts', exact: true }).click()
    const station = page.getByRole('navigation', { name: 'Stations' }).getByRole('button', { name: 'Statistics', exact: true })
    await expect(station).toHaveCount(0)
    const held = await hold(page, '/setup', what)
    await page.getByRole('button', { name: 'Restore the standard layout' }).click()
    await expect(station).toBeVisible()
    await page.locator('li[data-setup="Quiet corner"]').getByRole('button', { name: 'Use', exact: true }).click()
    await held.letGo()
    await expect(station).toHaveCount(0)
    await page.reload()
    await expect(page.getByRole('navigation', { name: 'Stations' })).toBeVisible()
    await expect(station).toHaveCount(0)
    await request.post('/nyxdiffusion/setups/delete', { data: { id: saved.id } })
  })

test('[UI-115] of two batches pinned one after the other the second is the pinned one', async ({ page, request }) => {
  await request.post('/nyxdiffusion/library/pin', { data: { sheet: '' } })
  // Two pictures each: batches of one picture are gathered, and have no pin of their own there.
  await makeSheet(request, 'a first pier', 2)
  await makeSheet(request, 'a second pier', 2)
  const [second, first] = await sheets(request)
  await open(page)
  await results(page)
  const held = await hold(page, '/library/pin', 'answer')
  for (const sheet of [first, second]) await page.locator(`[data-sheet="${sheet.id}"]`).getByRole('button', { name: 'Pin beside the new ones' }).click()
  await held.letGo()
  const pinned = page.getByRole('region', { name: 'Pinned batch' })
  await expect(pinned.locator(`[data-sheet="${second.id}"]`)).toBeVisible()
  await page.reload()
  await results(page)
  await expect(pinned.locator(`[data-sheet="${second.id}"]`)).toBeVisible()
  await request.post('/nyxdiffusion/library/pin', { data: { sheet: '' } })
})

test('[UI-115] of two recipes deleted one after the other neither comes back', async ({ page, request }) => {
  for (const name of ['Pier one', 'Pier two']) await request.post('/nyxdiffusion/recipes/save', { data: { name, request: { prompt: name, steps: 9 } } })
  await open(page)
  await goTo(page, 'Recipes')
  const held = await hold(page, '/recipes/delete', 'answer')
  for (const name of ['Pier one', 'Pier two']) {
    const card = page.locator('article').filter({ has: page.locator(`input[value="${name}"]`) })
    await card.getByRole('button', { name: 'More for this recipe' }).click()
    await page.getByRole('menuitem', { name: 'Delete', exact: true }).click()
    await card.getByRole('button', { name: 'Delete permanently' }).click()
  }
  await held.letGo()
  await expect(page.locator('article input[value^="Pier"]')).toHaveCount(0)
})
