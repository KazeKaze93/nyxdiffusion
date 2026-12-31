import { expect, test } from '@playwright/test'

import { goTo, open, withTheModelInUse } from './helpers'

/* Clip skip is a matter of the encoders of SD 1.5, SD 2 and SDXL: with another model it is neither shown nor sent. */

test.beforeEach(({ request }) => withTheModelInUse(request))
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

for (const family of ['', 'anima']) {
  test(`[GEN-219] Clip skip of ${family || 'a checkpoint of SDXL'}`, async ({ page }) => {
    await page.route('**/nyxdiffusion/options', async (route) => {
      const answer = await route.fetch()
      const options = await answer.json()
      const setup = { kind: 'nyxdiffusion setup', version: 1, name: '', note: '', known: [], places: { request: { order: [], hidden: [] } } }
      const own = family ? { ...options.modelDefaults, [options.model]: { ...options.modelDefaults?.[options.model], family } } : options.modelDefaults
      await route.fulfill({ response: answer, json: { ...options, setup, modelDefaults: own } })
    })
    // Asked for, not made: the form of the files after this one is that of the last batch.
    await page.route('**/nyxdiffusion/sheet', (route) => route.abort())
    await page.addInitScript(() => {
      if (sessionStorage.getItem('put')) return
      sessionStorage.setItem('put', '1')
      localStorage.setItem('nyxdiffusion.session', JSON.stringify({ prompt: 'a hill', clipSkip: 3 }))
    })
    await open(page)
    await goTo(page, 'Generate')
    await expect(page.locator('textarea').first()).toHaveValue('a hill')
    await page.getByRole('button', { name: /^Generation settings/ }).first().click()
    await expect(page.getByLabel('Batch count').first()).toBeVisible()
    await expect(page.locator('[data-field="clipSkip"]').getByRole('spinbutton')).toHaveCount(family ? 0 : 1)
    const sent = page.waitForRequest((one) => one.url().endsWith('/nyxdiffusion/sheet') && one.method() === 'POST')
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: /^Generate \d/ }).click()
    expect((await sent).postDataJSON().request.clipSkip).toBe(family ? 0 : 3)
  })
}
