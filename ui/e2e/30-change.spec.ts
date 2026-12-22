import { expect, test, type Page } from '@playwright/test'

import { notice, open, settled, sheets } from './helpers'

// Change in Fix (web.py answer_instruct): the picture changed as words say by an edit model, the
// fake host's "fake-edit.safetensors"; variants as Redraw's, one kept into the tray.
test.describe.configure({ mode: 'serial' })

const panel = (page: Page) => page.getByRole('complementary', { name: 'Change' })

async function picked(page: Page, prompt: string) {
  const { request } = page
  const { settings } = await (await request.get('/nyxdiffusion/options')).json()
  const answer = await request.post('/nyxdiffusion/sheet', { data: { request: { ...settings, prompt, count: 1, cards: [], refs: [] } } })
  expect(answer.ok()).toBe(true)
  await settled(request)
  const id = (await sheets(request))[0].pictures[0].id as string
  expect((await request.post('/nyxdiffusion/mark', { data: { id, picked: true } })).ok()).toBe(true)
  await page.addInitScript(`window.localStorage.setItem('nyxdiffusion.station', JSON.stringify({ station: 'fix', fixing: '${id}' }))`)
  await open(page)
  await page.getByRole('group', { name: 'Tool of the Fix station' }).getByRole('button', { name: 'Change', exact: true }).click()
  return id
}

test('Change: words, an example, what is sent, the variants, Keep', async ({ page, request }) => {
  const id = await picked(page, 'a lighthouse on a cliff')
  const side = panel(page)
  const main = side.getByRole('button', { name: /^Change · \d+ variants?$/ })
  // Empty at first, unlike Redraw: what to change, not the whole picture.
  const field = side.getByLabel('What to change')
  await expect(field).toHaveValue('')
  await expect(main).toBeDisabled()
  await expect(side).toContainText('Write what to change.')
  await expect(side).toContainText(/Edit model\s*fake-edit/i)
  // An example fills the field.
  await side.getByRole('button', { name: 'Lighting', exact: true }).click()
  await expect(field).toHaveValue('make it night, with the street lamps on')
  await expect(main).toBeEnabled()
  await field.fill('  a red sky  ')
  // One variant the first time (remark 23); one more by the stepper beside the button.
  await expect(main).toHaveText('Change · 1 variant')
  await side.getByRole('button', { name: 'One variant more' }).click()
  await expect(main).toHaveText('Change · 2 variants')

  const sent = page.waitForRequest((call) => call.url().endsWith('/nyxdiffusion/fix/instruct'))
  await main.click()
  expect((await sent).postDataJSON()).toEqual({ id, words: 'a red sky', model: 'fake-edit.safetensors', count: 2, seed: -1 })
  await settled(request)
  const strip = page.getByRole('button', { name: /^Variant \d$/ })
  await expect(strip).toHaveCount(2)
  await expect(strip.first()).toHaveAttribute('aria-pressed', 'true')
  await strip.nth(1).click()
  await expect(strip.nth(1)).toHaveAttribute('aria-pressed', 'true')
  const { jobs } = await (await request.get('/nyxdiffusion/jobs')).json()
  const made = jobs.filter((job: { kind: string }) => job.kind === 'instruct').at(-1).pictures as string[]
  const keep = page.locator('header').getByRole('button', { name: 'Keep', exact: true })
  await keep.click()
  await expect(notice(page)).toContainText('Kept: the changed picture')
  const { tray } = await (await request.get('/nyxdiffusion/library')).json()
  const entry = tray.find((one: { id: string }) => one.id === id)
  expect(entry.last).toBe('fixed')
  expect(entry.final).toBe(made[1])
  // Its history names the tool.
  const { versions } = await (await request.get(`/nyxdiffusion/picture/versions?id=${id}`)).json()
  expect(versions.at(-1).tool).toBe('instruct')
})

test('Change: Ctrl+Enter asks, and an error of the server is shown', async ({ page, request }) => {
  await picked(page, 'a kettle')
  const side = panel(page)
  await side.getByLabel('What to change').fill('a blue kettle')
  // The model is gone from the list the page knew: the server says so.
  await page.route('**/nyxdiffusion/fix/instruct', (route) => route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: 'That edit model is not on disk: pick another.' }) }))
  await side.getByLabel('What to change').press('Control+Enter')
  await expect(page.getByRole('alert').first()).toContainText('That edit model is not on disk: pick another.')
  await expect(page.getByRole('button', { name: /^Variant \d$/ })).toHaveCount(0)
  await page.unroute('**/nyxdiffusion/fix/instruct')
  expect((await (await request.get('/nyxdiffusion/jobs')).json()).jobs.some((job: { kind: string; state: string }) => job.kind === 'instruct' && job.state === 'running')).toBe(false)
})

// Other pictures (answer_instruct's "references"): up to two pictures of the tray read beside
// the picture, numbered 2 and 3 in the order chosen; none sent when none is chosen.
test('Change: other pictures of the tray read beside it', async ({ page, request }) => {
  const { settings } = await (await request.get('/nyxdiffusion/options')).json()
  for (const prompt of ['a quiet room', 'a red coat', 'a garden']) {
    expect((await request.post('/nyxdiffusion/sheet', { data: { request: { ...settings, prompt, count: 1, cards: [], refs: [] } } })).ok()).toBe(true)
    await settled(request)
    const other = (await sheets(request))[0].pictures[0].id as string
    expect((await request.post('/nyxdiffusion/mark', { data: { id: other, picked: true } })).ok()).toBe(true)
  }
  const id = await picked(page, 'a woman standing')
  const { tray } = await (await request.get('/nyxdiffusion/library')).json()
  const besides = (tray as { id: string }[]).map((entry) => entry.id).filter((one) => one !== id)
  const side = panel(page)
  const group = side.getByRole('group', { name: 'Other pictures' })
  await expect(group.getByRole('button')).toHaveCount(besides.length)
  const first = group.getByRole('button', { name: 'Tray picture 1', exact: true })
  const second = group.getByRole('button', { name: 'Tray picture 2', exact: true })
  const third = group.getByRole('button', { name: 'Tray picture 3', exact: true })
  await second.click()
  await first.click()
  await expect(second).toHaveAttribute('aria-pressed', 'true')
  await expect(second).toContainText('2')
  await expect(first).toContainText('3')
  // Two at most: the rest wait.
  await expect(third).toBeDisabled()
  await side.getByLabel('What to change').fill('put her in the room of picture 2')
  const main = side.getByRole('button', { name: /^Change · \d+ variants?$/ })
  const sent = page.waitForRequest((call) => call.url().endsWith('/nyxdiffusion/fix/instruct'))
  await main.click()
  const body = (await sent).postDataJSON()
  expect(body.references).toEqual([besides[1], besides[0]])
  // Answered: the job is on the list, so waiting for it cannot come too early.
  expect((await (await sent).response())?.ok()).toBe(true)
  await settled(request)
  const { jobs } = await (await request.get('/nyxdiffusion/jobs')).json()
  const made = jobs.filter((job: { kind: string }) => job.kind === 'instruct').at(-1)
  expect(made.state).toBe('done')
  // Taken out again: none sent.
  await second.click()
  await first.click()
  await expect(third).toBeEnabled()
  const again = page.waitForRequest((call) => call.url().endsWith('/nyxdiffusion/fix/instruct'))
  await main.click()
  expect((await again).postDataJSON().references).toBeUndefined()
  expect((await (await again).response())?.ok()).toBe(true)
  await settled(request)
})

// A character sheet (character_sheet.rs's views, answer_instruct's "each", then /character/layout
// and /collage): a variant for each view, told its own words, laid side by side as a new picture.
test('Change: a character sheet of four views laid out as one picture', async ({ page, request }) => {
  const id = await picked(page, 'a knight in silver armour')
  const side = panel(page)
  const { views } = await (await request.get('/nyxdiffusion/character/views')).json()
  const sheet = side.getByRole('button', { name: 'Character sheet · 4 views' })
  await expect(sheet).toHaveCount(0)
  await side.getByRole('radio', { name: 'Character sheet' }).click()
  await expect(sheet).toBeEnabled()
  // Not before the views are made.
  await expect(side.getByRole('button', { name: 'Lay the views out as one sheet' })).toHaveCount(0)
  const sent = page.waitForRequest((call) => call.url().endsWith('/nyxdiffusion/fix/instruct'))
  await sheet.click()
  const body = (await sent).postDataJSON()
  expect([body.id, body.count, body.each]).toEqual([id, 4, views.map((one: { words: string }) => one.words)])
  await settled(request)
  await expect(page.getByRole('button', { name: /^Variant \d$/ })).toHaveCount(4)
  const { tray: before } = await (await request.get('/nyxdiffusion/library')).json()
  const lay = side.getByRole('button', { name: 'Lay the views out as one sheet' })
  const laid = page.waitForResponse((answer) => answer.url().endsWith('/nyxdiffusion/character/sheet'))
  await lay.click()
  const made = await (await laid).json()
  await expect(notice(page)).toContainText('The character sheet is a picture of its own, in the tray.')
  await expect(lay).toHaveCount(0)
  expect([made.picture.params.collage, made.picture.params.character_sheet, made.picture.params.prompt]).toEqual([4, 4, 'a knight in silver armour'])
  expect(made.picture.width).toBeGreaterThan(made.picture.height * 2)
  const { tray: after } = await (await request.get('/nyxdiffusion/library')).json()
  expect(after.length).toBe(before.length + 1)
  // Change's own words afterwards: no sheet to lay out.
  await side.getByRole('radio', { name: 'Change the picture' }).click()
  await side.getByLabel('What to change').fill('a red cape')
  await side.getByRole('button', { name: /^Change · \d+ variants?$/ }).click()
  await settled(request)
  await expect(side.getByRole('button', { name: 'Lay the views out as one sheet' })).toHaveCount(0)
})
