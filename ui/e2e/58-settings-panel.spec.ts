import { expect, test, type Page } from '@playwright/test'

import { PARTS, REQUEST_GROUP, REQUEST_GROUPS, arranged, moved } from '../src/lib/layout'
import { alongside, hold, inRatio, ratioName, recommended } from '../src/lib/sizes'
import { goTo, open } from './helpers'

const button = (page: Page) => page.getByRole('button', { name: /^Generation settings: / })
const panel = (page: Page) => page.getByRole('region', { name: 'Generation settings' })
const group = (page: Page, name: string) => panel(page).getByRole('group', { name, exact: true })
const side = (page: Page, name: 'Width' | 'Height') => panel(page).getByLabel(name, { exact: true })
const pick = async (page: Page, list: string, option: string) => {
  await panel(page).getByRole('combobox', { name: list }).click()
  await page.getByRole('option', { name: option, exact: true }).click()
}

test('remark 18l: shapes, held sides and the sizes of a model', () => {
  expect(ratioName({ width: 1024, height: 1024 })).toBe('1:1')
  expect(ratioName({ width: 840, height: 1256 })).toBe('2:3')
  expect(ratioName({ width: 896, height: 1152 })).toBe('') // 7:9, none of the usual ones
  // As many pixels as before, in steps of 8, inside the limits.
  expect(inRatio({ width: 1024, height: 1024 }, 16 / 9)).toEqual({ width: 1368, height: 768 })
  expect(inRatio({ width: 2048, height: 2048 }, 2, { width: [256, 2048], height: [256, 2048] })).toEqual({ width: 2048, height: 1448 })

  const held = hold({ width: 800, height: 1200 })
  expect(alongside(held, held, 'width', 1000)).toMatchObject({ width: 1000, height: 1504 })
  expect(alongside(held, held, 'height', 600)).toMatchObject({ width: 400, height: 600 })
  // A number half typed does not lose the shape.
  const half = alongside(held, held, 'width', 1)
  expect(alongside(half, half, 'width', 1000)).toMatchObject({ width: 1000, height: 1504 })
  // The size came from elsewhere since: its own shape is the one held.
  expect(alongside(held, { width: 512, height: 512 }, 'width', 768)).toMatchObject({ width: 768, height: 768 })
  expect(alongside(held, held, 'width', 2048, { height: [256, 2048] }).height).toBe(2048)

  expect(recommended('', null)).toEqual([])
  expect(recommended('SDXL', null)[0]).toEqual({ width: 1024, height: 1024 })
  expect(recommended('SD 1.5', null)).toContainEqual({ width: 512, height: 768 })
  // Its own size first, and no size twice.
  const own = recommended('SDXL', { width: 832, height: 1216 })
  expect(own[0]).toEqual({ width: 832, height: 1216 })
  expect(own.filter((size) => size.width === 832)).toHaveLength(1)
  const family = recommended('Anima', { width: 1024, height: 1024 })
  expect(family).toContainEqual({ width: 1344, height: 768 })
  expect(family.every((size) => size.width % 64 === 0 && size.height % 64 === 0)).toBe(true)
})

test('remark 18l: a setup kept before the groups is put into them, its order kept inside each', () => {
  const order = ['seed', 'batch', 'height', 'steps', 'model', 'width']
  const setup = { kind: 'nyxdiffusion-setup' as const, version: 1, name: '', note: '', known: [], places: { request: { order, hidden: ['batch'] } } }
  const parts = arranged('request', setup)
  expect(parts.map((part) => part.id).sort()).toEqual([...PARTS.request].sort())
  const groups = parts.map((part) => REQUEST_GROUPS.indexOf(REQUEST_GROUP[part.id]))
  expect(groups).toEqual([...groups].sort((a, b) => a - b))
  const place = (id: string) => parts.findIndex((part) => part.id === id)
  expect(place('height')).toBeLessThan(place('width'))
  expect(place('seed')).toBeLessThan(place('steps'))
  expect(parts[place('batch')].hidden).toBe(true)
  // Up and down stop at the ends of the group.
  const usual = arranged('request', null)
  expect(moved('request', usual, 'steps', -1)).toEqual(usual)
  expect(moved('request', usual, 'seamless', 1)).toEqual(usual)
  expect(moved('request', usual, 'cfg', -1).map((part) => part.id).indexOf('cfg')).toBe(usual.findIndex((part) => part.id === 'steps'))
})

test('remark 18l: a docked panel: the prompt waits behind it, Generate stays, Esc and the cross go back', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  const prompt = page.locator('aside').last().getByLabel('Prompt', { exact: true })
  await prompt.fill('a quiet pier')
  await button(page).click()
  await expect(panel(page)).toBeVisible()
  await expect(prompt).toBeHidden()
  await expect(page.locator('aside').getByRole('button', { name: /^Generate \d+$/ })).toBeEnabled()
  expect((await panel(page).boundingBox())!.width).toBeGreaterThanOrEqual(400)
  // Pressing beside it does not close it.
  await page.getByRole('searchbox', { name: 'Find a style' }).click()
  await expect(panel(page)).toBeVisible()
  // Esc in an open list closes the list alone.
  await side(page, 'Width').click()
  await panel(page).getByRole('combobox', { name: 'Aspect ratio' }).click()
  await expect(page.getByRole('option', { name: '16:9', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('option')).toHaveCount(0)
  await expect(panel(page)).toBeVisible()
  // And in a box open over it, the box alone.
  await panel(page).getByRole('button', { name: /^Keep the form’s settings as/ }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(panel(page)).toBeVisible()
  await side(page, 'Width').press('Escape')
  await expect(panel(page)).toHaveCount(0)
  await expect(prompt).toHaveValue('a quiet pier')
  await button(page).click()
  await panel(page).getByRole('button', { name: 'Close the settings' }).click()
  await expect(prompt).toBeVisible()
})

test('remark 18l: swap, a held shape, a usual shape, a size for the model', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  await button(page).click()
  await side(page, 'Width').fill('800')
  await side(page, 'Height').fill('1200')
  await panel(page).getByRole('button', { name: 'Swap width and height' }).click()
  await expect(side(page, 'Width')).toHaveValue('1200')
  await expect(side(page, 'Height')).toHaveValue('800')
  await expect(panel(page).getByRole('combobox', { name: 'Aspect ratio' })).toHaveText('3:2')

  const lock = panel(page).getByRole('button', { name: 'Lock the aspect ratio' })
  await lock.click()
  // Emptied to write another number: it stays empty, and left so it is as it was.
  await side(page, 'Width').fill('')
  await expect(side(page, 'Width')).toHaveValue('')
  await side(page, 'Width').blur()
  await expect(side(page, 'Width')).toHaveValue('1200')
  await side(page, 'Width').fill('')
  await side(page, 'Width').pressSequentially('600')
  await expect(side(page, 'Height')).toHaveValue('400')
  await side(page, 'Height').fill('800')
  await expect(side(page, 'Width')).toHaveValue('1200')
  // Another shape chosen is then the one held.
  await pick(page, 'Aspect ratio', '1:1')
  await expect(side(page, 'Width')).toHaveValue('976')
  await side(page, 'Width').fill('512')
  await expect(side(page, 'Height')).toHaveValue('512')
  await lock.click()
  await side(page, 'Width').fill('640')
  await expect(side(page, 'Height')).toHaveValue('512')
})

test('remark 18l: the groups fold and stay so; what is asked for by name opens them', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  await button(page).click()
  for (const name of ['Model', 'Image', 'Sampling', 'Advanced', 'Performance']) await expect(group(page, name)).toBeVisible()
  const head = group(page, 'Sampling').getByRole('button', { name: 'Sampling', exact: true })
  await head.click()
  await expect(panel(page).locator('[data-field="steps"]')).toHaveCount(0)
  await page.reload()
  await goTo(page, 'Generate')
  await button(page).click()
  await expect(head).toHaveAttribute('aria-expanded', 'false')
  await expect(panel(page).locator('[data-field="steps"]')).toHaveCount(0)
  await expect(panel(page).locator('[data-field="width"]')).toBeVisible()
  await head.click()
  await expect(panel(page).locator('[data-field="steps"]')).toBeVisible()
  // No name of a field is cut.
  const cut = await panel(page).locator('label').evaluateAll((all) => all.filter((one) => one.scrollWidth > one.clientWidth + 1).map((one) => one.textContent))
  expect(cut).toEqual([])
  // Something kept wrong is as nothing kept.
  await page.evaluate("localStorage.setItem('nyxdiffusion.settingsFolded', '{broken')")
  await page.reload()
  await goTo(page, 'Generate')
  await button(page).click()
  await expect(panel(page).locator('[data-field="steps"]')).toBeVisible()
})

test('the note on a setting comes beside the panel after a moment, and goes with the pointer', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  await button(page).click()
  const note = page.getByRole('note', { name: 'What the setting does' })
  const steps = panel(page).locator('[data-field="steps"] input')
  await page.mouse.move(400, 300)
  await expect(note).toHaveCount(0)
  // In view and under the pointer: the note comes a moment later, and must move nothing.
  await steps.hover()
  const before = (await steps.boundingBox())!
  await expect(note).toContainText('Steps')
  // Beside the panel, over none of it, and the form does not move.
  const [told, side] = [(await note.boundingBox())!, (await panel(page).boundingBox())!]
  expect(told.x + told.width).toBeLessThanOrEqual(side.x + 1)
  expect(await steps.boundingBox()).toEqual(before)
  await page.mouse.move(400, 300)
  await expect(note).toHaveCount(0)
  // Passed over quickly, it says nothing; a press does not call it either.
  await steps.hover()
  await page.mouse.move(400, 300)
  await page.waitForTimeout(700)
  await expect(note).toHaveCount(0)
  // By the keyboard: the setting reached with Tab.
  await steps.focus()
  await page.keyboard.press('Tab')
  await expect(note).toBeVisible()
})
