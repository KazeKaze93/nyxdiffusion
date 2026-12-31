import { expect, test, type Page } from '@playwright/test'

import { goTo, open } from './helpers'

/* MOSS-Image: what a model of this family can and cannot do is said by its name, and its set is in
 * Optional models. The fake engine has no such model: its family and the set are given here. */

test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

const GB = 1024 ** 3
const file = (name: string, size: number, here = false) => ({ name, folder: 'models', size, here, path: '', page: 'https://huggingface.co/a/b' })

async function play(page: Page) {
  await page.route('**/nyxdiffusion/options', async (route) => {
    const answer = await route.fetch()
    const options = await answer.json()
    // Whichever checkpoint an earlier test left chosen is of this family.
    options.modelDefaults = Object.fromEntries(options.models.map((name: string) => [name, { ...options.modelDefaults?.[name], family: 'mossimage' }]))
    await route.fulfill({ response: answer, json: options })
  })
  await page.route(/\/nyxdiffusion\/references(\?|$)/, async (route) => {
    const answer = await route.fetch()
    await route.fulfill({ response: answer, json: { ...(await answer.json()), ways: [] } })
  })
  // One LoRA of the library made for it, the rest as they are: of SDXL.
  await page.route(/\/nyxdiffusion\/models(\?|$)/, async (route) => {
    const answer = await route.fetch()
    const text = JSON.stringify(await answer.json(), (_key, one) => (one && typeof one === 'object' && /knight_girl/.test(String(one.file)) ? { ...one, base: 'MOSS-Image', line: '' } : one))
    await route.fulfill({ response: answer, body: text })
  })
}

test('[MODEL-130] MOSS-Image is called by its name where it cannot do a thing', async ({ page }) => {
  await play(page)
  await open(page)
  await goTo(page, 'Generate')
  await page.getByRole('navigation', { name: 'Style packs' }).getByRole('button', { name: /^Reference images/ }).click()
  await expect(page.getByText('This model cannot use reference images.')).toBeVisible()
  await expect(page.getByTitle('No ControlNet model for MOSS-Image is installed. Get one in Settings › Optional models.').first()).toBeVisible()
  await expect(page.getByText(/mossimage/)).toHaveCount(0)
})

test('[MODEL-132] a LoRA made for MOSS-Image is offered for it, those of other bases stand apart', async ({ page }) => {
  await play(page)
  await open(page)
  await goTo(page, 'Generate')
  await page.getByRole('navigation', { name: 'Style packs' }).getByRole('button', { name: /^LoRAs/ }).click()
  const tile = (name: string) => page.locator('main').getByRole('button', { name, exact: true })
  await expect(tile('knight_girl')).toBeVisible()
  await expect(tile('pony_look')).toHaveCount(0)
  await page.getByRole('button', { name: /^Do not fit this checkpoint \(\d+\)/ }).click()
  await expect(tile('pony_look')).toBeVisible()
})

test('[MODEL-131] its set stands in Optional models with its files, and an encoder already here is not fetched twice', async ({ page }) => {
  const asked: string[] = []
  const files = [file('qwen3.5_9b_int8_convrot.safetensors', 9 * GB), file('flux2-vae.safetensors', GB, true), file('moss_image_sft_int8_convrot.safetensors', 5 * GB)]
  await page.route('**/nyxdiffusion/kits', (route) => route.fulfill({ json: { kits: [
    { id: 'moss', name: 'MOSS-Image SFT', license: 'Apache-2.0', size: 15 * GB, missing: 14 * GB, ready: false, memory: 12, files },
  ] } }))
  await page.route('**/nyxdiffusion/civitai/downloads', (route) => route.fulfill({ json: { jobs: [] } }))
  await page.route('**/nyxdiffusion/kits/install', (route) => {
    asked.push((route.request().postDataJSON() as { id: string }).id)
    return route.fulfill({ status: 400, json: { error: 'No room.' } })
  })
  await page.setViewportSize({ width: 960, height: 520 })
  await open(page)
  await goTo(page, 'Settings')
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Optional models' }).click()
  const card = page.locator('[data-kit="moss"]')
  await expect(card).toContainText('MOSS-Image: pictures from words')
  await expect(card).toContainText('14.0 GB')
  await card.getByRole('button', { name: /^Download/ }).click()
  await expect(card.getByRole('alert')).toHaveText('No room.')
  expect(asked).toEqual(['moss'])
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})
