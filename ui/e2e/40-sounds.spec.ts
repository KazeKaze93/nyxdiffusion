import { readFileSync } from 'node:fs'

import { expect, test, type Page } from '@playwright/test'

import { current, onResults, open, settled } from './helpers'

// The page's sounds (ui/src/lib/sounds.ts, soundEvents.ts; a theme's own in
// app/server/src/themes.rs): off until switched on, a volume, each tried out in Settings; a job
// done or failed, a picture picked. What is played is read from a stand-in for the media element's
// play(), which keeps each address and volume.
test.describe.configure({ mode: 'serial' })

async function listen(page: Page) {
  await page.addInitScript(() => {
    const played: [string, number][] = []
    ;(globalThis as unknown as Record<string, unknown>).__played = played
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const page = globalThis as any
    page.HTMLMediaElement.prototype.play = function (this: { src: string; volume: number }) {
      played.push([this.src.replace(page.location.origin, ''), this.volume])
      return Promise.resolve()
    }
  })
}

const played = (page: Page) => page.evaluate(() => (globalThis as unknown as { __played: [string, number][] }).__played)
const names = async (page: Page) => (await played(page)).map(([address]) => address.match(/sounds\/(\w+)\.wav$|name=(\w+)$/)?.slice(1).find(Boolean))

async function openSounds(page: Page) {
  // After a reload the page may open on Settings already; pressing it again would leave it.
  await expect(current(page)).toBeVisible()
  if (!(await page.getByRole('navigation', { name: 'Settings' }).isVisible())) await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Sounds' }).click()
}

async function makeOne(page: Page, prompt: string) {
  await page.getByRole('button', { name: 'Generate', exact: true }).click()
  await page.locator('aside').getByLabel('Prompt', { exact: true }).fill(prompt)
  await page.locator('aside [aria-label="Batch count"]').fill('1')
  await page.getByRole('button', { name: /^Generate 1$/ }).click()
  await onResults(page)
}

test('off at first: nothing played, but each can be tried at the volume set', async ({ page, request }) => {
  // A job of an earlier file still running would be heard here.
  await settled(request)
  await listen(page)
  await open(page)
  await makeOne(page, 'a quiet lake')
  await settled(request)
  const newest = page.locator('main section').first().getByRole('button', { name: /: press to pick$/ })
  await expect(newest).toHaveCount(1)
  await newest.click()
  await page.waitForTimeout(1500)
  expect(await played(page)).toEqual([])

  await openSounds(page)
  const on = page.getByRole('switch', { name: 'Play sounds' })
  await expect(on).not.toBeChecked()
  await expect(page.getByText('50%', { exact: true })).toBeVisible()
  const list = page.getByRole('list', { name: 'The sounds' })
  await expect(list.getByRole('listitem')).toHaveText(['A job doneTry', 'A job failedTry', 'A picture pickedTry', 'A file savedTry'])
  await list.getByRole('button', { name: 'Try: A job failed' }).click()
  await list.getByRole('button', { name: 'Try: A file saved' }).click()
  expect(await played(page)).toEqual([['/nyxdiffusion/static/sounds/failed.wav', 0.5], ['/nyxdiffusion/static/sounds/keep.wav', 0.5]])
  // The files are served as sound.
  for (const name of ['done', 'failed', 'pick', 'keep']) {
    const answer = await request.get(`/nyxdiffusion/static/sounds/${name}.wav`)
    expect(answer.ok()).toBe(true)
    expect(answer.headers()['content-type']).toBe('audio/wav')
    expect((await answer.body()).subarray(0, 4).toString()).toBe('RIFF')
  }
})

test('[UI-026] the end of a job only while another window is in front', async ({ page, request }) => {
  await settled(request)
  await listen(page)
  await page.addInitScript(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const page = globalThis as any
    page.__front = true
    page.document.hasFocus = () => page.__front
  })
  await open(page)
  await openSounds(page)
  const away = page.getByRole('switch', { name: 'The end of a job only while another window is in front' })
  await expect(away).toBeDisabled()
  await page.getByRole('switch', { name: 'Play sounds' }).click()
  await away.click()
  await makeOne(page, 'a stone bridge')
  await settled(request)
  await page.waitForTimeout(1500)
  expect(await names(page)).toEqual([])
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await page.evaluate(() => void ((globalThis as any).__front = false))
  await makeOne(page, 'a wooden bridge')
  await settled(request)
  await expect.poll(() => names(page)).toEqual(['done'])
  await openSounds(page)
  await away.click()
  await page.getByRole('switch', { name: 'Play sounds' }).click()
})

test('one event off: a pick is silent, a job done is still heard', async ({ page, request }) => {
  await settled(request)
  await listen(page)
  await open(page)
  await openSounds(page)
  await page.getByRole('switch', { name: 'Play sounds' }).click()
  await page.getByRole('switch', { name: 'Sound: A picture picked' }).click()
  await makeOne(page, 'a green kite')
  await settled(request)
  await expect.poll(() => names(page)).toEqual(['done'])
  await page.getByRole('button', { name: /: press to pick$/ }).first().click()
  await page.waitForTimeout(500)
  expect(await names(page)).toEqual(['done'])
  // As it was, for the tests after this one.
  await openSounds(page)
  await page.getByRole('switch', { name: 'Sound: A picture picked' }).click()
  await page.getByRole('switch', { name: 'Play sounds' }).click()
})

test('on: a sheet done and a pick are heard; the switch and volume kept after a reload; at 0 nothing', async ({ page, request }) => {
  // A job of an earlier file still running would be heard here.
  await settled(request)
  await listen(page)
  await open(page)
  await openSounds(page)
  await page.getByRole('switch', { name: 'Play sounds' }).click()
  const volume = page.getByRole('slider')
  await volume.focus()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  await expect(page.getByText('60%', { exact: true })).toBeVisible()
  await page.reload()
  await openSounds(page)
  await expect(page.getByRole('switch', { name: 'Play sounds' })).toBeChecked()
  await expect(page.getByText('60%', { exact: true })).toBeVisible()

  await makeOne(page, 'a red kite')
  await settled(request)
  await expect.poll(() => names(page)).toEqual(['done'])
  await page.getByRole('button', { name: /: press to pick$/ }).first().click()
  await expect.poll(() => names(page)).toEqual(['done', 'pick'])
  expect((await played(page)).map(([, loud]) => loud)).toEqual([0.6, 0.6])
  // Unpicking says nothing.
  await page.waitForTimeout(500)

  await openSounds(page)
  await page.getByRole('slider').focus()
  await page.keyboard.press('Home')
  // The volume's own number: a share of the job at work may stand on the station's sign too.
  await expect(page.getByRole('button').filter({ hasText: /^0%$/ })).toBeVisible()
  // No job may end meanwhile: what is heard from here is only the try.
  await settled(request)
  await page.waitForTimeout(1500)
  const heard = (await played(page)).length
  await page.getByRole('button', { name: 'Try: A job done' }).click()
  await page.waitForTimeout(300)
  expect((await played(page)).length).toBe(heard)
  await page.keyboard.press('End')
  await page.getByRole('switch', { name: 'Play sounds' }).click()
  await expect(page.getByRole('switch', { name: 'Play sounds' })).not.toBeChecked()
})

test('a job that fails is heard; jobs already over when the page opens, one cancelled and the engine’s own are not', async ({ page }) => {
  await listen(page)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await page.addInitScript(() => (globalThis as any).localStorage.setItem('nyxdiffusion.sounds', JSON.stringify({ on: true, volume: 2 })))
  const job = (id: string, state: string, kind = 'sheet') => ({ id, kind, state, total: 1, done: 0, progress: 0, error: state === 'failed' ? 'broke' : '', pictures: [], sheet: '' })
  let asked = 0
  await page.route('**/nyxdiffusion/jobs', (route) => {
    asked++
    const first = asked === 1
    // Work of the engine's own that nobody asked for says nothing either.
    const own = ['go_on', 'prepare', 'turbo'].map((kind) => job(kind, first ? 'running' : 'done', kind))
    route.fulfill({ json: { jobs: [job('old', 'done'), job('gone', 'failed'), job('a', first ? 'running' : 'failed'), job('b', first ? 'waiting' : 'cancelled'), ...own] } })
  })
  await open(page)
  await expect.poll(() => names(page), { timeout: 15_000 }).toEqual(['failed'])
  // A volume kept out of range is read as the loudest.
  expect((await played(page))[0][1]).toBe(1)
  await page.waitForTimeout(1500)
  expect(await names(page)).toEqual(['failed'])
})

test('a theme that brings sounds: its own played, the rest the app’s', async ({ page, request }) => {
  const { folder } = await (await request.get('/nyxdiffusion/themes')).json()
  const { mkdirSync, writeFileSync, rmSync } = await import('node:fs')
  const { join } = await import('node:path')
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'bells.json'), JSON.stringify({ name: 'Bells', base: 'dark', tokens: { primary: '#0ea5e9' }, sounds: { done: 'chime.wav', pick: 'nothing.wav' } }))
  writeFileSync(join(folder, 'chime.wav'), readFileSync(new URL('../public/sounds/pick.wav', import.meta.url)))
  try {
    const { themes } = await (await request.get('/nyxdiffusion/themes')).json()
    const bells = themes.find((one: { id: string }) => one.id === 'bells')
    expect(bells.sounds).toEqual(['done'])
    const sound = await request.get('/nyxdiffusion/themes/sound?id=bells&name=done')
    expect(sound.headers()['content-type']).toBe('audio/wav')
    expect((await request.get('/nyxdiffusion/themes/sound?id=bells&name=pick')).status()).toBe(404)
    expect((await request.get('/nyxdiffusion/themes/sound?id=..%2Fbells&name=done')).status()).toBe(404)

    await listen(page)
    await page.addInitScript((theme) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const store = (globalThis as any).localStorage
      store.setItem('nyxdiffusion.theme', 'own:bells')
      store.setItem('nyxdiffusion.theme.own', JSON.stringify(theme))
    }, bells)
    await open(page)
    await openSounds(page)
    const list = page.getByRole('list', { name: 'The sounds' })
    await expect(list.getByRole('listitem').first()).toContainText('A job done · from the theme')
    await expect(list.getByRole('listitem').nth(2)).not.toContainText('from the theme')
    await list.getByRole('button', { name: 'Try: A job done' }).click()
    await list.getByRole('button', { name: 'Try: A picture picked' }).click()
    expect((await played(page)).map(([address]) => address)).toEqual(['/nyxdiffusion/themes/sound?id=bells&name=done', '/nyxdiffusion/static/sounds/pick.wav'])
  } finally {
    rmSync(join(folder, 'bells.json'), { force: true })
    rmSync(join(folder, 'chime.wav'), { force: true })
  }
})

test('something kept is heard', async ({ page, request }) => {
  const { settings } = await (await request.get('/nyxdiffusion/options')).json()
  expect((await request.post('/nyxdiffusion/sheet', { data: { request: { ...settings, prompt: 'a lighthouse', count: 1, cards: [], refs: [] } } })).ok()).toBe(true)
  await settled(request)
  const { sheets } = await (await request.get('/nyxdiffusion/library')).json()
  const id = sheets[0].pictures[0].id as string
  expect((await request.post('/nyxdiffusion/mark', { data: { id, picked: true } })).ok()).toBe(true)
  await listen(page)
  await page.addInitScript(`window.localStorage.setItem('nyxdiffusion.sounds', JSON.stringify({ on: true, volume: 0.5 }))`)
  await page.addInitScript(`sessionStorage.setItem('nyxdiffusion.begun', '1'); window.localStorage.setItem('nyxdiffusion.station', JSON.stringify({ station: 'fix', fixing: '${id}' }))`)
  await open(page)
  await page.getByRole('group', { name: 'Tool of the Fix station' }).getByRole('button', { name: 'Relight', exact: true }).click()
  await page.getByRole('complementary', { name: 'Relight' }).getByRole('button', { name: 'Sunset' }).click()
  const keep = page.locator('header').getByRole('button', { name: 'Keep', exact: true })
  await expect(keep).toBeEnabled()
  expect(await names(page)).toEqual([])
  await keep.click()
  await expect.poll(() => names(page)).toEqual(['keep'])
})
