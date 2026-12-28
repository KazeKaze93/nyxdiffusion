import { expect, test, type Page } from '@playwright/test'

import { current, goTo, makeSheet, onResults, open, results, settled, station, tab } from './helpers'

const panel = (page: Page) => page.locator('aside').last()
const list = (page: Page) => page.locator('main .scroll-thin').first()
const generate = (page: Page) => page.getByRole('button', { name: /^(Generate|Queue)/ }).last()
const above = (page: Page) => page.getByRole('button', { name: /above ↑$/ })

/** The newest batch is the one asked for, and its heading is in the window of the list. */
async function onNewest(page: Page, words: string) {
  const heading = list(page).locator('section > header').first()
  await expect(heading).toContainText(words)
  await expect
    .poll(async () => {
      const box = (await list(page).boundingBox())!
      const top = (await heading.boundingBox())!
      return top.y >= box.y - 1 && top.y < box.y + 60
    })
    .toBe(true)
}

async function generated(page: Page, request: Parameters<typeof settled>[0], words: string) {
  await onNewest(page, words)
  await settled(request)
  await expect(list(page).locator('section').first().locator('[data-tile]').first()).toBeVisible()
  // The library is read again a moment after the job is over: it must hold through that too.
  await page.waitForTimeout(2500)
  await onNewest(page, words)
  await expect(above(page)).toHaveCount(0)
}

test('[GEN-001] Generate goes to the new batch and stays on it when it is ready', async ({ page, request }) => {
  test.slow()
  for (const words of ['one quay', 'two quays', 'three quays', 'four quays']) await makeSheet(request, words, 4)
  // The library answers late, as it does beside a real engine: for a moment the batch is in
  // neither list, its job over and its pictures not read yet.
  await page.route(/\/nyxdiffusion\/library(\?|$)/, async (route) => {
    await new Promise((done) => setTimeout(done, 700))
    await route.continue()
  })
  await open(page)
  await results(page)
  // One picture: its batch is in the library only once its job is over.
  await page.locator('aside [aria-label="Batch count"]').fill('1')
  await page.getByLabel('Prompt', { exact: true }).first().fill('first lamp')

  // Scrolled far down, the pointer over the pictures, pressed by the keyboard.
  await list(page).evaluate((element) => (element.scrollTop = element.scrollHeight))
  const box = (await list(page).boundingBox())!
  await page.mouse.move(box.x + 200, box.y + 200)
  await page.getByLabel('Prompt', { exact: true }).first().press('Control+Enter')
  await generated(page, request, 'first lamp')

  // From the styles, the results having been left scrolled down.
  await list(page).evaluate((element) => (element.scrollTop = element.scrollHeight))
  await page.waitForTimeout(100)
  await tab(page, 'Styles').click()
  await page.getByLabel('Prompt', { exact: true }).first().fill('second lamp')
  await generate(page).click()
  await onResults(page)
  await page.mouse.move(box.x + 200, box.y + 200)
  await generated(page, request, 'second lamp')

  // Scrolled away by the wheel while it is made: left alone, and told of once, as one.
  await page.getByLabel('Prompt', { exact: true }).first().fill('third lamp')
  await page.locator('aside [aria-label="Batch count"]').fill('4')
  await generate(page).click()
  await onNewest(page, 'third lamp')
  await page.mouse.move(box.x + 200, box.y + 200)
  await page.mouse.wheel(0, 3000)
  await expect(page.getByRole('button', { name: 'New pictures above ↑' })).toBeVisible({ timeout: 30_000 })
  await settled(request)
})

test('[GEN-001] Generate over an editor shows the results', async ({ page, request }) => {
  test.slow()
  await open(page)
  await tab(page, 'Styles').click()
  await page.getByLabel('Prompt', { exact: true }).first().fill('over the picker')
  await panel(page).getByRole('button', { name: 'Add a ControlNet' }).click()
  await expect(page.getByRole('heading', { name: 'Pick the picture for ControlNet 1' })).toBeVisible()
  await generate(page).click()
  await onResults(page)
  await expect(page.getByRole('heading', { name: 'Pick the picture for ControlNet 1' })).toHaveCount(0)
  await generated(page, request, 'over the picker')
})

test('[GEN-106] a station gone to before the engine answered Generate stays open', async ({ page, request }) => {
  await open(page)
  await page.locator('aside').getByLabel('Prompt', { exact: true }).fill('a kite asked for and left')
  let answer: () => void = () => undefined
  const held = new Promise<void>((done) => { answer = done })
  await page.route('**/nyxdiffusion/sheet', async (route) => { await held; await route.continue() })
  await page.locator('aside').getByRole('button', { name: /^(Generate|Add) ?/ }).last().click()
  await goTo(page, 'Library')
  const answered = page.waitForResponse((one) => one.url().endsWith('/nyxdiffusion/sheet') && one.request().method() === 'POST')
  answer()
  expect((await answered).ok()).toBe(true)
  await settled(request)
  await expect(current(page)).toHaveText('Library')
  // Back at Generate the results are what is shown, with the batch in them.
  await station(page, 'Generate').click()
  await onResults(page)
  await expect(page.locator('main section > header').first()).toContainText('a kite asked for and left')
})
