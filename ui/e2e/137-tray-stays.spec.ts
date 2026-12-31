import { expect, test, type Page } from '@playwright/test'

import { current, makeSheet, notice, open, results, settled, sheets, station } from './helpers'

// The tray holds a picture until it is taken off by hand, its Hires fix made or not; several files opened at
// once are looked through as a batch before any of them is picked.
const tray = (page: Page) => page.locator('footer')
const items = (page: Page, group?: string) => (group ? tray(page).getByRole('group', { name: group }) : tray(page)).getByRole('button', { name: /^Seed / })
const hires = (page: Page) => tray(page).getByRole('button', { name: /^Hires fix( \d+)?$/ })
const empty = async (page: Page) => {
  const { tray } = await (await page.request.get('/nyxdiffusion/library')).json()
  for (const { id } of tray) await page.request.post('/nyxdiffusion/mark', { data: { id, picked: false } })
}
/** A new batch, its first `picked` alone in the tray. */
async function batch(page: Page, count: number, picked: number) {
  await makeSheet(page.request, 'a quiet harbour', count)
  await settled(page.request)
  const ids = (await sheets(page.request))[0].pictures.map((one) => one.id)
  for (const id of ids.slice(0, picked)) await page.request.post('/nyxdiffusion/mark', { data: { id, picked: true } })
  return ids
}
const files = (page: Page, names: string[], how: 'paste' | 'drop', at = 'body') =>
  page.evaluate(async ([names, how, at]) => {
    const data = new DataTransfer()
    for (const [index, name] of (names as string[]).entries()) {
      const canvas = new OffscreenCanvas(96, 64 + index)
      const pen = canvas.getContext('2d')!
      pen.fillStyle = `rgb(${40 + index * 60} 90 120)`
      pen.fillRect(0, 0, 96, 64 + index)
      data.items.add(new File([await canvas.convertToBlob({ type: 'image/png' })], name, { type: 'image/png' }))
    }
    const element = document.querySelector(at as string)!
    if (how === 'paste') element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }))
    else for (const type of ['dragover', 'drop']) element.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data }))
  }, [names, how, at] as const)

test.beforeEach(async ({ page, request }) => {
  await settled(request)
  await empty(page)
})
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' })
  await empty(page)
})

test('[GEN-146] a picture stays in the tray after Hires fix, is not enlarged again by the button, and goes only by hand', async ({ page }) => {
  const [first, second, third] = await batch(page, 3, 2)
  await open(page)
  await results(page)
  await hires(page).click()
  await expect(items(page, 'hires fix')).toHaveCount(2, { timeout: 30_000 })
  await settled(page.request)
  // Nothing in it is without its Hires fix: the button has nothing to do.
  await expect(hires(page)).toHaveText('Hires fix')
  await expect(hires(page)).toBeDisabled()

  // One more picked: it alone is asked for.
  await page.request.post('/nyxdiffusion/mark', { data: { id: third, picked: true } })
  await page.reload()
  await expect(hires(page)).toHaveText('Hires fix 1')
  const [asked] = await Promise.all([page.waitForRequest('**/nyxdiffusion/finish'), hires(page).click()])
  expect(asked.postDataJSON().ids).toEqual([third])
  await expect(items(page, 'hires fix')).toHaveCount(3, { timeout: 30_000 })
  await settled(page.request)
  for (const id of [first, second, third]) expect((await (await page.request.get(`/nyxdiffusion/picture/versions?id=${id}`)).json()).versions).toHaveLength(2)

  // There after a start; the finished ones go at once by hand, the drafts stay.
  const [draft] = await batch(page, 1, 1)
  await page.reload()
  await results(page)
  await expect(items(page, 'hires fix')).toHaveCount(3)
  await page.getByRole('button', { name: 'Clear the tray' }).click()
  await page.getByRole('menuitem', { name: /^Remove all but drafts from tray/ }).click()
  await expect(notice(page)).toContainText('Removed 3 pictures from the tray.')
  await expect(items(page)).toHaveCount(1)
  await expect(items(page, 'draft').locator('img')).toHaveAttribute('src', new RegExp(draft))
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await expect(items(page, 'hires fix')).toHaveCount(3)
})

test('[GEN-147] Hires fix pressed again while the first pictures still wait takes only those picked since', async ({ page }) => {
  const ids = await batch(page, 3, 2)
  // The first press stands in the queue for as long as the test wants.
  const held = { id: 'held', kind: 'finish', state: 'waiting', total: 2, done: 0, progress: 0, error: '', pictures: [], sheet: '' }
  let waits = false
  const asked: string[][] = []
  await page.route('**/nyxdiffusion/finish', async (route) => {
    asked.push(route.request().postDataJSON().ids)
    waits = true
    await route.fulfill({ json: { job: { ...held, id: asked.length > 1 ? 'next' : 'held' } } })
  })
  await page.route('**/nyxdiffusion/jobs', async (route) => {
    const answer = await route.fetch()
    const body = await answer.json()
    await route.fulfill({ response: answer, json: { ...body, jobs: [...body.jobs, ...(waits ? asked.map((_, index) => ({ ...held, id: index ? 'next' : 'held' })) : [])] } })
  })
  await open(page)
  await results(page)
  await hires(page).click()
  await expect(hires(page)).toBeDisabled()
  await page.locator('main .tile-box').nth(2).locator('[data-tile]').click()
  await expect(hires(page)).toHaveText('Hires fix 1')
  await hires(page).click()
  await expect(hires(page)).toBeDisabled()
  expect(asked).toEqual([ids.slice(0, 2), [ids[2]]])
})

test('[UI-128] several files pasted at another station are one batch in Results, none of them picked; dropped on the tray they go into it', async ({ page }) => {
  await batch(page, 1, 1)
  await open(page)
  await station(page, 'Library').click()
  await expect(current(page)).toHaveText('Library')
  await files(page, ['one.png', 'two.png', 'three.png'], 'paste')
  await expect(notice(page)).toContainText('Opened 3 pictures: they are one batch in Results. Pick the ones to work on.')
  await expect(current(page)).toHaveText('Generate')
  await expect(page.locator('main .tile-box')).not.toHaveCount(0)
  // The tray has what it had before.
  await expect(items(page)).toHaveCount(1)
  const [batchOfThem] = await sheets(page.request)
  expect(batchOfThem.pictures).toHaveLength(3)
  expect((batchOfThem.pictures as unknown as { picked: boolean }[]).some((one) => one.picked)).toBe(false)
  await expect(page.locator(`main .tile-box img[src*="${batchOfThem.pictures[0].id}"]`).first()).toBeVisible()

  await files(page, ['four.png', 'five.png'], 'drop', 'footer')
  await expect(notice(page)).toContainText('Opened 2 pictures: they are in the tray.')
  await expect(items(page)).toHaveCount(3)
})
