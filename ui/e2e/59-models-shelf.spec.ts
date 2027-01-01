import { expect, test, type Page } from '@playwright/test'

import { goTo, makeSheet, open } from './helpers'
import { modelTitle } from '../src/lib/modelTitle'

// Remarks 18a–18d: the models shelf fills its width, a model without a preview says what it is,
// the details open for a model chosen and never scroll sideways, the main button stays in sight.
const detail = (page: Page) => page.getByRole('complementary', { name: 'The chosen model' })
const tile = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const packs = (page: Page) => page.getByRole('navigation', { name: 'Style packs' })
const loras = async (page: Page) => {
  await goTo(page, 'Generate')
  await packs(page).getByRole('button', { name: /^LoRAs/ }).click()
  await expect(tile(page, 'detail_slider')).toBeVisible()
}
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')

/** The shelf's answers with some models changed, and a preview for those said to have one. */
async function changed(page: Page, changes: Record<string, Record<string, unknown>>, copies = 0) {
  await page.route('**/nyxdiffusion/models?kind=loras*', async (route) => {
    const answer = await route.fetch()
    const body = (await answer.json()) as { models: { name: string; file: string; folder: string }[] }
    body.models = body.models.map((entry) => ({ ...entry, ...changes[entry.name] }))
    const first = body.models.find((entry) => entry.name === 'detail_slider')
    if (first) for (let n = 0; n < copies; n++) body.models.push({ ...first, name: `copy_${n}`, file: `copies/copy_${n}.safetensors`, folder: 'copies' })
    await route.fulfill({ response: answer, json: body })
  })
  await page.route('**/nyxdiffusion/models/loras/picture*', (route) => route.fulfill({ contentType: 'image/png', body: PIXEL }))
}

const LONG = `<h2>Elizabeth</h2><p>A character LoRA, see <a href="https://civitai.com/models/1234567890/with-a-very-long-address-that-has-no-place-to-break">https://civitai.com/models/1234567890/with-a-very-long-address-that-has-no-place-to-break</a> or <a href="javascript:window.broken=1">this</a>.</p>
<p>Weight&nbsp;: 0.8 - 1</p><ul><li>Trigger : <strong>eliburial</strong></li><li>second &amp; last</li></ul><script>window.broken = 1</script><img src="https://example.invalid/a.png" onerror="window.broken=1"><p>${'word '.repeat(120)}</p>`

// A page still asking when its test ends must not fail it.
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

test('no details until a model is chosen; then they open beside it and close again', async ({ page }) => {
  await open(page)
  await loras(page)
  await expect(detail(page)).toHaveCount(0)
  await tile(page, 'detail_slider').click()
  await expect(detail(page).getByRole('heading', { name: 'detail_slider' })).toBeVisible()
  // No preview: no empty frame in the details.
  await expect(detail(page).getByRole('button', { name: /large$/ })).toHaveCount(0)
  await detail(page).getByRole('button', { name: 'Close the details' }).click()
  await expect(detail(page)).toHaveCount(0)
  // The star of a tile, by the keyboard, does not choose the tile.
  await page.getByRole('button', { name: 'Star detail_slider' }).press('Enter')
  await expect(page.getByRole('button', { name: 'Remove detail_slider from favourites' })).toBeVisible()
  await expect(detail(page)).toHaveCount(0)
  await page.getByRole('button', { name: 'Remove detail_slider from favourites' }).press('Enter')
  await expect(page.getByRole('button', { name: 'Star detail_slider' })).toBeVisible()
})

test('the description keeps its paragraphs, lists and links, runs nothing, and never scrolls sideways', async ({ page }) => {
  const asked: string[] = []
  page.on('request', (request) => asked.push(request.url()))
  await changed(page, { detail_slider: { description: LONG, file: `a/${'x'.repeat(150)}.safetensors`, name: 'detail_slider' } })
  await open(page)
  await loras(page)
  await tile(page, 'detail_slider').click()
  const box = detail(page)
  await expect(box.getByRole('listitem')).toHaveText(['Trigger : eliburial', 'second & last'])
  // A written-out address is told by its site; an address that is not a web one is no link.
  await expect(box.getByRole('link')).toHaveText(['civitai.com'])
  await expect(box.getByRole('link')).toHaveAttribute('href', /^https:\/\/civitai\.com\/models\/1234567890/)
  await expect(box.getByRole('link')).toHaveAttribute('rel', /noopener/)
  await expect(box).not.toContainText('window.broken')
  expect(await page.evaluate('window.broken')).toBeUndefined()
  expect(asked.filter((url) => url.includes('example.invalid'))).toEqual([])

  const more = box.getByRole('button', { name: 'More', exact: true })
  const tall = () => box.getByRole('listitem').last().evaluate((element) => element.parentElement!.parentElement!.clientHeight)
  const before = await tall()
  expect(before).toBeLessThan(90)
  await more.click()
  expect(await tall()).toBeGreaterThan(before * 2)
  const wide = () => page.evaluate(`[...document.querySelectorAll('aside[aria-label="The chosen model"], aside[aria-label="The chosen model"] *')].filter((one) => one.clientWidth && one.scrollWidth > one.clientWidth + 1 && getComputedStyle(one).overflowX !== 'hidden' && getComputedStyle(one).display !== 'inline').map((one) => one.outerHTML.slice(0, 300) + one.scrollWidth + '>' + one.clientWidth)`)
  expect(await wide()).toEqual([])
  await box.getByRole('button', { name: 'Show less', exact: true }).click()
  expect(await tall()).toBe(before)
  // The main button is in sight whatever the length.
  await more.click()
  await expect(box.getByRole('button', { name: 'Use it' })).toBeInViewport()
})

test('a short description has no More', async ({ page }) => {
  await open(page)
  await loras(page)
  await tile(page, 'detail_slider').click()
  await expect(detail(page)).toContainText('More or less detail.')
  await expect(detail(page).getByRole('button', { name: 'More', exact: true })).toHaveCount(0)
})

test('trigger words: all, none, one at a time; the weight is one with the request', async ({ page }) => {
  await open(page)
  await loras(page)
  await tile(page, 'detail_slider').click()
  const box = detail(page)
  const ticked = box.getByRole('checkbox', { checked: true })
  await box.getByRole('button', { name: 'Select all' }).click()
  await expect(ticked).toHaveText(['detailed', 'sharp focus', 'intricate'])
  await box.getByRole('button', { name: 'Select none' }).click()
  await expect(ticked).toHaveCount(0)
  await box.getByRole('checkbox', { name: 'detailed' }).click()
  await expect(box.getByRole('button', { name: 'Select all' })).toBeVisible()

  await box.getByRole('button', { name: 'Use it' }).click()
  const chip = page.getByRole('button', { name: /^detail_slider 0\.60: / })
  await expect(chip).toBeVisible()
  await chip.click()
  const popover = page.getByRole('dialog', { name: 'detail_slider: its weight and trigger words' })
  await popover.getByRole('slider').focus()
  await page.keyboard.press('ArrowRight')
  await expect(box.getByRole('slider')).toHaveAttribute('aria-valuenow', '0.65')
  // Kept from the popover, it is the details' own once the LoRA is out of the request.
  const noted = page.waitForResponse((answer) => answer.url().endsWith('/models/note'))
  await popover.getByRole('checkbox', { name: 'Keep this weight and these words for next time' }).check()
  await noted
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Remove detail_slider', exact: true }).click()
  await expect(box.getByRole('slider')).toHaveAttribute('aria-valuenow', '0.65')
  await page.request.post('/nyxdiffusion/models/note', { data: { kind: 'loras', file: 'detail_slider.safetensors', weight: null, triggers: null } })
})

test('a note is asked for, kept when left, and gone when emptied', async ({ page }) => {
  await open(page)
  await loras(page)
  await tile(page, 'detail_slider').click()
  const field = detail(page).getByLabel('Your note')
  await expect(field).toHaveCount(0)
  await detail(page).getByRole('button', { name: 'Add a note' }).click()
  await expect(field).toBeFocused()
  // Left empty: asked for again.
  await field.blur()
  await expect(field).toHaveCount(0)
  await detail(page).getByRole('button', { name: 'Add a note' }).click()
  await field.fill('good for eyes')
  await field.blur()
  await expect(field).toHaveValue('good for eyes')
  await tile(page, 'knight_girl').click()
  await expect(field).toHaveCount(0)
  await tile(page, 'detail_slider').click()
  await expect(field).toHaveValue('good for eyes')
  await field.fill('')
  await field.blur()
  await expect(detail(page).getByRole('button', { name: 'Add a note' })).toBeVisible()
})

test('tiles fill the width; previews open large; without any preview, rows with the base and the size', async ({ page }) => {
  await changed(page, { detail_slider: { picture: true }, knight_girl: { size: 3 * 1024 ** 3, base: '' } }, 40)
  await open(page)
  await loras(page)
  // A row of words where no model of the folder has a picture.
  await expect(tile(page, 'knight_girl')).toContainText(/base unknown.*3\.0 GB/)
  expect((await tile(page, 'knight_girl').boundingBox())!.height).toBeLessThan(80)
  // The copies share a picture: their rows reach the right edge.
  const reach = () =>
    page.evaluate(`(() => {
      const tiles = [...document.querySelectorAll('[data-model-file^="copies/"]')]
      const grid = tiles[0].closest('[data-near]').parentElement.getBoundingClientRect()
      return Math.round(grid.right - Math.max(...tiles.map((one) => one.getBoundingClientRect().right)))
    })()`)
  expect(await reach()).toBeLessThanOrEqual(1)
  // Chosen low in the list, the tile stays in sight though the details take their width.
  // Only those near the view are in the page: gone to by steps.
  await expect(async () => {
    await page.locator('main .overflow-y-auto').filter({ has: page.locator('[data-model-file]') }).last().evaluate((box) => (box.scrollTop += box.clientHeight / 2))
    await tile(page, 'copy_39').scrollIntoViewIfNeeded({ timeout: 200 })
  }).toPass({ timeout: 20_000, intervals: [50] })
  await tile(page, 'copy_39').click()
  await expect(detail(page)).toBeVisible()
  await expect(tile(page, 'copy_39')).toBeInViewport()
  expect(await reach()).toBeLessThanOrEqual(1)

  const open_large = detail(page).getByRole('button', { name: 'Show the preview of copy_39 large' })
  const large = page.getByRole('dialog', { name: 'The preview of copy_39' })
  await open_large.click()
  await expect(large).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(large).toHaveCount(0)
  await expect(detail(page)).toBeVisible()
  await expect(open_large).toBeFocused()
  await open_large.click()
  await large.click({ position: { x: 20, y: 20 } })
  await expect(large).toHaveCount(0)
})

test('a preview is set from a file or the newest result; one that is refused says why', async ({ page }) => {
  await makeSheet(page.request, 'a preview to be', 1)
  const sent: { url: string; size: number }[] = []
  let refuse = true
  await page.route('**/nyxdiffusion/models/loras/preview*', (route) => {
    sent.push({ url: route.request().url(), size: route.request().postDataBuffer()?.length ?? 0 })
    return refuse ? route.fulfill({ status: 409, json: { error: 'That model already has a preview.' } }) : route.fulfill({ json: { picture: true } })
  })
  await page.route('**/nyxdiffusion/models/loras/picture*', (route) => route.fulfill({ contentType: 'image/png', body: PIXEL }))
  await open(page)
  await loras(page)
  await tile(page, 'detail_slider').click()
  const set = detail(page).getByRole('group', { name: 'Set a preview' })
  await set.locator('input[type=file]').setInputFiles({ name: 'a.png', mimeType: 'image/png', buffer: PIXEL })
  await expect(page.getByRole('alert')).toContainText('That model already has a preview.')
  await expect(set).toBeVisible()
  expect(sent[0].size).toBe(PIXEL.length)
  expect(sent[0].url).toContain('file=detail_slider.safetensors')
  refuse = false
  await set.getByRole('button', { name: 'The newest result' }).click()
  await expect(set).toHaveCount(0)
  await expect(detail(page).getByRole('button', { name: 'Show the preview of detail_slider large' })).toBeVisible()
  expect(sent[1].size).toBeGreaterThan(PIXEL.length)
})

test('a preview that cannot be read leaves the kind, the base and the size', async ({ page }) => {
  await changed(page, { detail_slider: { picture: true, size: 5 * 1024 * 1024 } })
  await page.route('**/nyxdiffusion/models/loras/picture*', (route) => route.fulfill({ status: 404, body: '' }))
  await open(page)
  await loras(page)
  await expect(tile(page, 'detail_slider')).toContainText('5 MB')
  await tile(page, 'detail_slider').click()
  await expect(detail(page).getByRole('button', { name: /large$/ })).toHaveCount(0)
})

test('a model for another base keeps a readable name and says what it is for', async ({ page }) => {
  await open(page)
  await loras(page)
  await page.getByRole('button', { name: /^Do not fit this checkpoint \(/ }).click()
  const old = tile(page, 'old_ink')
  await expect(old).toContainText('SD 1.5')
  expect(await old.evaluate((element) => Number(element.ownerDocument.defaultView!.getComputedStyle(element).opacity))).toBe(1)
})

test('a tile names its model in words, and nothing under it is cut', async ({ page }) => {
  expect(modelTitle('Heirloom_ember_illu-000012')).toBe('Heirloom ember illu')
  expect(modelTitle('Character_-_Twin_from_Atomic')).toBe('Character - Twin from Atomic')
  expect(modelTitle('brigitta-illu-nvwls-v1')).toBe('brigitta-illu-nvwls-v1')
  // Six digits are a step only at the end after a dash; a name of nothing else is left as it is.
  expect(modelTitle('style_2024')).toBe('style 2024')
  expect(modelTitle('___')).toBe('___')
  await changed(page, { detail_slider: { picture: true, base: 'SDXL', line: 'Illustrious' } })
  const tall = '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="900"><rect width="300" height="900"/></svg>'
  await page.route('**/nyxdiffusion/models/loras/picture*', (route) => route.fulfill({ contentType: 'image/svg+xml', body: tall }))
  await open(page)
  await loras(page)
  const one = tile(page, 'detail_slider')
  await expect(one).toContainText('detail slider')
  await expect(one).not.toContainText('detail_slider')
  // A tall preview does not stretch its frame.
  const frame = (await one.locator('img').locator('..').boundingBox())!
  expect(Math.abs(frame.height / frame.width - 32 / 25)).toBeLessThan(0.02)
  const lines = one.locator('span.truncate')
  await expect(lines.first()).toHaveText('SDXL · Illustrious')
  for (const line of await lines.all()) expect(await line.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0)
})
