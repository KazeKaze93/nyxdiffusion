import { expect, test, type Page } from '@playwright/test'

import { splitKeys } from '../src/lib/tips'
import { goTo, open, results, station, tab, splitFrame, ownSettings } from './helpers'

// Remark 18j (the results before the first picture) and 18p (sizes of text, tooltips, the size of
// the interface, the sign).

const panel = (page: Page) => page.locator('aside').last()
/** One prompt for the frame: another test's regions may be remembered. */
async function whole(page: Page) {
  const off = panel(page).getByRole('button', { name: 'Remove regions' })
  if (await off.count()) await off.click()
}
const tip = (page: Page) => page.locator('body > [role="tooltip"]')

// A page still asking when its test ends must not fail it.
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

test('no pictures yet: two ways to begin, then what will be made and its button', async ({ page }) => {
  await page.route('**/nyxdiffusion/library', async (route) => {
    const answer = await route.fetch()
    await route.fulfill({ response: answer, json: { ...(await answer.json()), sheets: [] } })
  })
  await open(page)
  await results(page)
  const empty = page.locator('main').getByRole('status')
  await expect(empty.getByRole('heading', { name: 'No pictures yet' })).toBeVisible()
  await expect(empty.getByRole('button', { name: /^Generate/ })).toHaveCount(0)

  // To the one field of the prompt.
  await empty.getByRole('button', { name: 'Write a prompt' }).click()
  const words = panel(page).getByLabel('Prompt', { exact: true })
  await expect(words).toBeFocused()
  // Blanks are not a prompt.
  await words.fill('   ')
  await expect(empty.getByRole('heading', { name: 'No pictures yet' })).toBeVisible()
  await words.fill('a quiet harbour')
  await expect(empty.getByRole('heading', { name: 'Ready to generate' })).toBeVisible()
  await expect(empty).toContainText('a quiet harbour')
  await expect(empty).toContainText(/\d+ × \d+/)

  // A style alone is enough: its words are the prompt.
  await words.fill('')
  await empty.getByRole('button', { name: 'Choose styles' }).click()
  await expect(tab(page, 'Styles')).toBeChecked()
  await page.getByRole('navigation', { name: 'Style packs' }).getByRole('button', { name: /^All categories \d+$/ }).click()
  await page.locator('main').getByRole('button', { name: 'Knight', exact: true }).click()
  await results(page)
  await expect(empty).toContainText(/knight.*1 style/)

  // A reason not to generate is said, and the button waits.
  await whole(page)
  await splitFrame(page)
  await results(page)
  const make = empty.getByRole('button', { name: /^Generate \d+$/ })
  await expect(make).toBeDisabled()
  await panel(page).getByRole('button', { name: 'Remove regions' }).click()
  await expect(make).toBeEnabled()
  const sent = page.waitForRequest((asking) => asking.url().endsWith('/nyxdiffusion/sheet') && asking.method() === 'POST')
  await make.click()
  expect(((await sent).postDataJSON() as { request: { cards: unknown[] } }).request.cards.length).toBe(1)
  await expect(empty).toHaveCount(0)
})

test('sizes of text: 12 px the least at every station, titles 18 and 16, body 14', async ({ page }) => {
  await open(page)
  const size = (selector: string) => page.locator(selector).first().evaluate((element) => (globalThis as unknown as { getComputedStyle: (e: unknown) => { fontSize: string } }).getComputedStyle(element).fontSize)
  expect(await size('header h1')).toBe('18px')
  expect(await size('aside h2')).toBe('16px')
  expect(await size('#compose-prompt')).toBe('14px')
  for (const name of ['Generate', 'X/Y/Z plot', 'Library', 'Recipes', 'Statistics', 'Catalog', 'Add-ons', 'Settings']) {
    if (!(await station(page, name).count())) continue
    await goTo(page, name)
    const small = (await page.evaluate(`[...document.querySelectorAll('body *')].filter((element) => {
      const own = [...element.childNodes].some((node) => node.nodeType === 3 && node.textContent.trim())
      return own && element.checkVisibility() && parseFloat(getComputedStyle(element).fontSize) < 12
    }).map((element) => element.textContent.trim().slice(0, 40))`)) as string[]
    expect(small, name).toEqual([])
  }
  // No name of the rail is broken or cut.
  const cut = (await page.evaluate(`[...document.querySelectorAll('nav[aria-label="Stations"] button')].filter((one) => one.scrollWidth > one.clientWidth + 1).map((one) => one.textContent)`)) as string[]
  expect(cut).toEqual([])
})

test('tooltips: the page’s own in place of the system’s, with the key apart', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  const compare = station(page, 'X/Y/Z plot')
  const words = (await compare.getAttribute('title'))!
  await compare.hover()
  await expect(tip(page)).toHaveText(words)
  // The system's own has nothing to show while ours is there; the reader still has the words.
  await expect(compare).not.toHaveAttribute('title', /.*/)
  await expect(compare).toHaveAttribute('aria-description', words)
  const box = (await tip(page).boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width)

  // Away from it: gone, and the title is back.
  await page.locator('header h1').hover()
  await expect(tip(page)).toHaveCount(0)
  await expect(compare).toHaveAttribute('title', words)
  await expect(compare).not.toHaveAttribute('aria-description', /.*/)

  // A press takes it away.
  await compare.hover()
  await expect(tip(page)).toBeVisible()
  await page.mouse.down()
  await expect(tip(page)).toHaveCount(0)
  await page.mouse.move(700, 20)
  await page.mouse.up()

  // At the foot of the window it opens over its element, and the keyboard's focus shows it too.
  const make = panel(page).getByRole('button', { name: /^Generate \d+$/ })
  await panel(page).getByLabel('Prompt', { exact: true }).fill('a harbour')
  await expect(make).toBeEnabled()
  await panel(page).getByRole('spinbutton', { name: 'Batch count' }).focus()
  await page.keyboard.press('Tab')
  await expect(make).toBeFocused()
  await expect(tip(page)).toBeVisible()
  await expect(make).toHaveAttribute('title', /.+/)

  // A disabled button says why it is.
  const off = station(page, 'Fix')
  if (await off.isDisabled()) {
    await off.hover({ force: true })
    await expect(tip(page)).toContainText('Pick a picture first, or open one (Ctrl+O)')
  }
})

test('tooltips: a frame keeps its title, an icon button its name', async ({ page }) => {
  await open(page)
  await page.evaluate(`document.body.insertAdjacentHTML('beforeend', '<div id="probe" style="position:fixed;left:300px;top:300px;z-index:99;display:flex"><iframe title="A frame" style="width:120px;height:60px"></iframe><button title="Only a title" style="width:60px;height:60px"></button></div>')`)
  await page.locator('#probe iframe').hover()
  await page.waitForTimeout(700)
  await expect(page.locator('#probe iframe')).toHaveAttribute('title', 'A frame')
  await expect(tip(page)).toHaveCount(0)
  const bare = page.locator('#probe button')
  await bare.hover()
  await expect(tip(page)).toHaveText('Only a title')
  await expect(page.getByRole('button', { name: 'Only a title', exact: true })).toBeVisible()
  await page.locator('header h1').hover()
  await expect(bare).toHaveAttribute('title', 'Only a title')
  await expect(bare).not.toHaveAttribute('aria-label', /.*/)
})

test('tooltips: a title that goes or changes under the pointer does not come back', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  await page.locator('main').getByRole('button', { name: 'Random style per image' }).first().hover()
  await expect(tip(page)).toBeVisible()
  await whole(page)
  const split = panel(page).getByRole('button', { name: 'Open Regional Prompter' })
  await split.hover()
  await expect(tip(page)).toContainText('Open Regional Prompter')
  await split.click()
  await expect(tip(page)).toHaveCount(0)
  // Star: its words change with the press, under the pointer.
  await tab(page, 'Styles').click()
  const cell = page.locator('main [data-cell]').first()
  await cell.hover()
  const star = cell.getByRole('button', { name: /favourite/ })
  await star.hover()
  const before = (await tip(page).textContent())!
  await star.click()
  await page.locator('header h1').hover()
  await expect(star).toHaveAttribute('title', /favourite/)
  expect(await star.getAttribute('title')).not.toBe(before)
  await cell.hover()
  await star.click()
})

test('tooltips: a press on plain words takes it away; a title gone meanwhile is not put back', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  // Words that are no button: the heading of the panel, given a tip for this.
  await panel(page).getByRole('heading', { name: 'Prompt and settings' }).evaluate((one) => one.setAttribute('title', 'Plain words'))
  const head = panel(page).locator('[title="Plain words"]')
  await expect(head).toHaveCount(1)
  const box = (await head.boundingBox())!
  const [x, y] = [box.x + 12, box.y + box.height / 2]
  await page.evaluate('document.activeElement?.blur()') // or the press would move the focus, and that hides it too
  await page.mouse.move(x, y)
  await expect(tip(page)).toHaveText('Plain words')
  await page.mouse.down()
  await expect(tip(page)).toHaveCount(0)
  await page.mouse.up()

  // The title goes, the pointer still on the words and the focus nowhere: it is not put back.
  await panel(page).getByRole('heading', { name: 'Prompt and settings' }).evaluate((one) => one.removeAttribute('title'))
  await page.locator('header h1').hover()
  await expect(head).toHaveCount(0)
})

test('the keys in a tooltip are told from words in brackets', () => {
  expect(splitKeys('Undo (Ctrl+Z)')).toEqual({ words: 'Undo', keys: ['Ctrl', 'Z'] })
  expect(splitKeys('Крупно (V)')).toEqual({ words: 'Крупно', keys: ['V'] })
  expect(splitKeys('Alt+0')).toEqual({ words: '', keys: ['Alt', '0'] })
  expect(splitKeys('Back (Esc)')).toEqual({ words: 'Back', keys: ['Esc'] })
  expect(splitKeys('Redo (Ctrl+Shift+Z)')).toEqual({ words: 'Redo', keys: ['Ctrl', 'Shift', 'Z'] })
  expect(splitKeys('Larger (Ctrl++)')).toEqual({ words: 'Larger', keys: ['Ctrl', '+'] })
  for (const words of ['Size (in pixels)', 'Copies a picture. (from the add-on “Board kit”)', 'A', '', 'Old (V) name', 'Seed 7'])
    expect(splitKeys(words)).toEqual({ words, keys: [] })
})

test('interface size: only in the app’s window, kept, by keys too', async ({ page }) => {
  await open(page)
  await goTo(page, 'Settings')
  await expect(page.getByRole('heading', { name: 'Interface size' })).toBeVisible()
  await expect(page.getByText('In a browser, use the browser’s zoom')).toBeVisible()
  await expect(page.getByRole('radiogroup', { name: 'Interface size' })).toHaveCount(0)

  await ownSettings(page)
  await page.addInitScript(`window.scaled = []; window.__TAURI__ = { core: { invoke: async (command, args) => { if (command === 'set_scale') window.scaled.push(args.percent); return null } } }`)
  await page.reload() // on Settings, as it was left
  const sizes = page.getByRole('radiogroup', { name: 'Interface size' })
  const asked = () => page.evaluate('window.scaled') as Promise<number[]>
  await expect(sizes.getByRole('radio', { name: '100%' })).toBeChecked()
  expect(await asked()).toEqual([100])
  await sizes.getByRole('radio', { name: '125%' }).click()
  await expect(sizes.getByRole('radio', { name: '125%' })).toBeChecked()
  // The keys: up to the largest and no further, a step down, back to 100.
  for (const key of ['Control+=', 'Control+=', 'Control+-']) await page.keyboard.press(key)
  await expect(sizes.getByRole('radio', { name: '125%' })).toBeChecked()
  expect(await asked()).toEqual([100, 125, 150, 125])
  await page.reload() // on Settings, as it was left
  await expect(sizes.getByRole('radio', { name: '125%' })).toBeChecked()
  expect(await asked()).toEqual([125])
  await page.keyboard.press('Control+0')
  await expect(sizes.getByRole('radio', { name: '100%' })).toBeChecked()
  // Something unknown kept: as it was made.
  await page.evaluate(`localStorage.setItem('nyxdiffusion.scale', '9000')`)
  await page.reload()
  await expect.poll(asked).toEqual([100])
})

for (const language of ['en', 'ru', 'zh-CN']) {
  test(`placeholders of the narrow search fields fit: ${language}`, async ({ page }) => {
    await page.addInitScript(`window.localStorage.setItem('nyxdiffusion.language', '${language}')`)
    for (const at of ['civitai', 'library']) {
      await page.addInitScript(`sessionStorage.setItem('nyxdiffusion.begun', '1'); window.localStorage.setItem('nyxdiffusion.station', JSON.stringify({ station: '${at}' }))`)
      await page.goto('/nyxdiffusion/ui')
      await expect(page.locator('input[placeholder]').first()).toBeVisible()
      // A search field also keeps room for its clear button, a little wider than its text is high.
      const cut = await page.evaluate(`(() => {
        const pen = document.createElement('canvas').getContext('2d')
        return [...document.querySelectorAll('input[placeholder]')].filter((field) => {
          if (!field.offsetParent) return false
          const style = getComputedStyle(field)
          pen.font = style.fontWeight + ' ' + style.fontSize + ' ' + style.fontFamily
          // Its own width: a field's clientWidth may already be without the padding.
          const room = field.offsetWidth - 2 - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - (field.type === 'search' ? parseFloat(style.fontSize) + 2 : 0)
          return pen.measureText(field.placeholder).width > room + 0.5
        }).map((field) => field.placeholder)
      })()`)
      expect(cut, at).toEqual([])
    }
  })
}
