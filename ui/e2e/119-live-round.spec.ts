import { expect, test } from '@playwright/test'

import { goTo, makeSheet, open, results, sheets } from './helpers'

// What the round on real models found before the first release.

// A page still asking when its test ends must not fail it.
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

for (const kind of ['video', 'audio', 'mesh', 'portrait', 'sheet'])
  test(`[GEN-098] ${kind === 'sheet' ? 'a batch asked for has its place in Results' : `a job of ${kind} takes no place in Results`}`, async ({ page, request }) => {
    await makeSheet(request, 'a lighthouse', 1)
    const job = { id: 'one', kind, state: 'running', total: 1, done: 0, progress: 0, error: '', pictures: [], sheet: 'not-in-the-library', label: 'Being made' }
    let told = 0
    await page.route('**/nyxdiffusion/jobs', async (route) => {
      await route.fulfill({ json: { jobs: [job] } })
      told += 1
    })
    await open(page)
    await goTo(page, 'Generate')
    await results(page)
    await expect(page.locator('main section').first()).toBeVisible()
    await expect.poll(() => told).toBeGreaterThan(1)
    await expect(page.locator('main').getByText('now', { exact: true })).toHaveCount(kind === 'sheet' ? 1 : 0)
  })

test('[FIX-044] Inpaint: what is painted in, what is behind a thing and how a face looks are words of their own', async ({ page, request }) => {
  await makeSheet(request, 'a portrait', 1)
  const id = (await sheets(request))[0].pictures[0].id
  await request.post('/nyxdiffusion/mark', { data: { id, picked: true } })
  await page.route('**/nyxdiffusion/options*', async (route) => {
    const response = await route.fetch()
    const options = await response.json()
    options.repaint.face = { can: true, strength: 0.8 }
    await route.fulfill({ response, json: options })
  })
  await page.addInitScript((kept) => { sessionStorage.setItem('nyxdiffusion.begun', '1'); localStorage.setItem('nyxdiffusion.station', JSON.stringify(kept)) }, { station: 'fix', fixing: id })
  await open(page)
  await page.getByRole('group', { name: 'Tool of the Fix station' }).getByRole('button', { name: 'Inpaint', exact: true }).click()
  const side = page.locator('[data-tool-panel] aside')
  const mode = (name: string) => side.getByRole('radio', { name }).click()
  const words = side.getByRole('textbox').first()
  await words.fill('a paper boat')
  await mode('Another face')
  await expect(words).toHaveValue('')
  await words.fill('a smile')
  await mode('Remove it')
  await expect(words).toHaveValue('')
  await mode('Redraw it')
  await expect(words).toHaveValue('a paper boat')
  await mode('Another face')
  await expect(words).toHaveValue('a smile')
})
