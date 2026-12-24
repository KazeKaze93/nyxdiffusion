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
