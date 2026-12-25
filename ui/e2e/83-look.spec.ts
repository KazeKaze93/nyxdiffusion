import { expect, test } from '@playwright/test'

import { goTo, makeSheet, open, sheets } from './helpers'
import { unclear } from './look'

// What the eye would catch at every station, in both themes and the longest languages: words too
// pale to read, and words cut off with nothing that says them in full.
const SHOTS = process.env.NYXD_SHOTS

for (const theme of ['light', 'dark'])
  for (const code of ['en', 'ru', 'zh-CN'])
    test(`[UI-004] ${theme}, ${code}: every word can be read`, async ({ browser, request }) => {
      if (!(await sheets(request)).length) await makeSheet(request, 'a harbour at dawn', 4)
      const [{ pictures }] = await sheets(request)
      expect((await request.post('/nyxdiffusion/mark', { data: { id: pictures[0].id, picked: true } })).ok()).toBe(true)
      const context = await browser.newContext({ viewport: { width: 1440, height: 860 }, reducedMotion: 'reduce' })
      const page = await context.newPage()
      await page.addInitScript(`localStorage.setItem('nyxdiffusion.language', '${code}'); localStorage.setItem('nyxdiffusion.theme', '${theme}')`)
      await page.goto('/nyxdiffusion/ui')
      const rail = page.locator('nav').first()
      await expect(rail.locator('[aria-current]').first()).toBeVisible()
      page.setDefaultTimeout(8_000)
      const wrong: string[] = []
      const look = async (name: string) => {
        await page.waitForTimeout(350)
        wrong.push(...(await unclear(page)).map((one) => `${name}: ${one}`))
        if (SHOTS) await page.screenshot({ path: `${SHOTS}/${theme}-${code}-${name.replace(/\W+/g, '_')}.png` })
      }
      const stations = rail.locator('button:not([aria-haspopup]):not(:disabled)')
      const count = await stations.count()
      expect(count).toBeGreaterThan(5)
      for (let at = 0; at < count; at += 1) {
        await stations.nth(at).click()
        await look(`place ${at}`)
        const middle = page.locator('[data-middle] [role=radio]')
        if (at || !(await middle.count())) continue
        await middle.last().click()
        await look('results')
        await middle.first().click()
      }
      const more = rail.locator('> button[aria-haspopup]').first()
      if (await more.count()) {
        await more.click()
        const kept = page.getByRole('menuitem')
        const rows = await kept.count()
        for (let one = 0; one < rows; one += 1) {
          if (one) await more.click()
          await kept.nth(one).click()
          await look(`kept ${one}`)
        }
      }
      expect([...new Set(wrong)]).toEqual([])
      await context.close()
    })

test('[UI-010] a long prompt cut in the folded Full prompt is said whole by its tip', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  const prompt = page.locator('aside').last().getByLabel('Prompt', { exact: true })
  const words = 'a lighthouse at dusk over a rough sea, a small red boat under it, long shadows, warm light'
  await prompt.fill(words)
  const folded = page.locator('aside').last().getByRole('button', { name: /^Full prompt/ })
  await expect(folded).toContainText(words)
  expect(await unclear(page)).toEqual([])
  await expect(folded.getByText(words)).toHaveAttribute('title', words)
  await prompt.fill('')
})
