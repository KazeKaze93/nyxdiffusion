import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { expect, test, type Page } from '@playwright/test'

import { goTo, open } from './helpers'

/* The styles and LoRAs written into the prompt as text, and their chips in one row (the user's words of 26.12). */

const port = process.env.NYXD_E2E_PORT ?? '7871'
const styles = join('e2e', port === '7871' ? '.run' : `.run-${port}`, 'styles')
const MANY = 100
const PACK = join(styles, 'styles_zchips.csv')
const row = (...fields: string[]) => fields.map((one) => `"${one}"`).join(',')
const panel = (page: Page) => page.locator('aside').last()
const prompt = (page: Page) => panel(page).locator('#compose-prompt')
const negative = (page: Page) => panel(page).locator('#compose-negative')
const chips = (page: Page) => panel(page).locator('[data-chip]')
const chip = (page: Page, name: string) => chips(page).filter({ hasText: name })
const line = (page: Page) => panel(page).locator('[data-insert]')
const lit = (page: Page, side: string) => panel(page).locator(`[data-lit="${side}"] mark`)

test.beforeAll(() => {
  const rows = [
    row('ZWEAR_Coat', 'red coat, gold buttons, scarf', 'bare shoulders, blurry', '', 'ZWEAR'),
    row('ZWEAR_Hall', 'ballroom, red coat', 'outdoors, blurry', '', 'ZWEAR'),
    row('ZWEAR_Rain', 'rain, wet street', '', '', 'ZWEAR'),
    ...Array.from({ length: MANY }, (_, at) => row(`ZMANY_Style_${at}`, Array.from({ length: 5 }, (_, tag) => `many ${at} tag ${tag}`).join(', '), `no ${at}`, '', 'ZMANY')),
  ]
  writeFileSync(PACK, ['name,prompt,negative_prompt,description,category', ...rows].join('\r\n') + '\r\n')
})
test.afterAll(() => rmSync(PACK, { force: true }))

/** A form of its own, as a kept session. */
async function start(page: Page, form: { prompt?: string; negative?: string; cards?: string[] } = {}) {
  await open(page)
  const { settings } = await (await page.request.get('/nyxdiffusion/options')).json()
  const kept = { ...settings, prompt: '', negative: '', refs: [], controls: [], loras: [], ...form, cards: (form.cards ?? []).map((name) => ({ source: 'styles_zchips.csv', name })) }
  await page.evaluate((kept) => localStorage.setItem('nyxdiffusion.session', kept), JSON.stringify(kept))
  // The page keeps its own form when it is left: what is put in here must outlive that.
  await page.addInitScript((kept) => {
    if (sessionStorage.getItem('put')) return
    sessionStorage.setItem('put', '1')
    localStorage.setItem('nyxdiffusion.session', kept)
  }, JSON.stringify(kept))
  await page.reload()
  await goTo(page, 'Generate')
  await expect(chips(page)).toHaveCount(form.cards?.length ?? 0)
}
const FEW = ['ZWEAR_Coat', 'ZWEAR_Hall', 'ZWEAR_Rain']

test('[GEN-023] a style chosen is written into both fields as text, and its × takes its own words back', async ({ page }) => {
  await start(page, { prompt: '1girl, Scarf', negative: 'lowres' })
  await page.locator('nav').getByRole('button', { name: /^ZWEAR/i }).first().click()
  await page.locator('main [data-cell]').getByRole('button', { name: 'Coat', exact: true }).click()
  await expect(prompt(page)).toHaveValue('1girl, Scarf, red coat, gold buttons')
  await expect(negative(page)).toHaveValue('lowres, bare shoulders, blurry')
  await page.locator('main [data-cell]').getByRole('button', { name: 'Hall', exact: true }).click()
  await expect(prompt(page)).toHaveValue('1girl, Scarf, red coat, gold buttons, ballroom')
  // The pack is in the tooltip alone.
  await expect(chip(page, 'Coat')).toHaveText('Coat')
  await expect(chip(page, 'Coat').locator('[data-chip-body]')).toHaveAttribute('title', /zchips/i)
  // What is sent says that the words are there, and has them once.
  const sent = page.waitForRequest((one) => one.url().endsWith('/nyxdiffusion/sheet') && one.method() === 'POST')
  await panel(page).getByRole('button', { name: /^Generate \d+$/ }).click()
  const { request } = (await sent).postDataJSON()
  expect(request.prompt).toBe('1girl, Scarf, red coat, gold buttons, ballroom')
  expect(request.cards.map((one: { written?: boolean }) => one.written)).toEqual([true, true])
  expect(request.pieces).toBeUndefined()
  await expect.poll(async () => (await (await page.request.post('/nyxdiffusion/library/search', { data: {} })).json()).pictures[0]?.params.prompt).toBe('1girl, Scarf, red coat, gold buttons, ballroom')

  await panel(page).getByRole('button', { name: 'Remove Coat', exact: true }).click()
  await expect(prompt(page)).toHaveValue('1girl, Scarf, red coat, ballroom')
  await expect(negative(page)).toHaveValue('lowres, blurry, outdoors')
})

test('[GEN-024] pointing at a chip marks its words in both fields, brings them into view and lets them go', async ({ page }) => {
  await start(page, { prompt: Array.from({ length: 90 }, (_, at) => `word ${at}`).join(', '), cards: FEW })
  await expect(prompt(page)).toHaveValue(/wet street$/)
  await prompt(page).evaluate((field) => (field.scrollTop = 0))
  await chip(page, 'Rain').hover()
  await expect(lit(page, 'prompt')).toHaveText(['rain', 'wet street'])
  await expect(lit(page, 'negative')).toHaveCount(0)
  // The mark lies where the word is: inside the field, in sight.
  const [mark, field] = [(await lit(page, 'prompt').first().boundingBox())!, (await prompt(page).boundingBox())!]
  expect(mark.y).toBeGreaterThanOrEqual(field.y)
  expect(mark.y + mark.height).toBeLessThanOrEqual(field.y + field.height)
  await chip(page, 'Coat').hover()
  await expect(lit(page, 'negative')).toHaveText(['bare shoulders', 'blurry'])
  await page.mouse.move(5, 5)
  await expect(panel(page).locator('[data-lit]')).toHaveCount(0)
  expect(await prompt(page).evaluate((field) => field.scrollTop)).toBe(0)
  // By the keyboard as well.
  await chip(page, 'Coat').locator('[data-chip-body]').focus()
  await expect(lit(page, 'prompt').first()).toHaveText('red coat')
})

test('[GEN-025] Ctrl+Z gives back the text with its chips; erasing the words takes the chip off', async ({ page }) => {
  await start(page, { prompt: 'sky', cards: FEW })
  await expect(prompt(page)).toHaveValue('sky, red coat, gold buttons, scarf, ballroom, rain, wet street')
  const whole = await prompt(page).inputValue()
  await prompt(page).fill('sky, ballroom, rain, wet street')
  await expect(chips(page)).toHaveText(['Hall', 'Rain'])
  await prompt(page).press('Control+z')
  await expect(prompt(page)).toHaveValue(whole)
  await expect(chips(page)).toHaveText(['Coat', 'Hall', 'Rain'])
  await prompt(page).press('Control+Shift+z')
  await expect(chips(page)).toHaveText(['Hall', 'Rain'])
  await prompt(page).press('Control+z')
  // A chip taken off comes back the same way.
  await panel(page).getByRole('button', { name: 'Remove Rain', exact: true }).click()
  await expect(prompt(page)).toHaveValue('sky, red coat, gold buttons, scarf, ballroom')
  await prompt(page).press('Control+z')
  await expect(prompt(page)).toHaveValue(whole)
  // Typed letters come back together, the user's words as any others.
  await prompt(page).press('End')
  await prompt(page).pressSequentially(', cat')
  await expect(prompt(page)).toHaveValue(`${whole}, cat`)
  await prompt(page).press('Control+z')
  await expect(prompt(page)).toHaveValue(whole)
  // What it was before the page was closed is what it is after.
  await page.reload()
  await expect(prompt(page)).toHaveValue(whole)
  await expect(chips(page)).toHaveText(['Coat', 'Hall', 'Rain'])
  await panel(page).getByRole('button', { name: 'Remove Coat', exact: true }).click()
  await expect(prompt(page)).toHaveValue('sky, red coat, ballroom, rain, wet street')
})

test('[STYLE-022] a chip is dragged to any row, the line says where it lands; Esc and its own place change nothing', async ({ page }) => {
  await start(page, { prompt: 'sky, <lora:fake_ink:0.8>, {sg:zwear}', cards: ['ZWEAR_Coat', 'ZWEAR_Rain', ...Array.from({ length: 9 }, (_, at) => `ZMANY_Style_${at}`)] })
    .catch(() => undefined)
  const all = chips(page)
  await expect(all).toHaveCount(13)
  const before = await prompt(page).inputValue()
  const boxes = await all.evaluateAll((list) => list.map((one) => one.getBoundingClientRect().toJSON()))
  expect(boxes[12].y).toBeGreaterThan(boxes[0].y + 40)
  const grab = async (at: number) => {
    await page.mouse.move(boxes[at].x + 20, boxes[at].y + 12)
    await page.mouse.down()
  }
  // Up over the rows, before the first one.
  await grab(12)
  await page.mouse.move(boxes[4].x + 10, boxes[4].y + 12, { steps: 4 })
  await expect(line(page)).toBeVisible()
  await expect(page.locator('[data-chip-ghost]')).toHaveCount(1)
  // Nothing is written until it is let go.
  await expect(prompt(page)).toHaveValue(before)
  await page.keyboard.press('Escape')
  await expect(line(page)).toBeHidden()
  await expect(page.locator('[data-chip-ghost]')).toHaveCount(0)
  await page.mouse.up()
  await expect(prompt(page)).toHaveValue(before)
  // To its own place.
  await grab(5)
  await page.mouse.move(boxes[5].x + 40, boxes[5].y + 16, { steps: 4 })
  await expect(line(page)).toBeHidden()
  await page.mouse.up()
  await expect(prompt(page)).toHaveValue(before)
  await expect(page.getByRole('dialog')).toHaveCount(0)

  await grab(12)
  await page.mouse.move(boxes[0].x + 4, boxes[0].y + 10, { steps: 6 })
  const last = (await all.nth(12).textContent())!
  await page.mouse.up()
  await expect(all.first()).toHaveText(last)
  await expect(prompt(page)).toHaveValue(/^sky, many 8 tag 0, many 8 tag 1/)
  // And down: the LoRA goes after all.
  const lora = await all.evaluateAll((list) => list.findIndex((one) => /LoRA/.test(one.textContent!)))
  const now = await all.evaluateAll((list) => list.map((one) => one.getBoundingClientRect().toJSON()))
  await page.mouse.move(now[lora].x + 20, now[lora].y + 12)
  await page.mouse.down()
  await page.mouse.move(now[12].x + now[12].width + 8, now[12].y + 14, { steps: 6 })
  await page.mouse.up()
  await expect(prompt(page)).toHaveValue(/<lora:fake_ink:0\.8>$/)
  // By the keyboard: Alt with an arrow moves it, an arrow alone walks, Delete takes it off.
  await all.first().locator('[data-chip-body]').focus()
  await page.keyboard.press('Alt+ArrowRight')
  await expect(all.nth(1)).toHaveText(last)
  await expect(all.nth(1).locator('[data-chip-body]')).toBeFocused()
  await page.keyboard.press('ArrowLeft')
  await expect(all.first().locator('[data-chip-body]')).toBeFocused()
  await page.keyboard.press('Delete')
  await expect(all).toHaveCount(12)
})

test('[STYLE-023] with a hundred chips the row is limited, and dragging, pointing and typing stay within a frame', async ({ page }) => {
  await start(page, { prompt: 'sky', cards: Array.from({ length: MANY }, (_, at) => `ZMANY_Style_${at}`) })
  const row = panel(page).locator('[data-chips]')
  await expect(prompt(page)).toHaveValue(/many 99 tag 4$/)
  expect((await row.boundingBox())!.height).toBeLessThanOrEqual(178)
  await panel(page).getByRole('button', { name: `Show all ${MANY}` }).click()
  expect((await row.boundingBox())!.height).toBeGreaterThan(300)
  await panel(page).getByRole('button', { name: 'Show fewer' }).click()
  await page.waitForTimeout(600)

  const took = await page.evaluate(async () => {
    /** What each frame of the page's own costs with the layout after it, in ms, while `count` steps are made. */
    const frames = async (count: number, step: (at: number) => void) => {
      const made: number[] = []
      const own = window.requestAnimationFrame
      const next = () => new Promise((done) => own.call(window, done))
      window.requestAnimationFrame = (work) =>
        own.call(window, (time) => {
          const start = performance.now()
          work(time)
          document.body.getBoundingClientRect()
          made.push(performance.now() - start)
        })
      for (let at = 0; at < count; at++) {
        const start = performance.now()
        step(at)
        made.push(performance.now() - start)
        await next()
      }
      window.requestAnimationFrame = own
      return made.sort((a, b) => a - b)
    }
    /** How long the main thread is held by one event with everything that follows at once. */
    const held = async (count: number, step: (at: number) => void) => {
      const made: number[] = []
      for (let at = 0; at < count; at++) {
        await new Promise((next) => setTimeout(next, 24))
        const start = performance.now()
        step(at)
        document.body.getBoundingClientRect()
        // React's own work for the event is flushed in a microtask.
        await Promise.resolve()
        document.body.getBoundingClientRect()
        made.push(performance.now() - start)
      }
      return made.sort((a, b) => a - b)
    }
    const row = document.querySelector<HTMLElement>('[data-chips]')!
    const chips = [...row.querySelectorAll<HTMLElement>('[data-chip]')]
    const box = row.getBoundingClientRect()
    const fire = (at: Element | Window, type: string, x: number, y: number) => at.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: 1, pointerId: 1, pointerType: 'mouse' }))
    const body = chips[3].querySelector('[data-chip-body]')!
    const from = chips[3].getBoundingClientRect()
    fire(body, 'pointerdown', from.left + 10, from.top + 10)
    const drag = await frames(90, (at) => fire(window, 'pointermove', box.left + ((at * 37) % box.width), box.top + 20 + ((at * 23) % (box.height + 10))))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    row.scrollTop = 0
    const hover = await held(60, (at) => {
      chips[at % 12].dispatchEvent(new PointerEvent('pointerout', { bubbles: true, relatedTarget: chips[(at + 1) % 12] }))
      chips[(at + 1) % 12].dispatchEvent(new PointerEvent('pointerover', { bubbles: true, relatedTarget: chips[at % 12] }))
    })
    const drop = await held(12, () => row.querySelector('[data-chip-body]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true, cancelable: true })))
    const field = document.querySelector<HTMLTextAreaElement>('#compose-prompt')!
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    const type = await held(60, () => {
      set.call(field, `s${field.value}`)
      field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: 's' }))
    })
    const middle = (list: number[]) => [list[list.length >> 1], list[Math.floor(list.length * 0.95)]].map((one) => Math.round(one * 10) / 10)
    return { drag: middle(drag), steps: drag.length, hover: middle(hover), drop: middle(drop), type: middle(type) }
  })
  console.log('ms a step with 100 chips, middle and 95%:', JSON.stringify(took))
  // Both the presses and the frames they ask for were measured.
  expect(took.steps).toBeGreaterThan(150)
  expect(took.drag[1]).toBeLessThan(16)
  expect(took.drop[0]).toBeLessThan(50)
  expect(took.hover[0]).toBeLessThan(16)
  expect(took.type[0]).toBeLessThan(16)
})
