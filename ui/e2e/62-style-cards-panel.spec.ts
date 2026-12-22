import { expect, test, type Page } from '@playwright/test'

import { goTo, open, unfold } from './helpers'

// Remarks 18g and 18h: the tiles of the styles, and the request panel of Generate in short lines.

const panel = (page: Page) => page.locator('aside').last()
const main = (page: Page) => page.locator('main')

test('tiles: the category is said once, over its group; making previews stands apart', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  const heading = main(page).locator('h3').filter({ hasText: /preview/i }).first()
  await expect(heading).toBeVisible()
  // Of the coloured marks of a category only the heading's dot is left, at each size of the tiles.
  for (const size of ['S', 'M', 'L']) {
    await page.getByLabel('Size of the tiles').getByText(size, { exact: true }).click()
    await expect(main(page).locator('[data-cell]').first()).toBeVisible()
    expect(await main(page).locator('[data-cell] [aria-hidden][style*="background"]').count()).toBe(0)
    expect(await main(page).locator('h3 [aria-hidden][style*="background"]').count()).toBeGreaterThan(0)
  }
  // The random style beside the name, the previews at the far end of the line.
  const random = (await heading.getByRole('button', { name: /^(Random style per image|In the prompt)$/ }).boundingBox())!
  const make = heading.getByRole('button', { name: /^Make (the missing previews \(\d+\)|previews…)$/ })
  const far = (await make.boundingBox())!
  const line = (await heading.boundingBox())!
  expect(far.x).toBeGreaterThan(random.x + random.width + 40)
  expect(Math.abs(far.x + far.width - (line.x + line.width))).toBeLessThan(3)
  await make.click()
  await expect(page.getByRole('dialog').getByRole('heading', { name: /^Make previews for/ })).toBeVisible()
  await page.keyboard.press('Escape')
})

test('panel: each block one line while empty, + where something is added', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  await expect(panel(page).getByRole('heading', { name: 'Prompt and settings' })).toBeVisible()
  await expect(panel(page)).toContainText('Styles0')
  await expect(panel(page)).toContainText('ControlNet0/4')
  await expect(panel(page)).toContainText('Regional Prompter off')
  // What regions are is not explained to someone who does not use them; the tooltip has it.
  await expect(panel(page)).not.toContainText('One prompt for the whole frame')
  const split = panel(page).getByRole('button', { name: 'Split the frame' })
  await expect(split).toHaveAttribute('title', /^One prompt for the whole frame/)
  // The prompt is the largest field, on the screen without scrolling.
  const words = (await panel(page).getByLabel('Prompt', { exact: true }).boundingBox())!
  expect(words.height).toBeGreaterThan(110)
  expect(words.y + words.height).toBeLessThan(page.viewportSize()!.height)

  // The + of LoRAs opens their shelf, from the regions editor too.
  await split.click()
  await expect(page.getByText('Regional Prompter · 2 regions')).toBeVisible()
  await expect(panel(page)).toContainText('Regional Prompter2/4')
  await panel(page).getByRole('button', { name: 'Choose LoRAs' }).click()
  await expect(page.getByText('Regional Prompter · 2 regions')).toHaveCount(0)
  await expect(page.getByRole('navigation', { name: 'Style packs' }).getByRole('button', { name: /^LoRAs/ })).toHaveAttribute('aria-pressed', 'true')
})

test('panel: the negative prompt and the full prompts are folded, show their start, and stay as left', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  const field = panel(page).getByLabel('Negative prompt', { exact: true })
  const line = panel(page).getByRole('button', { name: /^Negative prompt/ })
  await expect(line).toHaveAttribute('aria-expanded', 'false')
  await expect(field).toHaveCount(0)
  await unfold(page, 'Negative prompt')
  await field.fill('lowres, watermark')
  await line.click()
  await expect(line).toContainText('lowres, watermark')
  await expect(field).toHaveCount(0)

  // Folded, the full prompt still shows how it begins; unfolded, all of it.
  await panel(page).getByLabel('Prompt', { exact: true }).fill('a quiet harbour')
  const full = panel(page).getByRole('button', { name: /^Full prompt/ })
  await expect(full).toContainText('a quiet harbour')
  await unfold(page, 'Full prompt')
  await expect(full).toHaveText('Full prompt')
  await expect(panel(page).getByText('Repeated tags are used only once.')).toBeVisible()

  // Kept through a reload, each on its own.
  await page.reload()
  await goTo(page, 'Generate')
  await expect(full).toHaveAttribute('aria-expanded', 'true')
  await expect(line).toHaveAttribute('aria-expanded', 'false')
  // Folded, it is still sent.
  await panel(page).getByLabel('Prompt', { exact: true }).fill('a quiet harbour')
  await unfold(page, 'Negative prompt')
  await field.fill('lowres')
  await line.click()
  const sent = page.waitForRequest((asking) => asking.url().endsWith('/nyxdiffusion/sheet') && asking.method() === 'POST')
  await panel(page).getByRole('button', { name: /^Generate \d+$/ }).click()
  expect(((await sent).postDataJSON() as { request: { negative: string } }).request.negative).toBe('lowres')
})
