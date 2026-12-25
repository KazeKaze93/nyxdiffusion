import { expect, test, type Page } from '@playwright/test'

import { plainPrompt, styleWords } from '../src/lib/styleWords'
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
  const random = (await heading.getByRole('button', { name: /^Random style per image/ }).boundingBox())!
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

test('remark 2a: what a style is, in plain words', () => {
  expect(plainPrompt('(abaya:1.4), (loose full-length black robe:1.3), flowing garment')).toBe('abaya, loose full-length black robe, flowing garment')
  expect(plainPrompt('((masterpiece)), [blurry], <lora:ink:0.8>, a cat')).toBe('masterpiece, blurry, a cat')
  // Brackets that are a part of a tag stay; a colon that is no weight too.
  expect(plainPrompt('(saber \\(fate\\):1.2), 3:4 frame')).toBe('saber (fate), 3:4 frame')
  expect(plainPrompt('')).toBe('')
  const card = { description: 'Loose outer robe. Combos: CLOTHES_Hijab; CLOTHES_Arabian.', prompt: '(abaya:1.4)', negative: '(bare torso:1.2)' }
  expect(styleWords(card)).toBe('Loose outer robe.')
  expect(styleWords({ ...card, description: 'Any position. Placeholder: {POSITION}.' })).toBe('Any position.')
  expect(styleWords({ ...card, description: 'Combos: CLOTHES_Hijab.' })).toBe('abaya')
  expect(styleWords({ ...card, description: 'A long tunic. Distinct from CLOTHES_Qipao (no trousers). Combos: SCENE_Temple.' })).toBe('A long tunic.')
  // In the middle of a sentence it is a part of what the style is.
  expect(styleWords({ ...card, description: 'A bra, distinct from a corset.' })).toBe('A bra, distinct from a corset.')
  expect(styleWords({ ...card, description: '' })).toBe('abaya')
  expect(styleWords({ description: undefined, prompt: '', negative: '(bare torso:1.2)' })).toBe('bare torso')
})

test('remark 2a: a style with a picture is a tall tile, one without a low one under them', async ({ page }) => {
  const dot = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
  await page.route('**/nyxdiffusion/cards/picture?*', (route) => route.fulfill({ contentType: 'image/png', body: dot }))
  await page.route('**/nyxdiffusion/cards/find?*', async (route) => {
    const answer = await (await route.fetch()).json()
    for (const card of answer.cards) {
      if (card.name === 'CREATURE_Unicorn') card.picture = 'made'
      if (card.name === 'CREATURE_Dragon') Object.assign(card, { prompt: '(dragon:1.4), scales', description: 'A winged lizard. Combos: PLACE_Cave.' })
      if (card.name === 'CREATURE_Griffin') card.prompt = '(griffin:1.3), feathers'
    }
    await route.fulfill({ json: answer })
  })
  await open(page)
  await goTo(page, 'Generate')
  await page.getByRole('navigation', { name: 'Style packs' }).getByRole('button', { name: /^All categories \d+$/ }).click()
  await page.getByLabel('Size of the tiles').getByText('M', { exact: true }).click()
  const tile = (name: string) => main(page).locator('[data-cell]').filter({ has: page.getByRole('button', { name, exact: true }) })
  await expect(tile('Dragon')).toContainText('A winged lizard.')
  await expect(tile('Dragon')).not.toContainText('Combos')
  await expect(tile('Griffin')).toContainText('griffin, feathers')
  await expect(tile('Griffin')).not.toContainText('1.3')
  // The syntax is in the tooltip.
  await tile('Griffin').getByRole('button', { name: 'Griffin', exact: true }).hover()
  await expect(page.getByRole('tooltip')).toContainText('(griffin:1.3)')
  for (const size of ['M', 'L']) {
    await page.getByLabel('Size of the tiles').getByText(size, { exact: true }).click()
    const tall = (await tile('Unicorn').boundingBox())!
    const low = (await tile('Dragon').boundingBox())!
    expect(low.height).toBeLessThanOrEqual(88)
    expect(low.width).toBeGreaterThan(low.height * 2)
    expect(Math.abs(tall.height / tall.width - 4 / 3)).toBeLessThan(0.03)
    // Unicorn is the last of its group in the pack, and stands over the others for its picture.
    expect(low.y).toBeGreaterThanOrEqual(tall.y + tall.height)
    // Still under its own heading, over the next one.
    const next = (await main(page).locator('h3').filter({ hasText: /^Creature/ }).locator('xpath=following-sibling::h3[1]').boundingBox())!
    expect(next.y).toBeGreaterThan(low.y + low.height)
  }
  // One chosen style has a check, its place in the prompt is told once there are two.
  await tile('Dragon').getByRole('button', { name: 'Dragon', exact: true }).click()
  await expect(tile('Dragon').locator('span', { hasText: /^1$/ })).toHaveCount(0)
  await expect(tile('Dragon').getByRole('button', { name: 'Dragon', exact: true })).toHaveAttribute('aria-pressed', 'true')
})
