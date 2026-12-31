import { expect, test } from '@playwright/test'

import { goTo, makeSheet, notice, open, results, settled, sheets } from './helpers'

// Keeping the newest sheets and saying so (the draft pruning). Runs last: it fills
// the library past what is kept.
test.describe.configure({ mode: 'serial' })

/** Batches until as many as are kept come after `own`, or are there at all: the next pushes the oldest out. */
async function full(request: import('@playwright/test').APIRequestContext, own?: string) {
  const { keep } = await (await request.get('/nyxdiffusion/library')).json()
  const { settings } = await (await request.get('/nyxdiffusion/options')).json()
  const there = own ? 1 : (await sheets(request)).length
  for (let more = there; more < keep; more += 1) {
    const one = { ...settings, prompt: `one of those kept ${more}`, count: 2, cards: [], refs: [], controls: [], regions: null }
    expect((await request.post('/nyxdiffusion/sheet', { data: { request: one } })).ok()).toBe(true)
  }
  await settled(request)
}

test('the oldest of the kept sheets says what the next generation deletes', async ({ page, request }) => {
  const { keep } = await (await request.get('/nyxdiffusion/library')).json()
  // Files that ran before may have filled the library already: then it begins from nothing.
  const there = await sheets(request)
  if (there.length >= keep - 1) {
    const ids = there.flatMap((sheet) => sheet.pictures.map((picture) => picture.id))
    expect((await request.post('/nyxdiffusion/library/delete', { data: { ids, sure: true } })).ok()).toBe(true)
  }
  let made = (await sheets(request)).length
  // One sheet short of what is kept: no warning anywhere.
  while (made < keep - 1) await makeSheet(request, `sheet ${++made}`)
  await open(page)
  await results(page)
  const headers = page.locator('main section > header')
  await expect(headers).toHaveCount(keep - 1)
  await expect(headers.filter({ hasText: /deletes|will be deleted/ })).toHaveCount(0)
  // How many there are, the rule behind a press; at the limit with drafts to go, it warns.
  const history = page.getByRole('button', { name: /^Batch history/ })
  await expect(history).toHaveAccessibleName(`Batch history · ${keep - 1}/${keep}`)
  // A narrow window: the sign and the numbers, whole; the words stay its name.
  const size = page.viewportSize()!
  await expect(history.getByText(`${keep - 1}/${keep}`, { exact: true })).toBeHidden()
  await page.setViewportSize({ width: 1100, height: 700 })
  await expect(history).toHaveAccessibleName(`Batch history · ${keep - 1}/${keep}`)
  await expect(history.getByText(`${keep - 1}/${keep}`, { exact: true })).toBeVisible()
  expect(await history.evaluate((button) => button.scrollWidth <= button.clientWidth)).toBe(true)
  await page.setViewportSize(size)
  await history.click()
  await expect(page.getByRole('dialog', { name: 'Batch history' })).toContainText(`Results keep the ${keep} newest batches.`)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog', { name: 'Batch history' })).toHaveCount(0)

  // The last one kept: the oldest says how many of its drafts go, as the server counts them.
  await makeSheet(request, `sheet ${++made}`)
  await page.reload()
  await expect(headers).toHaveCount(keep)
  const oldest = headers.last()
  const expected = (await sheets(request)).at(-1)!.deletable
  await expect(oldest).toContainText(expected ? `the next generation deletes ${expected} draft` : 'nothing here will be deleted')
  await expect(headers.filter({ hasText: /deletes|will be deleted/ })).toHaveCount(1)
  await expect(history).toHaveAccessibleName(`Batch history · ${keep}/${keep}${expected ? ` · the next generation deletes ${expected} draft${expected === 1 ? '' : 's'}` : ''}`)
})

test('picking on the oldest sheet lowers the count, and the next generation deletes exactly that many', async ({ page, request }) => {
  // The oldest is a batch of four of its own: something was made from the first, the others are drafts.
  await makeSheet(request, 'the batch that goes', 4)
  const [own] = await sheets(request)
  const parent = own.pictures[0].id
  const { finish } = await (await request.get('/nyxdiffusion/options')).json()
  expect((await request.post('/nyxdiffusion/finish', { data: { ids: [parent], how: { scale: 2, enlarge_only: true, detail: false } } })).ok()).toBe(true)
  // Hires fix keeps the settings it was last pressed with: back to those before, for the files after this one.
  await request.post('/nyxdiffusion/finish/settings', { data: { how: finish } })
  await settled(request)
  await full(request, own.id)
  await open(page)
  await results(page)
  const oldestSection = page.locator('main section').last()
  const before = (await sheets(request)).at(-1)!
  expect([before.id, [...before.deletes].sort()]).toEqual([own.id, own.pictures.slice(1).map((picture) => picture.id).sort()])
  await oldestSection.scrollIntoViewIfNeeded()
  // One that would go: a draft something was made from stays anyway, and picking it changes no count.
  const one = before.pictures.find((picture) => before.deletes.includes(picture.id) && !picture.rejected)!
  await oldestSection.locator(`[data-tour-tile="${one.id}"]`).getByRole('button', { name: /: press to pick$/ }).click()
  await expect(oldestSection.locator('header')).toContainText(
    before.deletable - 1 ? `the next generation deletes ${before.deletable - 1} draft` : 'nothing here will be deleted',
  )

  const marked = (await sheets(request)).at(-1)!
  // The picked one and the one something was made from stay: the page's number is of the two others.
  expect(marked.deletes).toHaveLength(2)
  expect(marked.deletable).toBe(2)
  expect(marked.deletes).not.toContain(one.id)
  expect(marked.deletes).not.toContain(parent)
  await makeSheet(request, 'one more')
  const statuses = await Promise.all(marked.pictures.map(async (picture) => (await request.get(`/nyxdiffusion/image/${picture.id}/full`)).status()))
  // Those named went, each of them, and every other one opens.
  expect(statuses).toEqual(marked.pictures.map((picture) => (marked.deletes.includes(picture.id) ? 404 : 200)))
})

test('a click on a picture deleted a moment ago is a calm notice, not an error', async ({ page, request }) => {
  await full(request)
  await open(page)
  await results(page)
  const oldestSection = page.locator('main section').last()
  await oldestSection.scrollIntoViewIfNeeded()
  const tile = oldestSection.getByRole('button', { name: /: press to pick$/ }).first()
  await expect(tile).toBeVisible()
  // A new sheet arrives while this page still shows the oldest one.
  await makeSheet(request, 'behind the page')
  await tile.click()
  await expect(notice(page)).toContainText('That batch was just deleted, so nothing was picked.')
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('Settings, opened from Statistics, says what is on disk and how many drafts were deleted', async ({ page, request }) => {
  // One batch more than is kept: something was deleted.
  await full(request)
  await makeSheet(request, 'one too many')
  await open(page)
  await goTo(page, 'Statistics')
  const { disk } = await (await request.get('/nyxdiffusion/stats')).json()
  await page.getByRole('button', { name: 'On disk' }).click()
  const block = page.getByRole('heading', { name: 'Storage' }).locator('..')
  await expect(block).toContainText(`${disk.files} files`)
  await expect(block).toContainText(disk.folder)
  expect(disk.gone).toBeGreaterThan(0)
  await expect(block).toContainText(`${disk.gone} draft`)
  // The page is opened from this machine: the folder can be opened from here.
  expect(disk.open).toBe(true)
  await expect(block.getByRole('button', { name: 'Open folder' })).toBeVisible()
})
