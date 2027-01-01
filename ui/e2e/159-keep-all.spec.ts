import { writeFileSync } from 'node:fs'

import { expect, test, type Page } from '@playwright/test'

import { goTo, makeSheet, open, results } from './helpers'

// Every draft is kept, as in a new library: no warning that something will be deleted, and the one offer to clear
// the old ones once they take a noticeable share of the disk.

test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

/** The library as one that keeps every batch; `ask`: old drafts take much of the disk, until it is answered. */
async function keepsAll(page: Page, ask: boolean) {
  const answered: string[] = []
  await page.route(/\/nyxdiffusion\/library(\?|$)/, async (route) => {
    const answer = await route.fetch()
    await route.fulfill({ response: answer, json: { ...(await answer.json()), keep: 0 } })
  })
  await page.route('**/nyxdiffusion/storage/room', (route) => route.fulfill({ json: { ask: ask && !answered.length, drafts: 4100, bytes: 61e9 } }))
  await page.route('**/nyxdiffusion/storage/room/seen', (route) => {
    answered.push(route.request().method())
    return route.fulfill({ json: { ask: false } })
  })
  return answered
}
const offer = (page: Page) => page.getByRole('status', { name: 'Old drafts' })

test('[SAFE-052] the clearing of old drafts is offered once, and either answer ends it', async ({ page }) => {
  const answered = await keepsAll(page, true)
  await open(page)
  await expect(offer(page)).toContainText('Old drafts you did not pick take')
  await offer(page).getByRole('button', { name: 'Open Storage' }).click()
  await expect(page.getByRole('heading', { name: 'Keep the drafts of' })).toBeVisible()
  await expect(offer(page)).toHaveCount(0)
  expect(answered).toEqual(['POST'])
  await page.reload()
  await goTo(page, 'Generate')
  await expect(offer(page)).toHaveCount(0)

  answered.length = 0
  await page.reload()
  await offer(page).getByRole('button', { name: 'Close the message' }).click()
  await expect(offer(page)).toHaveCount(0)
  await expect.poll(() => answered).toEqual(['POST'])
})

test('[SAFE-051] where every draft is kept nothing says that one will be deleted', async ({ page, request }) => {
  await makeSheet(request, 'a lamp')
  await keepsAll(page, false)
  await open(page)
  await results(page)
  const history = page.getByRole('button', { name: /^Batch history/ })
  await expect(history).toHaveAccessibleName(/^Batch history · \d+$/)
  await history.click()
  await expect(page.getByRole('dialog', { name: 'Batch history' })).toContainText('Automatic cleanup of drafts is off.')
  await expect(page.locator('[data-leaving]')).toHaveCount(0)
  await expect(page.locator('main')).not.toContainText('the next generation deletes')
  await expect(offer(page)).toHaveCount(0)
})

for (const [language, size] of [['en', { width: 960, height: 520 }], ['ru', { width: 960, height: 520 }], ['zh-CN', { width: 1600, height: 950 }]] as const)
  for (const theme of ['dark', 'light'] as const)
    test(`[SAFE-052] the offer fits its place (${language}, ${theme})`, async ({ page }, info) => {
      await keepsAll(page, true)
      await page.setViewportSize(size)
      await page.addInitScript(([language, theme]) => {
        localStorage.setItem('nyxdiffusion.language', language)
        localStorage.setItem('nyxdiffusion.theme', theme)
      }, [language, theme])
      await page.goto('/')
      const shown = page.locator('[role=status]').filter({ has: page.locator('button') }).filter({ hasText: /GB|ГБ/ })
      await expect(shown).toBeVisible()
      const box = (await shown.boundingBox())!
      expect(box.x).toBeGreaterThanOrEqual(0)
      expect(box.x + box.width).toBeLessThanOrEqual(size.width)
      expect(await shown.evaluate((one) => one.scrollWidth <= one.clientWidth + 1)).toBe(true)
      writeFileSync(info.outputPath('offer.png'), await page.screenshot())
    })
