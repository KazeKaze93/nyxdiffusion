import { expect, test } from '@playwright/test'

/** The options as the engine gives them, with what the engine runs on set. */
for (const [processor, shown] of [[true, 1], [false, 0], [undefined, 0]] as const) {
  test(`the model's chip says CPU only on the processor: ${processor}`, async ({ page }) => {
    await page.route('**/nyxdiffusion/options', async (route) => {
      const answer = await route.fetch()
      const options = (await answer.json()) as Record<string, unknown>
      // The engine of the tests has no model of its own to run anywhere: it says no.
      expect(options.processor).toBe(false)
      await route.fulfill({ json: { ...options, processor } })
    })
    await page.goto('/nyxdiffusion/ui')
    const chip = page.locator('header').getByTitle('The checkpoint loaded on the engine')
    await expect(chip).toBeVisible()
    await expect(chip.getByTitle('Everything is made on the processor, without a graphics card. A picture takes minutes.')).toHaveCount(shown)
    if (shown) await expect(chip).toContainText('CPU')
  })
}
