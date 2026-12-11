import { readFileSync } from 'node:fs'

import { expect, test, type Page } from '@playwright/test'

import { current, open, settled, sheets } from './helpers'

// The Settings page: which stations and tools of Fix are shown, in what order, and setups kept,
// handed out as files and taken in again. Each test leaves the page as it always is.
test.describe.configure({ mode: 'serial' })

const bar = (page: Page) => page.locator('header nav[aria-label="Stations"]')
const sides = (page: Page) => page.locator('header > span button[title]:not([aria-label])')
const usualLayout = (page: Page) => page.request.post('/nyxdiffusion/setup', { data: { setup: null } })
const openSettings = async (page: Page) => {
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await expect(page.getByRole('navigation', { name: 'Settings' })).toBeVisible()
}
const row = (page: Page, id: string) => page.locator(`li[data-part="${id}"]`)

test.afterEach(async ({ page }) => {
  await usualLayout(page)
})

test('the usual layout is as it always was, a station hidden and moved, kept after a reload', async ({ page }) => {
  await usualLayout(page)
  await open(page)
  await expect(bar(page).getByRole('button')).toHaveText(['Compose', 'Pick', 'Fix', 'Compare', 'Letter', 'Video', 'Audio', '3D'])
  const before = await sides(page).allTextContents()
  expect(before.slice(0, 4)).toEqual(['Library', 'Recipes', 'Statistics', 'Civitai'])
  expect(before[before.length - 1]).toBe('Add-ons')

  await openSettings(page)
  await expect(current(page)).toHaveAttribute('aria-label', 'Settings')
  // Pick and Fix are always shown; the path keeps its order.
  await expect(row(page, 'pick').getByRole('switch')).toHaveCount(0)
  await expect(row(page, 'compose').getByRole('button', { name: /^Move/ })).toHaveCount(0)
  await row(page, 'compare').getByRole('switch', { name: 'Show Compare' }).click()
  await row(page, 'addons').getByRole('button', { name: 'Move Add-ons up' }).click()
  await expect(bar(page).getByRole('button')).toHaveText(['Compose', 'Pick', 'Fix', 'Letter', 'Video', 'Audio', '3D'])
  const after = await sides(page).allTextContents()
  expect(after.indexOf('Add-ons')).toBe(after.length - 2)

  await page.reload()
  await expect(bar(page).getByRole('button')).toHaveText(['Compose', 'Pick', 'Fix', 'Letter', 'Video', 'Audio', '3D'])
  expect(await sides(page).allTextContents()).toEqual(after)
  const kept = (await (await page.request.get('/nyxdiffusion/setup')).json()).setup
  expect(kept.places.stations.hidden).toEqual(['compare'])
  expect(kept.known).toContain('adjust')
})

test('a tool of Fix hidden and moved: Fix opens on the first one shown', async ({ page, request }) => {
  const answer = await request.post('/nyxdiffusion/sheet', {
    data: { request: { ...(await (await request.get('/nyxdiffusion/options')).json()).settings, prompt: 'a kettle', count: 1, cards: [], refs: [] } },
  })
  expect(answer.ok()).toBe(true)
  await settled(request)
  const id = (await sheets(request))[0].pictures[0].id
  expect((await request.post('/nyxdiffusion/mark', { data: { id, picked: true } })).ok()).toBe(true)
  await open(page)
  await openSettings(page)
  await page.getByRole('button', { name: 'Fix tools', exact: true }).click()
  await row(page, 'anatomy').getByRole('switch', { name: 'Show Anatomy' }).click()
  for (let step = 0; step < 4; step++) await row(page, 'adjust').getByRole('button', { name: 'Move Adjust up' }).click()
  await page.locator('header nav').getByRole('button', { name: 'Fix', exact: true }).click()
  const tools = page.getByRole('group', { name: 'Tool of the Fix station' }).getByRole('button')
  await expect(tools).toHaveText(['Adjust', 'Text', 'Repaint', 'Extend', 'Redraw'])
  await expect(tools.nth(0)).toHaveAttribute('aria-pressed', 'true')
})

test('a setup kept, used, handed out as a file and taken in again', async ({ page }) => {
  await usualLayout(page)
  await open(page)
  await openSettings(page)
  await row(page, 'stats').getByRole('switch', { name: 'Show Statistics' }).click()
  await page.getByRole('button', { name: 'Setups', exact: true }).click()
  await page.getByLabel('Name', { exact: true }).first().fill('Quiet desk')
  await page.getByRole('button', { name: 'Keep as a setup' }).click()
  const card = page.locator('li[data-setup="Quiet desk"]')
  await expect(card).toBeVisible()

  await page.getByRole('button', { name: 'Back to the usual layout' }).click()
  await expect(page.locator('header').getByRole('button', { name: 'Statistics', exact: true })).toBeVisible()
  await card.getByRole('button', { name: 'Use', exact: true }).click()
  await expect(page.locator('header').getByRole('button', { name: 'Statistics', exact: true })).toHaveCount(0)

  const [download] = await Promise.all([page.waitForEvent('download'), card.getByRole('link', { name: 'Save as a file' }).click()])
  expect(download.suggestedFilename()).toBe('Quiet-desk.nyxd-setup.json')
  const path = await download.path()
  const file = JSON.parse(readFileSync(path, 'utf-8'))
  expect(file.kind).toBe('nyxdiffusion-setup')
  expect(file.places.stations.hidden).toEqual(['stats'])

  await card.getByRole('button', { name: 'Delete', exact: true }).click()
  await card.getByRole('button', { name: 'Delete for good' }).click()
  await expect(card).toHaveCount(0)
  await page.locator('input[type="file"][accept=".json,application/json"]').setInputFiles(path)
  await expect(page.locator('li[data-setup="Quiet desk"]')).toBeVisible()
  await expect(page.getByRole('status')).toContainText('Took in the setup “Quiet desk”')
})

test('the request form: the usual fields in order, one hidden keeps its value and is said in use', async ({ page }) => {
  await usualLayout(page)
  await open(page)
  await page.locator('header nav').getByRole('button', { name: 'Pick', exact: true }).click()
  const strip = page.getByRole('button', { name: /^The request: / })
  await strip.click()
  const form = page.getByRole('dialog', { name: 'The request' })
  const fields = form.locator('[data-field]')
  const usual = ['words', 'loras', 'negative', 'model', 'vae', 'width', 'height', 'steps', 'cfg', 'sampler', 'scheduler', 'seed', 'clipSkip', 'count', 'batch', 'early', 'turbo', 'transparent', 'likeness', 'sampling']
  expect(await fields.evaluateAll((all) => all.map((one) => one.getAttribute('data-field')))).toEqual(usual)
  await form.getByLabel('Negative', { exact: true }).fill('blurry')
  await strip.click()

  await openSettings(page)
  await page.getByRole('button', { name: 'Request form', exact: true }).click()
  await expect(row(page, 'words').getByRole('switch')).toHaveCount(0)
  await expect(row(page, 'words').getByRole('button', { name: /^Move/ })).toHaveCount(0)
  await row(page, 'negative').getByRole('switch', { name: 'Show Negative' }).click()
  await row(page, 'seed').getByRole('button', { name: 'Move Seed (-1: new) up' }).click()
  await page.getByLabel('Numbers and lists').click()
  await page.getByRole('option', { name: 'One column' }).click()

  await page.locator('header nav').getByRole('button', { name: 'Pick', exact: true }).click()
  const mark = page.getByRole('button', { name: '1 hidden setting in use' })
  await expect(mark).toBeVisible()
  await strip.click()
  await expect(form.locator('[data-field="negative"]')).toHaveCount(0)
  expect(await fields.evaluateAll((all) => all.map((one) => one.getAttribute('data-field')))).toContain('clipSkip')
  const order = await fields.evaluateAll((all) => all.map((one) => one.getAttribute('data-field')))
  expect(order.indexOf('seed')).toBe(order.indexOf('scheduler') - 1)
  await expect(form.locator('.grid-cols-1')).toHaveCount(1)
  await strip.click()

  // The mark opens the form with the hidden fields, the value kept.
  await mark.click()
  await expect(form.getByLabel('Negative', { exact: true })).toHaveValue('blurry')
  await form.getByRole('button', { name: 'Hide the fields hidden in Settings' }).click()
  await expect(form.locator('[data-field="negative"]')).toHaveCount(0)
  await form.getByRole('button', { name: 'Show the 1 field hidden in Settings' }).click()
  await form.getByLabel('Negative', { exact: true }).fill('')
  await expect(mark).toHaveCount(0)
})

test('the panels of Compose and Fix: a block hidden keeps what it holds and is said in use', async ({ page, request }) => {
  await usualLayout(page)
  await open(page)
  await page.locator('header nav').getByRole('button', { name: 'Compose', exact: true }).click()
  const column = page.locator('aside').last()
  await column.getByLabel('Negative', { exact: true }).fill('lowres')

  await openSettings(page)
  await page.getByRole('button', { name: 'Compose panel', exact: true }).click()
  await expect(row(page, 'cards').getByRole('switch')).toHaveCount(0)
  await row(page, 'negative').getByRole('switch', { name: 'Show Negative' }).click()
  await row(page, 'held').getByRole('switch', { name: 'Show Held back' }).click()
  await page.locator('header nav').getByRole('button', { name: 'Compose', exact: true }).click()
  await expect(column.getByLabel('Negative', { exact: true })).toHaveCount(0)
  const said = column.getByRole('button', { name: '1 hidden block in use: show them' })
  await expect(said).toBeVisible()
  await said.click()
  await expect(column.getByLabel('Negative', { exact: true })).toHaveValue('lowres')
  await column.getByLabel('Negative', { exact: true }).fill('')
  await column.getByRole('button', { name: 'Hide the blocks hidden in Settings' }).click()
  await expect(column.getByRole('button', { name: 'Show the 2 blocks hidden in Settings' })).toBeVisible()

  // Fix: a section of the panel of Anatomy hidden, and shown again from the panel.
  const answer = await request.post('/nyxdiffusion/sheet', {
    data: { request: { ...(await (await request.get('/nyxdiffusion/options')).json()).settings, prompt: 'a teapot', count: 1, cards: [], refs: [] } },
  })
  expect(answer.ok()).toBe(true)
  await settled(request)
  const id = (await sheets(request))[0].pictures[0].id
  expect((await request.post('/nyxdiffusion/mark', { data: { id, picked: true } })).ok()).toBe(true)
  await page.reload()
  await openSettings(page)
  await page.getByRole('button', { name: 'Fix panel', exact: true }).click()
  await expect(row(page, 'tool').getByRole('switch')).toHaveCount(0)
  await row(page, 'strength').getByRole('switch', { name: 'Show Strength' }).click()
  await page.locator('header nav').getByRole('button', { name: 'Fix', exact: true }).click()
  const panel = page.locator('aside').last()
  await expect(panel.getByRole('button', { name: 'Draft', exact: true })).toBeVisible()
  await expect(panel.getByRole('button', { name: 'Strength', exact: true })).toHaveCount(0)
  await panel.getByRole('button', { name: 'Show the 1 section hidden in Settings' }).click()
  await expect(panel.getByRole('button', { name: 'Strength', exact: true })).toBeVisible()
})
