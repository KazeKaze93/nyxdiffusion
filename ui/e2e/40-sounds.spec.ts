import { readFileSync } from 'node:fs'

import { expect, test, type Page } from '@playwright/test'

import { current, open, settled } from './helpers'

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
  await page.getByRole('button', { name: 'Compose', exact: true }).click()
  await page.locator('aside').getByLabel('Your own words').fill(prompt)
  await page.locator('aside input[type=number]').fill('1')
  await page.getByRole('button', { name: /^Make a sheet of 1$/ }).click()
  await expect(current(page)).toHaveText('Pick')
}

test('off at first: nothing played, but each can be tried at the volume set', async ({ page, request }) => {
  await listen(page)
  await open(page)
  await makeOne(page, 'a quiet lake')
  await settled(request)
  await expect(page.getByRole('button', { name: /: press to pick$/ })).toHaveCount(1)
  await page.getByRole('button', { name: /: press to pick$/ }).first().click()
  await page.waitForTimeout(1500)
  expect(await played(page)).toEqual([])

  await openSounds(page)
  const on = page.getByRole('switch')
  await expect(on).not.toBeChecked()
  await expect(page.getByText('50%', { exact: true })).toBeVisible()
  const list = page.getByRole('list', { name: 'The sounds' })
  await expect(list.getByRole('listitem')).toHaveText(['A job doneTry', 'A job failedTry', 'A picture pickedTry', 'Something keptTry'])
  await list.getByRole('button', { name: 'Try: A job failed' }).click()
  await list.getByRole('button', { name: 'Try: Something kept' }).click()
  expect(await played(page)).toEqual([['/nyxdiffusion/static/sounds/failed.wav', 0.5], ['/nyxdiffusion/static/sounds/keep.wav', 0.5]])
  // The files are served as sound.
  for (const name of ['done', 'failed', 'pick', 'keep']) {
    const answer = await request.get(`/nyxdiffusion/static/sounds/${name}.wav`)
    expect(answer.ok()).toBe(true)
    expect(answer.headers()['content-type']).toBe('audio/wav')
    expect((await answer.body()).subarray(0, 4).toString()).toBe('RIFF')
  }
})

test('on: a sheet done and a pick are heard; the switch and volume kept after a reload; at 0 nothing', async ({ page, request }) => {
  await listen(page)
  await open(page)
  await openSounds(page)
  await page.getByRole('switch').click()
  const volume = page.getByRole('slider')
  await volume.focus()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  await expect(page.getByText('60%', { exact: true })).toBeVisible()
  await page.reload()
  await openSounds(page)
  await expect(page.getByRole('switch')).toBeChecked()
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
  await expect(page.getByText('0%', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Try: A job done' }).click()
  expect(await names(page)).toEqual(['done', 'pick'])
  await page.keyboard.press('End')
  await page.getByRole('switch').click()
  await expect(page.getByRole('switch')).not.toBeChecked()
})

test('a job that fails is heard; jobs already over when the page opens and one cancelled are not', async ({ page }) => {
  await listen(page)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await page.addInitScript(() => (globalThis as any).localStorage.setItem('nyxdiffusion.sounds', JSON.stringify({ on: true, volume: 2 })))
  const job = (id: string, state: string) => ({ id, kind: 'sheet', state, total: 1, done: 0, progress: 0, error: state === 'failed' ? 'broke' : '', pictures: [], sheet: '' })
  let asked = 0
  await page.route('**/nyxdiffusion/jobs', (route) => {
    asked++
    const first = asked === 1
    route.fulfill({ json: { jobs: [job('old', 'done'), job('gone', 'failed'), job('a', first ? 'running' : 'failed'), job('b', first ? 'waiting' : 'cancelled')] } })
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
