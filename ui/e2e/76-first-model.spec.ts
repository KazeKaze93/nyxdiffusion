import { expect, test, type Page } from '@playwright/test'

import { choose, goTo, open } from './helpers'

// The form follows the model: an SD 1.5 checkpoint is made for smaller pictures than SDXL's.
const settingsButton = (page: Page) => page.getByRole('button', { name: /^Generation settings: / })
const form = (page: Page) => page.getByRole('region', { name: 'Generation settings' })
type Options = Record<string, unknown> & { models: string[]; settings: Record<string, unknown> }

async function options(page: Page, change: (answer: Options) => Options) {
  await page.route('**/nyxdiffusion/options', async (route) => {
    const answer = (await (await route.fetch()).json()) as Options
    await route.fulfill({ json: change(answer) })
  })
}
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

test('an SD 1.5 checkpoint takes its size and gives the usual one back', async ({ page }) => {
  await options(page, (answer) => ({ ...answer, settings: { ...answer.settings, model: answer.models[0], width: 896, height: 1152 },
    usualSizes: { [answer.models[1]]: { width: 512, height: 768 } } }))
  await open(page)
  await goTo(page, 'Generate')
  await settingsButton(page).click()
  const model = form(page).getByRole('combobox', { name: 'Model', exact: true })
  await choose(page, model, /^fake-b/)
  await expect(settingsButton(page)).toContainText('512 × 768')
  await choose(page, model, /^fake-a/)
  await expect(settingsButton(page)).toContainText('896 × 1152')
})

test('[MODEL-259] the steps and the sampler an author advises come with the checkpoint and go with it', async ({ page }) => {
  await options(page, (answer) => ({ ...answer, settings: { ...answer.settings, model: answer.models[0], width: 832, height: 1216, steps: 25, cfg: 6, sampler: 'Euler a', scheduler: 'Automatic' },
    defaults: { ...(answer.defaults as object), steps: 25, sampler: 'Euler a', scheduler: 'Automatic' },
    usualSizes: { [answer.models[1]]: { steps: 30, sampler: 'Euler', scheduler: 'Karras' } } }))
  await open(page)
  await goTo(page, 'Generate')
  await settingsButton(page).click()
  const model = form(page).getByRole('combobox', { name: 'Model', exact: true })
  await choose(page, model, /^fake-b/)
  // The size and the CFG set by hand are the same for both, and stay.
  await expect(settingsButton(page)).toHaveAccessibleName(/832 × 1216 · 30 steps · CFG 6 · Euler(?! a)/)
  await choose(page, model, /^fake-a/)
  await expect(settingsButton(page)).toHaveAccessibleName(/832 × 1216 · 25 steps · CFG 6 · Euler a/)
})
