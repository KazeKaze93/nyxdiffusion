import { expect, test, type Page } from '@playwright/test'

import { choose, goTo, makeSheet, notice, open, results, settled, station, splitFrame } from './helpers'

// Letter beside the path, regions on Compose, and the check's mark. The fake host
// has no tagger, so the check is put into the library's answer by the test itself.
test.describe.configure({ mode: 'serial' })

const panel = (page: Page) => page.locator('aside')
const words = (page: Page, part: number) => page.getByRole('textbox', { name: new RegExp(`^Prompt of region ${part},`) })

// A page still asking when its test ends must not fail it.
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

test('the rail has Compose › Pick › Fix, then Compare, Letter, Video, Audio and 3D beside the path', async ({ page }) => {
  await open(page)
  const nav = page.getByRole('navigation', { name: 'Stations' })
  await expect(nav.locator(':is([data-group="path"], [data-group="beside"]) button')).toHaveText(['Generate', 'Fix', 'X/Y/Z plot', 'Letter', 'Video', 'Audio', '3D'])
})

test('regions: split, shares, parts, the request sent, and taken off with Undo', async ({ page, request }) => {
  await open(page)
  await goTo(page, 'Generate')
  await expect(panel(page)).toContainText(/Regional Prompter\s*off/)
  // After ControlNet, and all of them after the prompt.
  const text = await panel(page).first().innerText()
  expect(text.indexOf('ControlNet')).toBeLessThan(text.indexOf('Regional Prompter'))
  expect(text.search(/^Prompt$/m)).toBeLessThan(text.indexOf('ControlNet'))

  await splitFrame(page)
  await expect(page.getByText('Regional Prompter · 2 regions')).toBeVisible()
  await expect(panel(page)).toContainText('Regional Prompter2/4')
  await expect(panel(page)).toContainText('Columns · 50 : 50')

  // The grip: whole percents, none under 10.
  const grip = page.getByRole('separator', { name: 'Between region 1 and region 2' })
  const box = (await grip.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x - 2000, box.y + box.height / 2, { steps: 5 })
  await page.mouse.up()
  await expect(panel(page)).toContainText('Columns · 10 : 90')
  await page.getByRole('button', { name: 'Make them equal' }).click()
  await expect(panel(page)).toContainText('Columns · 50 : 50')
  await expect(page.getByRole('button', { name: 'Make them equal' })).toBeDisabled()

  // An empty part stops the sheet.
  await panel(page).getByLabel('Prompt', { exact: true }).fill('two girls in a garden')
  await expect(page.getByRole('button', { name: /^Generate / })).toBeDisabled()
  await expect(panel(page)).toContainText('Region 1 has no prompt.')

  // Three parts: a Middle one, equal shares; back to two with Undo, since it had words.
  await page.getByRole('button', { name: '3 regions' }).click()
  await expect(panel(page)).toContainText('Columns · 34 : 33 : 33')
  await expect(page.getByText('Middle', { exact: true })).toBeVisible()
  await words(page, 3).fill('a cat')
  await page.getByRole('button', { name: '2 regions' }).click()
  await expect(notice(page)).toContainText('Region 3 taken out.')
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await expect(words(page, 3)).toHaveValue('a cat')
  await page.getByRole('button', { name: '2 regions' }).click()

  // Rows: Top and Bottom, words kept.
  await words(page, 1).fill('red hair, maid dress')
  await page.getByRole('button', { name: 'Rows' }).click()
  await expect(page.getByText('Top', { exact: true })).toBeVisible()
  await expect(words(page, 1)).toHaveValue('red hair, maid dress')
  await page.getByRole('button', { name: 'Columns' }).click()

  // Keeping apart shows its steps only above 0.
  await expect(page.getByText('Isolation: share of the steps')).toHaveCount(0)
  await words(page, 2).fill('blue hair, school uniform')
  await expect(page.getByRole('button', { name: /^Generate / })).toBeEnabled()

  // Esc closes the editor (the first one leaves the words); the request carries the regions as on the screen.
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await expect(page.getByText('Regional Prompter · 2 regions')).toHaveCount(0)
  await expect(panel(page).getByRole('button', { name: /^Generation settings: / })).toContainText('· regions 2')
  const sent = page.waitForRequest((asking) => asking.url().endsWith('/nyxdiffusion/sheet') && asking.method() === 'POST')
  await page.getByRole('button', { name: /^Generate / }).click()
  const body = (await sent).postDataJSON() as { request: { regions: Record<string, unknown> } }
  expect(body.request.regions).toMatchObject({
    across: true,
    ratios: [50, 50],
    prompts: ['red hair, maid dress', 'blue hair, school uniform'],
    negatives: ['', ''],
    strength: 0,
    bound: 0,
    until: 0.4,
  })
  await settled(request)
  // Made, the results show it; the request stays as it was beside them.
  await expect(page.locator('[data-tile]').first()).toBeVisible()
  await expect(panel(page)).toContainText('Regional Prompter2/4')

  // A reload brings them back with the rest of the form, the editor closed.
  await page.reload()
  await goTo(page, 'Generate')
  await expect(panel(page)).toContainText('Regional Prompter2/4')
  await expect(page.getByText('Regional Prompter · 2 regions')).toHaveCount(0)

  // × takes them off, Undo brings them back; Clear likewise.
  await panel(page).getByRole('button', { name: 'Remove regions' }).click()
  await expect(panel(page)).toContainText(/Regional Prompter\s*off/)
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await expect(panel(page)).toContainText('Regional Prompter2/4')
  await page.getByRole('button', { name: 'Clear the prompt' }).click()
  await expect(panel(page)).toContainText(/Regional Prompter\s*off/)
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await expect(panel(page)).toContainText('Regional Prompter2/4')
})

test('with regions a reference is a Pose one; a Character one stops the split', async ({ page, request }) => {
  const card = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAABgAAAAgCAIAAACHPC9vAAAAQUlEQVR4nGM8YaPBQA3ARBVTGEYNGpqBzYIppLHlBDE6b/hY0MRFTKMGEQSjYUQYjIbRiA4jxtEKkiAYfLFGNYMAVq8FmcVXzlIAAAAASUVORK5CYII=',
    'base64',
  )
  expect((await request.post('/nyxdiffusion/references/add?name=someone.png', { data: card })).ok()).toBe(true)
  await open(page)
  await goTo(page, 'Generate')
  await splitFrame(page)
  await expect(panel(page)).toContainText('Regional Prompter2/4')
  await page.getByRole('button', { name: /^Reference images/ }).click()
  await page.getByRole('button', { name: 'someone: press to use it' }).click()
  const kind = panel(page).getByRole('combobox', { name: /is followed/ })
  await expect(kind).toHaveText('Pose')
  await kind.click()
  await expect(page.getByRole('option', { name: 'Character', exact: true })).toHaveAttribute('aria-disabled', 'true')
  await page.keyboard.press('Escape')
  await expect(panel(page)).toContainText('Not with regions: a Pose reference only.')

  // Without regions, a Character reference stops `Split the frame`.
  await panel(page).getByRole('button', { name: 'Remove regions' }).click()
  await choose(page, kind, 'Character')
  await expect(panel(page).getByRole('button', { name: 'Open Regional Prompter' })).toBeDisabled()
  await expect(panel(page)).toContainText('Regions work only with a Pose reference. Remove the Character or Style reference first.')
})

/** The library as the server gives it, with a check put on each picture of the newest sheet. */
async function withChecks(page: Page, checks: Record<string, unknown>[]) {
  await page.route('**/nyxdiffusion/library', async (route) => {
    const answer = await route.fetch()
    const body = await answer.json()
    body.sheets[0].pictures.forEach((picture: { params: Record<string, unknown> }, index: number) => {
      picture.params.regions = { across: true, ratios: [1, 1], prompts: ['red hair, maid', 'blue hair'], negatives: ['', ''] }
      if (checks[index]) picture.params.region_check = checks[index]
    })
    await route.fulfill({ response: answer, json: body })
  })
}

const part = (own: string[], found: string[], others: string[] = [], figures = 1) => ({
  own,
  found,
  others,
  figures,
  share: own.length ? found.length / own.length : null,
  holds: own.length > 0 && found.length / own.length >= 0.5 && !others.length && figures > 0,
})

test('the check: a chip on each checked tile, shorter on small tiles, and the section in the large view', async ({ page, request }) => {
  await makeSheet(request, 'two girls', 4)
  await withChecks(page, [
    { holds: true, by: 'faces', regions: [part(['red hair', 'maid'], ['red hair', 'maid']), part(['blue hair'], ['blue hair'])] },
    { holds: false, by: 'faces', regions: [part(['red hair', 'maid'], ['red hair', 'maid']), part(['blue hair'], [], ['maid'])] },
    { error: 'tagger broke' },
  ])
  await open(page)
  await results(page)
  await page.getByRole('button', { name: 'L', exact: true }).click()
  const tiles = page.locator('.tile-box')
  await expect(tiles.nth(0)).toContainText('2 of 2')
  await expect(tiles.nth(1)).toContainText('Region 2 took region 1’s look')
  await expect(tiles.nth(2)).toContainText('Not checked')
  // The fourth was made with regions and has no check: no chip.
  await expect(tiles.nth(3)).not.toContainText(/ of |Part|Not checked|Cannot tell/)

  await page.getByRole('button', { name: 'S', exact: true }).click()
  await expect(tiles.nth(0).locator('.chip-short')).toBeVisible()
  await expect(tiles.nth(0).locator('.chip-short')).toHaveText('2/2')
  await expect(tiles.nth(1).locator('.chip-short')).toHaveText('Region 2')

  // The large view of the failing one (a click would pick it, and the answer bring the sheets without the test's checks).
  await tiles.nth(1).hover()
  await tiles.nth(1).getByRole('button', { name: /view large/ }).click()
  // The check's chip in the large view's bar opens how it was made, the regions first.
  await page.getByRole('dialog', { name: 'Picture, large' }).getByTitle('The regions: how each region held').click()
  const section = page.getByRole('region', { name: 'The regions' }).first()
  await expect(section).toContainText('Region 2 does not hold: it took region 1’s look.')
  await expect(section).toContainText('does not hold · 0 of 1')
  await expect(section.locator('b')).toHaveText('maid')
  await expect(section).toContainText('Read below the 2 faces found.')
  await page.keyboard.press('Escape')
})

test('a lettered picture stays in the group it had reached, with the Lettered mark', async ({ page, request }) => {
  await makeSheet(request, 'a lighthouse', 2)
  await page.route('**/nyxdiffusion/library', async (route) => {
    const answer = await route.fetch()
    const body = await answer.json()
    const [first, second] = body.sheets[0].pictures
    body.tray = [
      { ...first, picked: true, final: first.id, last: 'lettered', reached: 'fixed', clean: first.id },
      { ...second, picked: true, final: second.id, last: 'lettered', reached: 'finished', clean: second.id },
    ]
    await route.fulfill({ response: answer, json: body })
  })
  await open(page)
  await results(page)
  const footer = page.locator('footer')
  await expect(footer.getByRole('group')).toHaveText(['hires fix', 'fixed'].map((name) => new RegExp(`^${name}`)))
  await expect(footer.getByRole('group', { name: 'lettered' })).toHaveCount(0)
  await expect(footer.getByLabel('Lettered', { exact: true })).toHaveCount(2)
  await expect(station(page, 'Letter')).toBeEnabled()
})
