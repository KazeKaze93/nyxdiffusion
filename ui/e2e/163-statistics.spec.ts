import { expect, test, type Page } from '@playwright/test'

import { current, goTo, makeSheet, open, settled, sheets } from './helpers'

interface Tally { made: number; picked: number; rejected: number }
const tally = (made: number, picked = 0, rejected = 0): Tally => ({ made, picked, rejected })
const key = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
const ago = (days: number) => {
  const now = new Date()
  return key(new Date(now.getFullYear(), now.getMonth(), now.getDate() - days))
}

/** Statistics as the server would say them of a library that is told here. */
async function told(page: Page, answer: Record<string, unknown>) {
  const whole = {
    pictures: 60, picked: 12, rejected: 5,
    cards: Array.from({ length: 11 }, (_, at) => ({ source: 'styles_x.csv', name: `LIGHT_Style_${at}`, title: `Style ${at}`, category: 'LIGHT', ...tally(20 + at, Math.max(0, 9 - at), at === 0 ? 3 : 0) })),
    settings: {
      model: [{ value: 'one.safetensors', ...tally(60, 12, 5) }],
      sampler: [{ value: 'Euler a', ...tally(40, 10, 5) }, { value: 'DPM++ 2M', ...tally(20, 2) }],
      scheduler: [{ value: 'Karras', ...tally(60, 12, 5) }],
      steps: Array.from({ length: 9 }, (_, at) => ({ value: 18 - at, ...tally(9 - at, at === 0 ? 2 : 0) })),
      cfg: [{ value: 5, ...tally(60, 12, 5) }],
      size: [{ value: '832x1216', ...tally(50, 10, 5) }, { value: '1024x1024', ...tally(10, 2) }],
      lora: [{ value: 'Storybook', ...tally(8, 1) }, { value: 'Red Fox', ...tally(22) }],
      time: [{ value: 'evening', ...tally(50, 10, 5) }, { value: 'morning', ...tally(10, 2) }],
    },
    days: [{ day: ago(3), ...tally(20, 4, 5) }, { day: ago(0), ...tally(40, 8) }],
    last: [],
    all: { pictures: 60, models: [{ name: 'one.safetensors', count: 60 }], sources: ['sheet'] },
    disk: { files: 60, bytes: 48_000_000, folder: 'D:\\x', gone: 0, keep: 0, inside: false, open: true },
    ...answer,
  }
  await page.route(/\/nyxdiffusion\/stats/, (route) => route.fulfill({ json: whole }))
  await open(page)
  await goTo(page, 'Statistics')
}
const part = (page: Page, name: string) => page.getByRole('region', { name, exact: true })
const list = (page: Page) => page.locator('main table').first()
const names = (page: Page) => list(page).locator('tbody button').evaluateAll((all) => all.map((one) => one.getAttribute('aria-label')!.replace('Show in the library: ', '')))

test('[STATS-004] one list with tabs: eight rows, all on asking, by picked or by made; the rejected and the rate in the row', async ({ page }) => {
  await told(page, {})
  await expect(list(page).locator('tbody tr')).toHaveCount(8)
  expect((await names(page))[0]).toBe('Style 0')
  await expect(list(page).locator('tbody tr').first().locator('td')).toHaveText([/^Style 0/, '', '9 of 20', '3', '45 %'])
  await page.getByRole('radio', { name: 'Picked of rated' }).click()
  await expect(list(page).locator('tbody tr').first().locator('td').last()).toHaveText('75 %')
  await page.getByRole('radio', { name: 'Most made' }).click()
  expect((await names(page))[0]).toBe('Style 10')
  // Nothing marked either way is no data, not 0 %.
  await expect(list(page).locator('tbody tr').first().locator('td').last()).toHaveText('No data')
  await page.getByRole('button', { name: 'Show all 11' }).click()
  await expect(list(page).locator('tbody tr')).toHaveCount(11)
  await page.getByRole('button', { name: 'Show fewer' }).click()
  await expect(list(page).locator('tbody tr')).toHaveCount(8)
  for (const [name, rows] of [['Checkpoints', ['one']], ['LoRA', ['Red Fox', 'Storybook']], ['Sampler', ['Euler a', 'DPM++ 2M']], ['Schedule type', ['Karras']]] as const) {
    await page.getByRole('radio', { name, exact: true }).click()
    expect(await names(page)).toEqual(rows)
  }
  // What is the same on all pictures is said once, without a bar.
  await expect(part(page, 'The same on all of them')).toContainText('CFG5')
  await expect(part(page, 'CFG')).toHaveCount(0)
  // The choice stays after another station.
  await goTo(page, 'Recipes')
  await goTo(page, 'Statistics')
  await expect(page.getByRole('radio', { name: 'Schedule type' })).toBeChecked()
})

test('[STATS-005] the bars are walked with the arrows, say their numbers and open the library by Enter', async ({ page }) => {
  await told(page, {})
  const days = part(page, 'By day').getByRole('button')
  // Two days with pictures, two between them without: nothing to press there.
  await expect(days).toHaveCount(2)
  await expect(days.first()).toHaveAccessibleName(/: 20 made, 4 picked, 5 rejected, 11 not rated\. Picked of all: 20 %$/)
  await days.last().focus()
  await page.keyboard.press('ArrowLeft')
  await expect(days.first()).toBeFocused()
  await expect(page.getByRole('tooltip')).toContainText('20 made, 4 picked, 5 rejected, 11 not rated')
  await expect(part(page, 'By day').locator('[tabindex="0"]')).toHaveCount(1)
  await page.keyboard.press('Enter')
  await expect(current(page)).toHaveText('Library')
  const asked = page.getByRole('search', { name: 'Search the library' })
  await expect(asked.getByRole('button', { name: /^Date: / })).toBeVisible()
  await expect(asked.getByRole('button', { name: 'Clear the filter Date' })).toBeVisible()
  await expect(asked.getByRole('combobox', { name: 'Made with' })).toHaveText('Made here')

  // A time of day is a filter of the library too.
  await goTo(page, 'Statistics')
  const sent = page.waitForRequest((one) => one.url().endsWith('/library/search') && one.postDataJSON().time === 'evening')
  await part(page, 'Time of day').getByRole('button', { name: /^Evening/ }).click()
  await sent
  await expect(asked.getByRole('combobox', { name: 'Time of day' })).toHaveText('Evening')
})

test('[STATS-006] more values than have room: the most made as bars, every one in a list; a style never picked opens its pictures', async ({ page }) => {
  await told(page, {})
  const steps = part(page, 'Steps')
  // In the order of their numbers, the two least made left out.
  expect(await steps.locator('[data-bar]').evaluateAll((all) => all.map((one) => one.getAttribute('data-bar')))).toEqual(['12', '13', '14', '15', '16', '17', '18'])
  await expect(steps).toContainText('Picked most: 18')
  await steps.getByRole('button', { name: 'Show all 9' }).click()
  await expect(steps.locator('tbody tr')).toHaveCount(9)
  await expect(steps.locator('tbody tr').first()).toContainText('100 of 1')
  const sent = page.waitForRequest((one) => one.url().endsWith('/library/search') && one.postDataJSON().card?.name === 'LIGHT_Style_10')
  await part(page, 'Never picked').getByRole('button', { name: 'Show in the library: Style 10' }).click()
  await sent
  await expect(current(page)).toHaveText('Library')
})

for (const [from, unit, most] of [[61, 'By day', 62], [200, 'By week', 62], [1500, 'By month', 62], [4000, 'By year', 13]] as const) {
  test(`[STATS-007] pictures of ${from} days are shown ${unit.toLowerCase()}, never as hundreds of bars`, async ({ page }) => {
    await told(page, { days: [{ day: ago(from), ...tally(20, 4) }, { day: ago(Math.floor(from / 2)), ...tally(7) }, { day: ago(0), ...tally(33, 8) }] })
    const bars = part(page, unit).getByRole('button')
    await expect(bars).toHaveCount(3)
    expect(await part(page, unit).getByRole('group').locator('> *').count()).toBeLessThanOrEqual(most)
    // Nothing is lost at the edges of a bar.
    const made = await bars.evaluateAll((all) => all.reduce((sum, one) => sum + Number(/: (\d+) made/.exec(one.getAttribute('aria-label')!)![1]), 0))
    expect(made).toBe(60)
  })
}

test('[STATS-008] one day, one picture, none of a kind: no empty bars, and every list says what it is without', async ({ page }) => {
  await told(page, {
    pictures: 1, picked: 0, rejected: 0, cards: [], last: [],
    days: [{ day: ago(0), ...tally(1) }],
    settings: Object.fromEntries([['model', 'one.safetensors'], ['steps', 20], ['cfg', 5], ['size', '832x1216'], ['time', 'day']].map(([name, value]) => [name, [{ value, ...tally(1) }]])),
  })
  await expect(page.getByText('None of these pictures was made with styles.')).toBeVisible()
  await expect(page.locator('[data-bar]')).toHaveCount(0)
  await expect(page.getByRole('region', { name: /^By / })).toHaveCount(0)
  await expect(part(page, 'Last picked')).toHaveCount(0)
  await expect(page.getByText('Nothing picked yet')).toBeVisible()
  await expect(part(page, 'The same on all of them')).toContainText('832 × 1216')
  await page.getByRole('radio', { name: 'LoRA', exact: true }).click()
  await expect(page.getByText('None of these pictures was made with a LoRA.')).toBeVisible()
  await expect(page.getByText(/^Deleted pictures are counted too/)).toBeVisible()
})

test('[STATS-009] the last picked picture opens in the library, large, with the picked ones behind it', async ({ page, request }) => {
  await makeSheet(request, 'a lighthouse picked last', 2)
  await settled(request)
  const [one] = (await sheets(request))[0].pictures
  expect((await request.post('/nyxdiffusion/mark', { data: { id: one.id, picked: true } })).ok()).toBe(true)
  await open(page)
  await goTo(page, 'Statistics')
  await part(page, 'Last picked').getByRole('button', { name: /a lighthouse picked last/ }).first().click()
  const large = page.getByRole('dialog')
  await expect(large).toBeVisible()
  await expect(large.locator(`img[src*="${one.id}"]`).first()).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(current(page)).toHaveText('Library')
  await expect(page.getByRole('search', { name: 'Search the library' }).getByRole('radio', { name: 'Picked' })).toBeChecked()
  await expect(page.locator(`[data-found="${one.id}"]`)).toBeVisible()
})

test('[STATS-010] nothing runs out of the page in the smallest window, in Russian too', async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem('nyxdiffusion.language', 'ru'))
  const long = 'a_very_long_name_of_a_checkpoint_that_goes_on_and_on_v12_final_fp16.safetensors'
  await page.route(/\/nyxdiffusion\/stats/, async (route) => {
    const answer = await (await route.fetch()).json()
    answer.pictures = 9
    answer.all = { pictures: 9, models: [{ name: long, count: 9 }], sources: ['sheet'] }
    answer.cards = [{ source: 'styles_x.csv', name: long, title: long, category: 'LIGHT', ...tally(9, 3, 1) }]
    answer.settings = { ...answer.settings, model: [{ value: long, ...tally(9, 3, 1) }], size: [[832, 1216], [1216, 832], [1024, 1024], [1536, 640]].map(([w, h]) => ({ value: `${w}x${h}`, ...tally(3, 1) })) }
    await route.fulfill({ json: answer })
  })
  await page.goto('/nyxdiffusion/ui')
  await page.getByRole('navigation').getByRole('button', { name: 'Статистика', exact: true }).click()
  await page.setViewportSize({ width: 960, height: 700 })
  await expect(page.getByRole('region', { name: 'Размер', exact: true })).toBeVisible()
  const over = await page.locator('main').last().evaluate((main) => [main, ...main.querySelectorAll('section, table, dl')].filter((one) => one.scrollWidth > one.clientWidth + 1).map((one) => one.getAttribute('aria-label') ?? one.tagName))
  expect(over).toEqual([])
})
