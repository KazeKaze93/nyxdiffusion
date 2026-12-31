import { expect, test, type Page } from '@playwright/test'

import { current, goTo, makeSheet, notice, open, results, settled, sheets, splitFrame } from './helpers'

// Remarks from the walk-through of 2026-12-21: hints in empty fields, the large view, the regions
// and guide chevrons, favourites, the LoRA block, the left list.
test.describe.configure({ mode: 'serial' })

const nav = (page: Page) => page.getByRole('navigation', { name: 'Style packs' })
const panel = (page: Page) => page.locator('aside')

test('a hint in an empty field has a colour of its own, never the colour of typed text', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  const field = page.getByPlaceholder('Find a style by its name, its description or its tags')
  await expect(field).toBeVisible()
  const colours = await field.evaluate((input) => {
    const home = input.ownerDocument
    const style = home.defaultView!.getComputedStyle
    const probe = home.createElement('span')
    probe.style.color = 'hsl(var(--placeholder))'
    home.body.append(probe)
    const own = style(probe).color
    probe.remove()
    return { hint: style(input, '::placeholder').color, typed: style(input).color, own }
  })
  expect(colours.hint).toBe(colours.own)
  expect(colours.hint).not.toBe(colours.typed)
})

test('a click beside the picture closes the large view; on the picture or after a drag, not', async ({ page, request }) => {
  await makeSheet(request, 'two bells', 2)
  await open(page)
  await results(page)
  await page.locator('.tile-box').first().locator('[data-tile]').dblclick()
  const large = page.getByRole('dialog', { name: 'Picture, large' })
  await expect(large).toBeVisible()
  // The double click that opened it (Library opens on the first click) leaves it open.
  await page.keyboard.press('Escape')
  await goTo(page, 'Library')
  await page.locator('[data-found]').first().dblclick()
  await expect(large).toBeVisible()
  await page.waitForTimeout(500)
  const picture = large.locator('img').first()
  await picture.click()
  await expect(large).toBeVisible()
  const box = (await large.boundingBox())!
  // A press on the backdrop that moves before it lets go is a drag, not a click.
  await page.mouse.move(box.x + 12, box.y + 12)
  await page.mouse.down()
  await page.mouse.move(box.x + 60, box.y + 40, { steps: 4 })
  await page.mouse.up()
  await expect(large).toBeVisible()
  await page.mouse.click(box.x + 12, box.y + 12)
  await expect(large).toHaveCount(0)
})

test('the regions chevron opens and closes the editor, and says which', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  if (await panel(page).getByRole('button', { name: 'Remove regions' }).count()) {
    await panel(page).getByRole('button', { name: 'Remove regions' }).click()
  }
  await splitFrame(page)
  await expect(page.getByText('Regional Prompter · 2 regions')).toBeVisible()
  const closer = panel(page).getByRole('button', { name: 'Close the regions', exact: true })
  await expect(closer).toHaveAttribute('aria-expanded', 'true')
  await closer.click()
  await expect(page.getByText('Regional Prompter · 2 regions')).toHaveCount(0)
  const opener = panel(page).getByRole('button', { name: 'Open the regions', exact: true })
  await expect(opener).toHaveAttribute('aria-expanded', 'false')
  await opener.click()
  await expect(page.getByText('Regional Prompter · 2 regions')).toBeVisible()
  await panel(page).getByRole('button', { name: 'Remove regions' }).click()
})

test('a card unstarred under Favourites leaves at once, the count follows, Undo puts it back', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  await nav(page).getByRole('button', { name: /^All categories \d+$/ }).click()
  for (const name of ['Dragon', 'Griffin']) {
    const tile = page.locator('main [data-cell]').filter({ has: page.getByRole('button', { name, exact: true }) })
    await tile.hover()
    const star = tile.getByRole('button', { name: 'Mark as favourite' })
    if (await star.count()) await star.click()
  }
  await nav(page).getByRole('button', { name: /^Favourites 2$/ }).click()
  const cells = page.locator('main [data-cell]')
  await expect(cells).toHaveCount(2)
  const dragon = cells.filter({ has: page.getByRole('button', { name: 'Dragon', exact: true }) })
  await dragon.hover()
  await dragon.getByRole('button', { name: 'Remove from favourites' }).click()
  await expect(cells).toHaveCount(1)
  await expect(nav(page).getByRole('button', { name: /^Favourites 1$/ })).toBeVisible()
  await expect(notice(page)).toContainText('Dragon is no longer a favourite.')
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await expect(cells).toHaveCount(2)
  await expect(cells.first()).toContainText('Dragon')
  await expect(nav(page).getByRole('button', { name: /^Favourites 2$/ })).toBeVisible()
  // Kept on the server: read anew, both are there.
  await page.reload()
  await nav(page).getByRole('button', { name: /^Favourites 2$/ }).click()
  await expect(cells).toHaveCount(2)
  // Starring outside Favourites still only turns the star.
  for (const name of ['Dragon', 'Griffin']) {
    const tile = cells.filter({ has: page.getByRole('button', { name, exact: true }) }).first()
    await tile.hover()
    await tile.getByRole('button', { name: 'Remove from favourites' }).click()
  }
  await expect(cells).toHaveCount(0)
})

test('the favourites menu says what it makes, and is off with no favourite cards', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  const favourites = nav(page).getByRole('button', { name: /^Favourites \d+$/ })
  await expect(favourites).toHaveText(/0$/)
  await favourites.hover()
  await nav(page).getByRole('button', { name: 'More for Favourites' }).click()
  const item = page.getByRole('menuitem', { name: /^Make previews…/ })
  await expect(item).toBeDisabled()
  await expect(item).toContainText('No favourite styles yet: star a style first.')
  await page.keyboard.press('Escape')

  await nav(page).getByRole('button', { name: /^All categories \d+$/ }).click()
  const tile = page.locator('main [data-cell]').filter({ has: page.getByRole('button', { name: 'Dragon', exact: true }) })
  await tile.hover()
  await tile.getByRole('button', { name: 'Mark as favourite' }).click()
  await favourites.hover()
  await nav(page).getByRole('button', { name: 'More for Favourites' }).click()
  await expect(item).toBeEnabled()
  await expect(item).toContainText('One preview for each favourite style, made in the background.')
  await item.click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await tile.hover()
  await tile.getByRole('button', { name: 'Remove from favourites' }).click()
})

test('LoRAs in one line, its + leads to their shelf; one column of counts; Models is a heading', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  const loras = page.getByRole('region', { name: 'Styles and LoRAs' })
  await expect(loras.getByRole('button', { name: 'Browse' })).toHaveCount(0)
  await expect(loras).toHaveText('Styles and LoRAs0StylesLoRAs')

  await expect(nav(page).getByRole('heading', { name: 'Models' })).toBeVisible()
  // Every count of the list ends at the same x.
  const edges = await nav(page).evaluate((list) =>
    [...list.querySelectorAll('button span.tabular-nums')].map((count) => Math.round(count.getBoundingClientRect().right)),
  )
  expect(edges.length).toBeGreaterThan(4)
  expect(new Set(edges).size).toBe(1)
})

test('variants start at 1, step and type up to 64, and each tool keeps its own', async ({ page, request }) => {
  await makeSheet(request, 'a lighthouse', 1)
  await settled(request)
  const id = (await sheets(request))[0].pictures[0].id
  expect((await request.post('/nyxdiffusion/mark', { data: { id, picked: true } })).ok()).toBe(true)
  await page.addInitScript(`if (!sessionStorage.getItem('opened')) { sessionStorage.setItem('opened', '1'); sessionStorage.setItem('nyxdiffusion.begun', '1'); localStorage.setItem('nyxdiffusion.station', JSON.stringify({ station: 'fix', fixing: '${id}' })) }`)
  await open(page)
  await expect(current(page)).toHaveText('Fix')
  const tool = (name: string) => page.getByRole('button', { name, exact: true }).first()
  const side = page.locator('aside').last()
  const field = side.getByRole('spinbutton', { name: 'Variants' })

  await tool('img2img').click()
  const main = side.getByRole('button', { name: /^img2img · \d+ variants?$/ })
  await expect(field).toHaveValue('1')
  await expect(main).toHaveText('img2img · 1 variant')
  await expect(side.getByRole('button', { name: 'Variants: less' })).toBeDisabled()
  await side.getByRole('button', { name: 'Variants: more' }).click()
  await expect(main).toHaveText('img2img · 2 variants')
  // Typed: a whole number in range counts at once; out of range it is not taken until the field is left, then the nearest end is.
  await field.fill('64')
  await expect(main).toHaveText('img2img · 64 variants')
  await expect(side.getByRole('button', { name: 'Variants: more' })).toBeDisabled()
  await field.fill('65')
  await expect(main).toHaveText('img2img · 64 variants')
  await field.fill('0')
  await field.blur()
  await expect(field).toHaveValue('1')
  await field.fill('3')
  await expect(main).toHaveText('img2img · 3 variants')

  // Another tool keeps its own: Change starts at 1.
  await tool('Change').click()
  await expect(side.getByRole('button', { name: /^Change · \d+ variants?$/ })).toHaveText('Change · 1 variant')
  await expect(field).toHaveValue('1')

  // Read again: Redraw's 3 is kept, and what is sent is that.
  await page.reload()
  await tool('img2img').click()
  await expect(main).toHaveText('img2img · 3 variants')
  const sent = page.waitForRequest((call) => call.url().endsWith('/nyxdiffusion/fix/redraw'))
  await main.click()
  expect((await sent).postDataJSON().count).toBe(3)
  await settled(request)
})

test('tags are offered in the prompt fields of the Fix tools, as in Compose', async ({ page, request }) => {
  await makeSheet(request, 'a lighthouse', 1)
  await settled(request)
  const id = (await sheets(request))[0].pictures[0].id
  expect((await request.post('/nyxdiffusion/mark', { data: { id, picked: true } })).ok()).toBe(true)
  await page.addInitScript(`sessionStorage.setItem('nyxdiffusion.begun', '1'); localStorage.setItem('nyxdiffusion.station', JSON.stringify({ station: 'fix', fixing: '${id}' }))`)
  await open(page)
  const offered = page.getByRole('listbox', { name: 'Tags to put in' })
  for (const name of ['Inpaint', 'img2img', 'Outpaint', 'Text']) {
    await page.getByRole('button', { name, exact: true }).first().click()
    // Text's model pass is folded until there is a text to blend in.
    if (name === 'Text') await page.locator('aside').getByRole('button', { name: 'Model pass' }).click()
    const field = page.locator('aside textarea[aria-autocomplete="list"]').first()
    // Text takes the picture's prompt once the picture is open: typed at that very moment, the words go after it.
    if (name === 'Text') await expect(field).toHaveValue('a lighthouse')
    await field.fill('1girl, ')
    await field.pressSequentially('red')
    await expect(offered.getByRole('option').first(), name).toHaveText(/^red hair/)
    await page.keyboard.press('Enter')
    await expect(field, name).toHaveValue('1girl, red hair, ')
    await field.fill('')
  }
  // Change takes sentences: nothing offered until Ctrl+Space.
  await page.getByRole('button', { name: 'Change', exact: true }).first().click()
  const change = page.getByLabel('What to change')
  await change.fill('Make it night. Give her red')
  await expect(offered).toHaveCount(0)
  await page.keyboard.press('Control+Space')
  await expect(offered.getByRole('option').first()).toHaveText(/^red hair/)
})
