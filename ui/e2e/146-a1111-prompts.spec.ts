import { expect, test, type Page } from '@playwright/test'

import { goTo, notice, open, settled, sheets } from './helpers'

/* The A1111 family's prompt on the page: a LoRA's two weights, lyco, and what of a prompt was not used. */

test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

const panel = (page: Page) => page.locator('aside').last()
const words = (page: Page) => panel(page).locator('#compose-prompt')
const chip = (page: Page, name: string) => panel(page).locator('[data-chip]').filter({ hasText: name })

async function lora(page: Page) {
  const { loras } = await (await page.request.get('/nyxdiffusion/options')).json()
  return loras[0] as string
}

test('[GEN-191] a LoRA with two weights shows both and keeps them as written; lyco is a LoRA too', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  const name = await lora(page)
  await words(page).fill(`a cat, <lora:${name}:0.3:0.8>, sky`)
  await expect(chip(page, name)).toContainText('0.80, text encoder 0.30')
  await chip(page, name).locator('[data-chip-body]').click()
  await page.getByLabel('Its weights, as written').fill('0.3:0.6')
  // Its trigger word comes too, as for any tag typed by hand.
  await expect(words(page)).toHaveValue(new RegExp(`^a cat, <lora:${name}:0\\.3:0\\.6>,.* sky$`))
  await expect(chip(page, name)).toContainText('0.60, text encoder 0.30')
  await page.keyboard.press('Escape')
  // One number for both when they are the same, however it is written.
  await words(page).fill(`a cat, <lora:${name}:te=0.5:unet=0.5>`)
  await expect(chip(page, name)).toContainText('0.50')
  await expect(chip(page, name)).not.toContainText('text encoder')
  await words(page).fill(`a cat, <lyco:${name}:0.6>`)
  await expect(chip(page, name)).toContainText('0.60')
})

test('[GEN-192] what of a prompt was not used is said when it is made and stands with the picture', async ({ page, request }) => {
  await open(page)
  await goTo(page, 'Generate')
  const name = await lora(page)
  await words(page).fill(`a cat, <lora:${name}:0.5:1:start=0.2>, <hypernet:old:1>`)
  await panel(page).getByRole('button', { name: /^Generate \d+$/ }).click()
  await settled(request)
  const said = [`The LoRA ${name}: start=0.2 in its tag is not used here.`, 'Hypernetworks do not work here: old was left out.']
  for (const one of said) await expect(notice(page)).toContainText(one)
  const [picture] = (await sheets(request))[0].pictures
  expect((picture as unknown as { params: { unread?: string[] } }).params.unread).toEqual(said)
  const before = (await sheets(request)).length
  // A prompt with nothing left out says nothing.
  await words(page).fill('a cat')
  await panel(page).getByRole('button', { name: /^Generate \d+$/ }).click()
  await expect.poll(async () => (await sheets(request)).length).toBe(before + 1)
  await settled(request)
  expect(((await sheets(request))[0].pictures[0] as unknown as { params: { unread?: string[] } }).params.unread).toBeUndefined()
})
