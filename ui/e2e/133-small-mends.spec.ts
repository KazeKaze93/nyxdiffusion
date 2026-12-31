import { expect, test, type Page } from '@playwright/test'

import { current, goTo, makeSheet, notice, onResults, open, results, settled, sheets } from './helpers'

// Small mends of 0.2.0: a batch that ended is told of on another station, a size comes back with the
// settings, and the tray is emptied by one request.

test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

type Made = ReturnType<typeof job>
const job = (id: string, kind: string, state: string, more = {}) => ({
  id, kind, state, total: 2, done: state === 'done' ? 2 : 0, progress: 0.4, error: '', pictures: [], sheet: `sheet-${id}`, label: '', words: '', tries: false, ...more,
})
const end = (one: Made, state = 'done') => void Object.assign(one, { state, done: state === 'done' ? one.total : 0 })
const queueOf = (page: Page, jobs: Made[]) => page.route('**/nyxdiffusion/jobs', (route) => route.fulfill({ json: { jobs } }))
const said = (page: Page) => page.getByRole('status').filter({ hasText: /ready/ })
const pill = (page: Page) => page.getByRole('button', { name: /^Queue: / })

test('[UI-121] on another station one quiet notice says that the batches are ready, after the last of them, and leads to Results', async ({ page }) => {
  const jobs = [job('one', 'sheet', 'running'), job('two', 'sheet', 'waiting', { total: 3 }), job('film', 'video', 'waiting', { total: 1 })]
  await queueOf(page, jobs)
  await open(page)
  await goTo(page, 'Library')
  await expect(pill(page)).toBeVisible()
  end(jobs[0])
  jobs[1].state = 'running'
  await expect(pill(page)).toHaveText(/\+1$/)
  // One batch is over, and another still goes: nothing is said yet.
  await expect(said(page)).toHaveCount(0)
  end(jobs[1])
  jobs[2].state = 'running'
  // A film waits for its own turn, and does not hold the pictures back.
  await expect(said(page)).toHaveText(/5 pictures are ready in Results/)
  await expect(said(page)).toHaveCount(1)
  await expect(current(page)).toHaveText('Library')
  await said(page).getByRole('button', { name: 'Show results' }).click()
  await onResults(page)
  end(jobs[2])
  await expect(said(page)).toHaveText(/1 video is ready/)
  await said(page).getByRole('button', { name: 'Show', exact: true }).click()
  await expect(current(page)).toHaveText('Video')
})

test('[UI-121] nothing is said where the pictures are seen, of what was over before, nor of one cancelled', async ({ page }) => {
  const jobs = [job('old', 'sheet', 'done'), job('one', 'sheet', 'running')]
  await queueOf(page, jobs)
  await open(page)
  await results(page)
  await expect(pill(page)).toBeVisible()
  end(jobs[1])
  await expect(pill(page)).toHaveCount(0)
  await goTo(page, 'Library')
  await expect(said(page)).toHaveCount(0)
  jobs.push(job('two', 'sheet', 'running'))
  await page.reload()
  await expect(current(page)).toHaveText('Library')
  await expect(pill(page)).toBeVisible()
  end(jobs[2], 'cancelled')
  await expect(pill(page)).toHaveCount(0)
  await expect(said(page)).toHaveCount(0)
})

const hires = (page: Page) => page.getByRole('status').filter({ hasText: /Hires fix is ready/ })

test('[UI-129] the end of Hires fix is told of on another station, by itself and once for a job, and leads to its batch', async ({ page, request }) => {
  await makeSheet(request, 'a lighthouse', 2)
  await settled(request)
  const ids = (await sheets(request))[0].pictures.map((one) => one.id)
  expect((await request.post('/nyxdiffusion/finish', { data: { ids, how: { scale: 1.5, denoise: 0.4 } } })).ok()).toBe(true)
  await settled(request)
  const finals = ((await sheets(request))[0].pictures as unknown as { final: string }[]).map((one) => one.final)
  const jobs = [job('more', 'sheet', 'waiting'), job('fix', 'finish', 'running', { sheet: '', pictures: finals })]
  await queueOf(page, jobs)
  await open(page)
  await goTo(page, 'Library')
  await expect(pill(page)).toBeVisible()
  await expect(hires(page)).toHaveCount(0)
  end(jobs[1])
  // A batch still waits: it does not hold Hires fix back.
  await expect(hires(page)).toHaveText(/Hires fix is ready: 2 pictures in Results\./)
  await expect(hires(page)).toHaveCount(1)
  await hires(page).getByRole('button', { name: 'Show results' }).click()
  await onResults(page)
  await expect(page.locator(`main .tile-box img[src*="${finals[0]}"]`).first()).toBeVisible()
})

test('[UI-129] Hires fix that failed half-way says what is there and what failed; nothing at Results, nor of work done ahead', async ({ page }) => {
  const jobs = [job('fix', 'finish', 'running', { total: 3 }), job('ready', 'prepare', 'running'), job('seen', 'finish', 'waiting')]
  await queueOf(page, jobs)
  await open(page)
  await goTo(page, 'Library')
  await expect(pill(page)).toBeVisible()
  end(jobs[1])
  end(jobs[2], 'cancelled')
  Object.assign(jobs[0], { state: 'failed', done: 1, error: 'Out of memory.' })
  await expect(page.getByRole('alert')).toContainText('Not made: Hires fix')
  await expect(page.getByRole('alert')).toContainText('Out of memory.')
  await expect(hires(page)).toHaveText(/Hires fix is ready: 1 picture in Results\./)
  await expect(page.getByRole('status').filter({ hasText: /ready/ })).toHaveCount(1)

  jobs.push(job('here', 'finish', 'running'))
  await page.reload()
  await results(page)
  await expect(pill(page)).toBeVisible()
  end(jobs[3])
  await expect(pill(page)).toHaveCount(0)
  await expect(hires(page)).toHaveCount(0)
})

test('[VIDEO-190] a video of a size that is not offered gives its own size back, for its model alone', async ({ page, request }) => {
  const { video } = await (await request.get('/nyxdiffusion/options')).json()
  const words = video.models.filter((one: { family: string }) => !video.families[one.family].pictureNeeded && !video.families[one.family].motion && !video.families[one.family].sizes)
  const [model, other] = [words[0], words.find((one: { family: string }) => one.family !== words[0].family)]
  expect(video.sizes.some((one: { width: number; height: number }) => one.width === 768 && one.height === 768)).toBe(false)
  expect((await request.post('/nyxdiffusion/video', { data: { model: model.name, prompt: 'a square bay', width: 768, height: 768, seconds: 2, count: 1, seed: 5 } })).ok()).toBe(true)
  await settled(request)
  await page.addInitScript(() => sessionStorage.getItem('begun') || (sessionStorage.setItem('begun', '1'), localStorage.removeItem('nyxdiffusion.video.form')))
  await open(page)
  await goTo(page, 'Video')
  await page.locator('[data-film]').first().click()
  await page.getByRole('button', { name: 'Use its prompt and settings' }).click()
  await expect(notice(page)).toContainText('Prompt and settings taken.')
  const size = page.getByRole('combobox', { name: 'Resolution' })
  await expect(size).toHaveText(/768×768/)
  // There after a reload too, and gone from the list of another model.
  await page.reload()
  await goTo(page, 'Video')
  await expect(size).toHaveText(/768×768/)
  if (!other) return
  await page.getByLabel('Video to make').getByRole('combobox', { name: 'Model', exact: true }).click()
  await page.getByRole('option', { name: other.name }).click()
  await expect(size).not.toHaveText(/768×768/)
})

test('[UI-122] everything goes off the tray by one request, and comes back by one', async ({ page, request }) => {
  for (const { id } of (await (await request.get('/nyxdiffusion/library')).json()).tray) await request.post('/nyxdiffusion/mark', { data: { id, picked: false } })
  await makeSheet(request, 'many boats', 6)
  const ids = (await sheets(request))[0].pictures.map((picture: { id: string }) => picture.id)
  for (const id of ids) await request.post('/nyxdiffusion/mark', { data: { id, picked: true } })
  const asked: { ids?: string[]; picked?: boolean }[] = []
  page.on('request', (one) => one.url().endsWith('/nyxdiffusion/mark') && asked.push(one.postDataJSON()))
  await open(page)
  const tray = async () => (await (await request.get('/nyxdiffusion/library')).json()).tray.map((one: { id: string }) => one.id).sort()
  await page.getByRole('button', { name: 'Clear the tray' }).click()
  await page.getByRole('menuitem', { name: /^Remove drafts from tray/ }).click()
  await expect(notice(page)).toContainText('Removed 6 pictures from the tray.')
  expect(await tray()).toEqual([])
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await expect.poll(tray).toEqual([...ids].sort())
  expect(asked.map((one) => [one.ids?.length, one.picked])).toEqual([[6, false], [6, true]])
  await expect(page.getByRole('button', { name: 'Clear the tray' })).toBeVisible()
})
