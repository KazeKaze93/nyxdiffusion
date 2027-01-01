import { expect, test, type Page } from '@playwright/test'

import { goTo, makeSheet, open, results, settled, sheets } from './helpers'

// The queue in the top bar: what is made, what waits, whose it is, and taking it out.

test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

const job = (id: string, kind: string, state: string, more = {}) => ({
  id, kind, state, total: 1, done: 0, progress: state === 'running' ? 0.4 : 0, error: '', pictures: [], sheet: `sheet-${id}`, label: '', words: '', tries: false, ...more,
})
type Made = ReturnType<typeof job>

/** The server's queue, held still: what is asked of it is kept. */
async function queueOf(page: Page, jobs: Made[]) {
  const asked: { job?: string; waiting?: string[] }[] = []
  await page.route('**/nyxdiffusion/jobs', (route) => route.fulfill({ json: { jobs } }))
  await page.route('**/nyxdiffusion/jobs/cancel', (route) => {
    const body = route.request().postDataJSON()
    asked.push(body)
    const ended = jobs.filter((one) => (body.waiting ? body.waiting.includes(one.id) && one.state === 'waiting' : one.id === body.job))
    for (const one of ended) one.state = 'cancelled'
    return route.fulfill({ json: body.waiting ? { jobs: ended } : { job: ended[0] } })
  })
  return asked
}
const FILM = () => job('film', 'video', 'running', { label: 'Video', words: 'a harbour at dusk' })
const pill = (page: Page) => page.getByRole('button', { name: /^Queue: / })
const list = (page: Page) => page.getByRole('dialog', { name: 'Queue' })

test('[GEN-099] the queue is seen from every station: what is made and what waits, whose it is, each with its own words', async ({ page }) => {
  await queueOf(page, [
    FILM(),
    job('one', 'sheet', 'waiting', { total: 4, words: 'a lighthouse' }),
    job('two', 'repaint', 'waiting', { words: 'a paper boat' }),
    job('three', 'sheet', 'waiting', { words: 'a fox', tries: true }),
    job('quiet', 'prepare', 'waiting'),
  ])
  await open(page)
  for (const station of ['Generate', 'Library', 'Settings', 'Recipes']) {
    await goTo(page, station)
    await expect(pill(page)).toHaveText('40%+3')
  }
  await pill(page).click()
  const rows = list(page).getByRole('listitem')
  await expect(rows).toHaveCount(4)
  await expect(rows.nth(0)).toContainText(/Video.*a harbour at dusk/)
  await expect(rows.nth(1)).toContainText(/Picture.*Generate.*4.*a lighthouse/)
  await expect(rows.nth(2)).toContainText(/Inpaint.*Fix.*a paper boat/)
  await expect(rows.nth(3)).toContainText(/Picture.*Merge.*a fox/)
})

test('[GEN-100] one waiting job is taken out, all of them too, and what is being made goes on', async ({ page }) => {
  const asked = await queueOf(page, [FILM(), ...['one', 'two', 'three'].map((id) => job(id, 'sheet', 'waiting', { words: `words ${id}` }))])
  await open(page)
  await pill(page).click()
  await list(page).getByRole('button', { name: 'Remove from the queue: words two' }).click()
  await expect(list(page).getByRole('list', { name: 'Waiting' }).getByRole('listitem')).toHaveCount(2)
  // [GEN-259] All of them only after a question that says how many; `Keep them` takes none out.
  await list(page).getByRole('button', { name: 'Remove all waiting' }).click()
  const question = list(page).getByRole('group', { name: 'Remove all waiting' })
  await expect(question).toContainText('Remove the 2 jobs that wait? What is being made goes on.')
  await expect(question.getByRole('button', { name: 'Keep them' })).toBeFocused()
  await question.getByRole('button', { name: 'Keep them' }).click()
  await expect(question).toHaveCount(0)
  await expect(list(page).getByRole('listitem')).toHaveCount(3)
  expect(asked).toEqual([{ waiting: ['two'] }])
  await list(page).getByRole('button', { name: 'Remove all waiting' }).click()
  await question.getByRole('button', { name: 'Remove 2' }).click()
  await expect(list(page).getByRole('listitem')).toHaveCount(1)
  await expect(pill(page)).toHaveText('40%')
  expect(asked).toEqual([{ waiting: ['two'] }, { waiting: ['one', 'three'] }])
  // The one at work has a button of its own.
  await list(page).getByRole('button', { name: 'Stop' }).click()
  await expect(pill(page)).toHaveCount(0)
  expect(asked.at(-1)).toEqual({ job: 'film' })
})

test('[GEN-101] Cancel beside Generate is for what was asked for there: a film of another station goes on', async ({ page, request }) => {
  await makeSheet(request, 'made before', 1)
  const jobs = [FILM()]
  const asked = await queueOf(page, jobs)
  await open(page)
  await goTo(page, 'Generate')
  await expect(pill(page)).toBeVisible()
  const cancel = page.getByRole('button', { name: 'Cancel', exact: true })
  await expect(cancel).toHaveCount(0)
  jobs.push(job('one', 'sheet', 'waiting', { words: 'the first' }), job('two', 'sheet', 'waiting', { words: 'the last' }))
  await expect(cancel).toHaveAttribute('title', /the last/)
  await cancel.click()
  await expect(cancel).toHaveAttribute('title', /the first/)
  expect(asked).toEqual([{ waiting: ['two'] }])
  // Its own batch at work goes before those that wait.
  jobs[0].state = 'done'
  jobs[1].state = 'running'
  await expect(cancel).toHaveAttribute('title', /^Stops: /)
  await cancel.click()
  await expect.poll(() => asked.at(-1)).toEqual({ job: 'one' })
})

test('[PLOT-013] a comparison of Merge is named so, and Cancel at X/Y/Z plot is never for it', async ({ page }) => {
  const jobs = [job('row', 'matrix', 'running', { total: 5, words: 'a fox', tries: true })]
  const asked = await queueOf(page, jobs)
  await open(page)
  await pill(page).click()
  await expect(list(page).getByRole('listitem')).toContainText(/Compare.*Merge.*a fox/)
  await page.keyboard.press('Escape')
  await goTo(page, 'X/Y/Z plot')
  const cancel = page.getByRole('button', { name: 'Cancel', exact: true })
  await expect(page.getByRole('button', { name: /^Generate/ }).last()).toBeVisible()
  await expect(cancel).toHaveCount(0)
  jobs.push(job('plot', 'matrix', 'waiting', { total: 4, words: 'a boat' }))
  await cancel.click()
  await expect(cancel).toHaveCount(0)
  expect(asked).toEqual([{ waiting: ['plot'] }])
  await expect(pill(page)).toBeVisible()
})

test('[GEN-102] a batch that waits stands in Results with its own words and size, and is taken out there', async ({ page }) => {
  const asked = await queueOf(page, [FILM(), job('one', 'sheet', 'waiting', { words: 'a lighthouse', width: 512, height: 1024 })])
  await open(page)
  await goTo(page, 'Generate')
  await page.getByLabel('Prompt', { exact: true }).fill('something else by now')
  await results(page)
  const batch = page.locator('[data-sheet="sheet-one"]')
  await expect(batch.getByRole('heading')).toHaveText('a lighthouse')
  await batch.getByRole('button', { name: 'Remove from the queue: a lighthouse' }).click()
  await expect(batch).toHaveCount(0)
  expect(asked).toEqual([{ waiting: ['one'] }])
})

test('[GEN-103] the server itself: the words as written, one waiting batch dropped, the others made', async ({ request }) => {
  const { settings } = await (await request.get('/nyxdiffusion/options')).json()
  const ask = async (prompt: string, count: number) =>
    (await (await request.post('/nyxdiffusion/sheet', { data: { request: { ...settings, prompt, count, cards: [], refs: [], controls: [], regions: null } } })).json()).job.id as string
  const ids = [await ask('the first', 8), await ask('the second', 1), await ask('the third', 1)]
  const answer = await (await request.post('/nyxdiffusion/jobs/cancel', { data: { waiting: [ids[0], ids[1]] } })).json()
  const dropped = answer.jobs.map((one: { id: string }) => one.id)
  expect(dropped).toContain(ids[1])
  await settled(request)
  const { jobs } = await (await request.get('/nyxdiffusion/jobs')).json()
  const of = (id: string) => jobs.find((one: { id: string }) => one.id === id)
  expect(of(ids[1])).toMatchObject({ state: 'cancelled', words: 'the second' })
  expect(of(ids[2])).toMatchObject({ state: 'done', words: 'the third', width: settings.width })
})

test('[GEN-104] a job that failed among others is told by its own words, until something new is asked for or it is closed', async ({ page }) => {
  const jobs = [
    job('one', 'sheet', 'failed', { words: 'a glass teapot', error: 'The engine stopped while this was being made.' }),
    job('two', 'sheet', 'done', { words: 'a paper crane' }),
    job('ready', 'prepare', 'done'),
  ]
  await queueOf(page, jobs)
  await open(page)
  const said = page.getByRole('alert').filter({ hasText: 'Not made' })
  await expect(said).toHaveText('Not made: Picture “a glass teapot”. The engine stopped while this was being made.')
  await said.getByRole('button').click()
  await expect(said).toHaveCount(0)
  // Another failure is told again, with long words cut; asked for since, it is not.
  jobs.push(job('three', 'video', 'failed', { words: 'x'.repeat(200), error: 'Out of memory.' }))
  await page.reload()
  await expect(said).toContainText(`Video “${'x'.repeat(60)}…”. Out of memory.`)
  for (const one of jobs) Object.assign(one, { passed: true })
  await page.reload()
  await expect(page.getByRole('navigation', { name: 'Stations' })).toBeVisible()
  await expect(said).toHaveCount(0)
})

test('[GEN-117] a failed job is told after the error that covers it, and each reason of several failed jobs in its turn', async ({ page }) => {
  const LOST = 'The engine stopped while this was being made.'
  const jobs = [
    job('one', 'sheet', 'failed', { words: 'a glass teapot', error: LOST }),
    job('two', 'sheet', 'failed', { words: 'a paper crane', error: 'Out of memory.' }),
    job('three', 'video', 'failed', { words: 'a harbour', error: LOST }),
    job('four', 'sheet', 'running', { words: 'a fox' }),
  ]
  await queueOf(page, jobs)
  await page.route('**/nyxdiffusion/sheet', (route) => route.fulfill({ status: 400, json: { error: 'The disk is full.' } }))
  await open(page)
  await goTo(page, 'Generate')
  await page.getByLabel('Prompt', { exact: true }).fill('a lighthouse')
  await page.getByRole('button', { name: /^Add \d+ to the queue/ }).last().click()
  const said = page.getByRole('alert')
  const close = () => said.getByRole('button', { name: 'Close the message' }).click()
  await expect(said).toContainText('The disk is full.')
  await close()
  await expect(said).toContainText(`Not made: Video “a harbour” and 1 more. ${LOST}`)
  await close()
  await expect(said).toContainText('Not made: Picture “a paper crane”. Out of memory.')
  await close()
  await expect(said).toHaveCount(0)
  // The same reason once more is a new failure.
  Object.assign(jobs[3], { state: 'failed', error: LOST })
  await expect(said).toContainText(`Not made: Picture “a fox”. ${LOST}`)
})

for (const [code, rail, names] of [
  ['en', 'Stations', ['Generate', 'Fix', 'X/Y/Z plot', 'Letter', 'Video', 'Audio', '3D']],
  ['ru', 'Разделы', ['Генерация', 'Правка', 'X/Y/Z plot', 'Надписи', 'Видео', 'Аудио', '3D']],
  ['zh-CN', '功能区', ['生成', '修复', 'X/Y/Z 图表', '文字', '视频', '音频', '3D']],
] as const)
  test(`[UI-116] the message of a failed job leaves the main button of every station free in the smallest window, ${code}`, async ({ page, request }) => {
    await makeSheet(request, 'a picture to work on', 1)
    await request.post('/nyxdiffusion/mark', { data: { id: (await sheets(request))[0].pictures[0].id, picked: true } })
    await page.addInitScript((code) => localStorage.setItem('nyxdiffusion.language', code), code)
    await page.setViewportSize({ width: 960, height: 520 })
    await queueOf(page, [job('one', 'sheet', 'failed', { words: 'a glass teapot on a wooden table by the window, steam, morning light', error: 'The engine ran out of memory. Make fewer pictures at once, or a smaller size, or close the other programs that use the graphics card.' })])
    await page.goto('/nyxdiffusion/ui')
    const said = page.getByRole('alert').filter({ hasText: 'The engine ran out of memory.' })
    let seen = 0
    for (const name of names) {
      await page.getByRole('navigation', { name: rail }).getByRole('button', { name, exact: true }).first().click()
      await expect(said).toBeVisible()
      const free = () =>
        page.evaluate(() => {
          const mains = [...document.querySelectorAll<HTMLElement>('button[data-slot=button].bg-primary')].filter((one) => one.getBoundingClientRect().width > 0)
          const under = mains.filter((one) => {
            const box = one.getBoundingClientRect()
            return [0.02, 0.5, 0.98].some((share) => document.elementFromPoint(box.left + box.width * share, box.top + box.height / 2)?.closest('[role=alert]'))
          })
          return { mains: mains.length, under: under.map((one) => one.innerText) }
        })
      await expect.poll(async () => (await free()).under, { message: name }).toEqual([])
      seen += (await free()).mains
      const box = (await said.boundingBox())!
      expect(box.x >= 0 && box.y >= 0 && box.x + box.width <= 960 && box.y + box.height <= 520, name).toBe(true)
      if (process.env.NYXD_SHOTS) await page.screenshot({ path: `${process.env.NYXD_SHOTS}/${code}-${names.indexOf(name as never)}.png` })
    }
    expect(seen).toBeGreaterThan(4)
  })
