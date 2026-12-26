import { expect, test } from '@playwright/test'

import { makeSheet, sheets } from './helpers'
import { outOfReach } from './look'

// The page in the room a small or enlarged screen leaves it, taskbar and title bar taken off:
// 1920×1080 at 150 % in Windows, and 1366×768 at 125 %. Every control must be reachable.
const ROOMS = [
  { name: '1080p at 150 %', width: 1280, height: 640, scale: 1.5 },
  { name: '768p at 125 %', width: 1093, height: 535, scale: 1.25 },
]
const SHOTS = process.env.NYXD_SHOTS

for (const room of ROOMS)
  for (const code of ['en', 'ru', 'zh-CN'])
    test(`[UI-003] ${room.name}, ${code}: every control of every station can be reached`, async ({ browser, request }) => {
      if (!(await sheets(request)).length) await makeSheet(request, 'a harbour at dawn', 4)
      // Fix and Letter open for a picked picture.
      const [{ pictures }] = await sheets(request)
      expect((await request.post('/nyxdiffusion/mark', { data: { id: pictures[0].id, picked: true } })).ok()).toBe(true)
      const context = await browser.newContext({ viewport: { width: room.width, height: room.height }, deviceScaleFactor: room.scale, reducedMotion: 'reduce' })
      const page = await context.newPage()
      await page.addInitScript((code) => (globalThis as unknown as { localStorage: Storage }).localStorage.setItem('nyxdiffusion.language', code), code)
      await page.goto('/nyxdiffusion/ui')
      const rail = page.locator('nav').first()
      await expect(rail.locator('[aria-current]').first()).toBeVisible()
      const wrong: string[] = []
      const look = async (name: string) => {
        await page.waitForTimeout(400)
        wrong.push(...(await outOfReach(page)).map((one) => `${name}: ${one}`))
        if (SHOTS) await page.screenshot({ path: `${SHOTS}/${code}-${room.height}-${name.replace(/\W+/g, '_') || 'x'}.png` })
      }
      page.setDefaultTimeout(8_000)
      const stations = rail.locator('[data-group] button:not([aria-haspopup]):not(:disabled)')
      for (let at = 0; at < (await stations.count()); at += 1) {
        await stations.nth(at).click()
        await look(`place ${at}`)
        if (at) continue
        const middle = page.locator('[data-middle] [role=radio]')
        await middle.last().click()
        await look('results')
        await middle.first().click()
      }
      // The places folded into "More": there is no room for them in a low window.
      const more = rail.locator('> button[aria-haspopup]').first()
      await more.click()
      const kept = page.getByRole('menuitem')
      const count = await kept.count()
      expect(count).toBeGreaterThan(3)
      for (let one = 0; one < count; one += 1) {
        if (one) await more.click()
        await kept.nth(one).click()
        await look(`kept ${one}`)
      }
      await rail.locator('> button').last().click()
      await look('settings')
      expect(wrong).toEqual([])
      await context.close()
    })

// Seen in the program's own window at 150 %: one saved as 1440×900 has 960×600 there, the least it may be.
test('[UI-011] the narrowest window: a tray of three groups folds into one, a long heading of a batch leaves its menu in reach', async ({ page, request }) => {
  if (!(await sheets(request)).length) await makeSheet(request, 'a harbour at dawn', 4)
  const [{ pictures }] = await sheets(request)
  await page.route('**/nyxdiffusion/library', async (route) => {
    const answer = await route.fetch()
    const many = (count: number, state: string, more: object) => Array.from({ length: count }, (_, index) => ({ ...pictures[0], ...more, id: `${state}-${index}`, picked: true }))
    const tray = [...many(12, 'draft', { final: '' }), ...many(1, 'finished', { final: pictures[0].id, last: 'finished' }), ...many(18, 'fixed', { final: pictures[0].id, last: 'fixed' })]
    // The oldest batch says besides what the next generation deletes of it: the longest heading there is.
    const { sheets: made, ...rest } = await answer.json()
    const last = made[made.length - 1]
    await route.fulfill({ response: answer, json: { ...rest, tray, keep: made.length, sheets: [...made.slice(0, -1), { ...last, deletable: 3 }] } })
  })
  const tray = page.locator('footer')
  for (const code of ['ru', 'en', 'zh-CN']) {
    await page.setViewportSize({ width: 960, height: 600 })
    await page.goto('/nyxdiffusion/ui')
    await page.evaluate(`localStorage.setItem('nyxdiffusion.language', '${code}')`)
    await page.reload()
    // The short words of the other languages leave the groups their room.
    if (code === 'ru') await expect(tray.getByRole('group')).toHaveCount(1)
    else await expect(tray.getByRole('group').first()).toBeVisible()
    await page.waitForTimeout(400)
    expect(await outOfReach(page), code).toEqual([])
    if (code === 'ru') {
      // All of them are behind the one button.
      await tray.getByRole('group').getByRole('button', { name: 'Все 31' }).click()
      await expect(page.locator('[data-tray-panel]')).toContainText('31')
      await page.keyboard.press('Escape')
    }
    // With room again they stand in their groups, as before.
    await page.setViewportSize({ width: 1600, height: 900 })
    await expect(tray.getByRole('group')).toHaveCount(3)
    expect(await outOfReach(page), `${code}, wide`).toEqual([])
  }
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})

test('[UI-035] in a window of 960 × 600 the results and the tools of Fix do not slide sideways', async ({ playwright, request, baseURL }) => {
  // Scroll bars take their room in the program's window; the browser of the tests hides them.
  const browser = await playwright.chromium.launch({ ignoreDefaultArgs: ['--hide-scrollbars'] })
  const page = await browser.newPage({ baseURL })
  // What a window kept as 1440 × 900 is at 150 % in Windows. A batch with a long prompt, its pictures large.
  await makeSheet(request, 'a girl in a red scarf with a black cat under a street lamp, snow falling at night, long shot', 2)
  for (const seed of ['one', 'another', 'a third']) await makeSheet(request, seed, 1)
  await makeSheet(request, 'the newest one', 2)
  expect((await request.post('/nyxdiffusion/mark', { data: { id: (await sheets(request))[0].pictures[0].id, picked: true } })).ok()).toBe(true)
  await page.setViewportSize({ width: 960, height: 600 })
  // Batches of days ago: the heading of a row of single pictures has two dates then.
  await page.route('**/nyxdiffusion/library', async (route) => {
    const answer = await route.fetch()
    const body = (await answer.json()) as { sheets: { created: number }[] }
    body.sheets.forEach((one, place) => (one.created -= 86400 * 3 + place * 60))
    await route.fulfill({ response: answer, json: body })
  })
  await page.addInitScript(() => (globalThis as unknown as { localStorage: Storage }).localStorage.setItem('nyxdiffusion.language', 'ru'))
  await page.goto('/nyxdiffusion/ui')
  const sideways = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('body *')]
        .filter((one) => /auto|scroll/.test(getComputedStyle(one).overflowX) && one.clientWidth > 0 && one.scrollWidth > one.clientWidth)
        .map((one) => `${one.tagName} ${one.getAttribute('aria-label') ?? one.className}: ${one.scrollWidth} in ${one.clientWidth}`),
    )
  const stations = page.locator('nav').first().locator('[data-group] button:not([aria-haspopup]):not(:disabled)')
  await stations.first().click()
  await page.locator('[data-middle] [role=radio]').last().click()
  await expect(page.locator('main [data-tile]').first()).toBeVisible()
  for (const size of ['Авто', 'S', 'M', 'L']) {
    await page.getByRole('group', { name: 'Размер плиток' }).getByText(size, { exact: true }).click()
    await page.waitForTimeout(200)
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/s_${size.replace('Авто', 'auto')}.png` })
    expect.soft(await sideways(), size).toEqual([])
  }
  await stations.nth(1).click()
  await expect(page.locator('header').first()).toContainText('Анатомия')
  await page.waitForTimeout(300)
  expect.soft(await sideways(), 'Fix').toEqual([])
  await browser.close()
})
