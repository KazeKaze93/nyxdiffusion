import { crc32, deflateSync } from 'node:zlib'

import { expect, test, type Locator, type Page } from '@playwright/test'

import { clearTray, choose, current, makeSheet, open, results, settled, sheets } from './helpers'

// The Letter station: what is picked has its settings on the right, and everything that can be
// done on the picture is done there. The picture is made here, with two bubbles in it; the
// lettering is the real one, the server's.
const WIDE = 600
const TALL = 400
/** Two white bubbles with a black line round them: their middles and half sizes. */
const DRAWN = [
  [150, 110, 95, 60],
  [440, 120, 95, 60],
]

/** The picture: a plain blue-grey with the two bubbles. */
function art(WIDE_ = WIDE, TALL_ = TALL) {
  const rows: Buffer[] = []
  for (let y = 0; y < TALL_; y += 1) {
    const row = Buffer.alloc(1 + WIDE_ * 3)
    for (let x = 0; x < WIDE_; x += 1) {
      let color = [70, 90, 120]
      for (const [cx, cy, rx, ry] of DRAWN) {
        const far = Math.hypot(((x * WIDE) / WIDE_ - cx) / rx, ((y * TALL) / TALL_ - cy) / ry)
        if (far <= 1) color = far > 0.95 ? [0, 0, 0] : [255, 255, 255]
      }
      row.set(color, 1 + x * 3)
    }
    rows.push(row)
  }
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
    const out = Buffer.alloc(8 + data.length + 4)
    out.writeUInt32BE(data.length, 0)
    body.copy(out, 4)
    out.writeUInt32BE(crc32(body), 8 + data.length)
    return out
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(WIDE_, 0)
  head.writeUInt32BE(TALL_, 4)
  head.set([8, 2, 0, 0, 0], 8)
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))])
}

interface Asked {
  text: string
  caption: string
  sfx: string
  hidden: string[]
  settings: Record<string, unknown>
  pins: Record<string, { cx?: number; cy?: number; size?: number }>
  regions: { id: string; shapes: { type: string }[]; text: string; fill: string; kind: string; rotation?: number; line_width?: number; line?: string; font?: string; template?: { box: number[]; tail: string; shape: string; tip?: number[]; angle?: number } }[]
}
/** What the page asked the server to draw last. */
let asked: Asked

const canvas = (page: Page) => page.locator('[data-letter-canvas]')
const picture = (page: Page) => canvas(page).locator('img')
const objects = (page: Page) => page.getByRole('list', { name: 'Objects' })
const rows = (page: Page) => objects(page).getByRole('listitem')
const panel = (page: Page) => page.locator('aside').last()
/** The row of the object called so: its own name, else its text. */
const named = (page: Page, name: string) => objects(page).getByRole('listitem', { name, exact: true })
/** The text of the picked object, in its row. */
const words = (page: Page) => panel(page).getByRole('textbox', { name: 'Text', exact: true })
const typing = (page: Page) => page.getByLabel('Text on the picture')
const frame = (page: Page) => page.locator('[data-frame]')

/** What the library keeps as lettered on a picture. */
const kept = async (page: Page, id: string) => ((await (await page.request.get(`/nyxdiffusion/letter/kept?id=${id}`)).json()) as { kept: { text: string; regions: { text: string }[]; settings: Record<string, unknown> } | null }).kept
const keep = async (page: Page, id: string, at: number, what: unknown) => expect((await page.request.post('/nyxdiffusion/letter/kept', { data: { id, at, kept: what } })).ok()).toBe(true)
/** The picture lettered here: the first of the tray. By its place there: the library names only its
 *  latest batches, and other files of the suite may have put older pictures into the tray. What is
 *  seen there may be its larger version; the lettering is kept with the picture itself. */
const lettered = async (page: Page) => {
  const src = await page.locator('footer').getByRole('button', { name: /^Seed \d+/ }).first().locator('img').first().getAttribute('src')
  const seen = /[0-9a-f]{32}/.exec(src!)![0]
  const { tray } = (await (await page.request.get('/nyxdiffusion/library')).json()) as { tray: { id: string; final?: string }[] }
  return tray.find((one) => one.final === seen)?.id ?? seen
}
/** What of Letter's pictures the browser still holds. */
const inBrowser = (page: Page) => page.evaluate(`Object.keys(localStorage).filter((key) => key.startsWith('nyxdiffusion.letter.'))`) as Promise<string[]>

/** Letter, with the test's picture in it. */
async function letter(page: Page) {
  await page.route(/\/nyxdiffusion\/image\/.*full/, (route) => route.fulfill({ contentType: 'image/png', body: art() }))
  page.on('request', (request) => {
    if (request.url().endsWith('/render')) asked = request.postDataJSON() as Asked
  })
  // What an earlier test lettered is kept with the picture: each begins with nothing on it.
  for (const sheet of await sheets(page.request)) for (const { id } of sheet.pictures) await keep(page, id, Date.now(), null)
  await open(page)
  await results(page)
  await keep(page, await lettered(page), Date.now(), null)
  await page.locator('footer').getByRole('button', { name: /^Seed \d+/ }).first().hover()
  await page.locator('[data-tray-panel]').getByRole('button', { name: 'Letter', exact: true }).click()
  await expect(current(page)).toHaveText('Letter')
  await expect(rows(page)).toHaveCount(2)
}

/** A place on the picture, in its own pixels, on the screen. */
async function at(page: Page, x: number, y: number) {
  const box = (await picture(page).boundingBox())!
  return { x: box.x + (x * box.width) / WIDE, y: box.y + (y * box.height) / TALL }
}
async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }, key?: 'Shift') {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  if (key) await page.keyboard.down(key)
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2)
  await page.mouse.move(to.x, to.y)
  await page.mouse.up()
  if (key) await page.keyboard.up(key)
}
const middle = async (locator: Locator) => {
  const box = (await locator.boundingBox())!
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}
/** A bubble of one's own, from corner to corner, with a text. */
async function bubble(page: Page, [x0, y0, x1, y1]: number[], text: string) {
  await page.keyboard.press('b')
  await drag(page, await at(page, x0, y0), await at(page, x1, y1))
  await typing(page).fill(text)
  await typing(page).press('Enter')
  await expect.poll(() => asked.regions.at(-1)?.text).toBe(text)
}

test.beforeAll(async ({ request }) => {
  await clearTray(request)
  await makeSheet(request, 'a harbour at dusk', 1)
  const [sheet] = await sheets(request)
  expect((await request.post('/nyxdiffusion/mark', { data: { id: sheet.pictures[0].id, picked: true } })).ok()).toBe(true)
})

test.beforeEach(async ({ page }) => {
  asked = undefined as unknown as Asked
  await letter(page)
})
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

test('a bubble of the art is typed in where it stands: Enter is done, Shift+Enter a new line', async ({ page }) => {
  const second = await at(page, 440, 120)
  await page.mouse.dblclick(second.x, second.y)
  await expect(typing(page)).toBeFocused()
  await page.keyboard.type('Where are')
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('you?')
  // The panel shows the same text while it is typed.
  await expect(words(page)).toHaveValue('Where are\nyou?')
  await page.keyboard.press('Enter')
  await expect(typing(page)).toHaveCount(0)
  // The first bubble stays empty: its line is.
  await expect.poll(() => asked.text).toBe('\nWhere are|you?')
  await expect(rows(page).nth(1)).toHaveAccessibleName('Where are you?')
  await expect(rows(page).nth(0)).toHaveAccessibleName('No text')

  // Its own largest font, and back to everybody's.
  await panel(page).getByRole('checkbox', { name: 'A font size of its own' }).click()
  await expect.poll(() => asked.text).toMatch(/^\n\[[\d.]+\] ?Where are\|you\?$/)
  await expect(words(page)).toHaveValue('Where are\nyou?')
  await panel(page).getByRole('checkbox', { name: 'A font size of its own' }).click()
  await expect.poll(() => asked.text).toBe('\nWhere are|you?')

  // Escape takes the text too; then it lets the bubble go, and only then the station.
  await page.mouse.click(second.x, second.y)
  await page.keyboard.press('Enter')
  await typing(page).fill('Here')
  await page.keyboard.press('Escape')
  await expect.poll(() => asked.text).toBe('\nHere')
  await page.keyboard.press('Escape')
  await expect(panel(page).getByRole('tab', { name: 'Look of the text' })).toBeVisible()
  await expect(current(page)).toHaveText('Letter')
  await page.keyboard.press('Escape')
  await expect(current(page)).not.toHaveText('Letter')
})

test('the bubble tool: quick settings above, typing at once, handles, a tail and a turn', async ({ page }) => {
  const bar = page.getByRole('toolbar', { name: 'Tool settings' })
  await page.keyboard.press('b')
  await choose(page, bar.getByRole('combobox', { name: 'Bubble shape' }), 'Cloud')
  await bar.getByRole('checkbox', { name: 'Tail' }).click() // off
  await bar.getByLabel('Width, %').fill('200')
  await bar.getByLabel('Width, %').press('Enter')
  await drag(page, await at(page, 200, 220), await at(page, 400, 320))
  await expect(typing(page)).toBeFocused()
  await page.keyboard.type('Wait')
  await page.keyboard.press('Enter')
  await expect.poll(() => asked.regions[0]?.text).toBe('Wait')
  const made = asked.regions[0]
  expect(made.template).toMatchObject({ shape: 'cloud', tail: 'none' })
  expect(made.line_width).toBe(2)
  const round = (box: number[] | undefined) => box?.map((side) => Math.round(side / 5) * 5)
  expect(round(made.template?.box)).toEqual([200, 220, 400, 320])
  // Its frame is the bubble's, with a handle on every side and corner.
  await expect(frame(page).locator('[data-side]')).toHaveCount(8)

  // The right side goes, the left one stays; with Shift the proportions stay as well.
  const east = await middle(frame(page).locator('[data-side="e"]'))
  await drag(page, east, { x: east.x + ((await at(page, 60, 0)).x - (await at(page, 0, 0)).x), y: east.y })
  await expect.poll(() => round(asked.regions[0].template?.box)).toEqual([200, 220, 460, 320])
  const corner = await middle(frame(page).locator('[data-side="se"]'))
  const back = await at(page, 330, 300)
  await drag(page, corner, back, 'Shift')
  await expect
    .poll(() => {
      const [x0, y0, x1, y1] = asked.regions[0].template!.box
      return [Math.round(x0), Math.round(y0), Math.round(((x1 - x0) / (y1 - y0)) * 10) / 10, x1 < 440]
    })
    .toEqual([200, 220, 2.6, true])

  // A tail pulled out of it, to a place; dropped on the bubble it is gone.
  await drag(page, await middle(page.getByRole('button', { name: 'Drag from here to pull out a tail' })), await at(page, 230, 380))
  await expect.poll(() => asked.regions[0].template?.tip?.map((side) => Math.round(side / 5) * 5)).toEqual([230, 380])
  expect(asked.regions[0].template?.tail).not.toBe('none')
  const [x0, y0, x1, y1] = asked.regions[0].template!.box
  await drag(page, await middle(page.getByRole('button', { name: /^Tail end/ })), await at(page, (x0 + x1) / 2, (y0 + y1) / 2))
  await expect.poll(() => asked.regions[0].template?.tail).toBe('none')
  expect(asked.regions[0].template?.tip).toBeUndefined()

  // Turned by its knob a quarter, with Shift in steps of 15 degrees: the text turns with it.
  const about = await middle(frame(page))
  const knob = await middle(frame(page).getByLabel('Drag to turn'))
  const reach = Math.hypot(knob.x - about.x, knob.y - about.y)
  const start = Math.atan2(knob.y - about.y, knob.x - about.x)
  await drag(page, knob, { x: about.x + reach * Math.cos(start + 0.8), y: about.y + reach * Math.sin(start + 0.8) }, 'Shift')
  await expect.poll(() => asked.regions[0].template?.angle).toBe(45)
  expect(asked.regions[0].rotation).toBe(-45)
})

test('the picked bubble has its own look on the right, in words and units', async ({ page }) => {
  await bubble(page, [200, 220, 400, 320], 'Hush')
  const side = rows(page).nth(0)
  await side.getByRole('button', { name: 'Burst', exact: true }).click()
  await expect.poll(() => asked.regions[0].template?.shape).toBe('burst')
  await choose(page, side.getByRole('combobox', { name: 'What the text sits on' }), /^Dark bubble/)
  await expect.poll(() => asked.regions[0].fill).toBe('dark')
  await side.getByRole('checkbox', { name: 'Tail' }).click()
  await expect.poll(() => asked.regions[0].template?.tail).toBe('none')
  const font = side.getByRole('combobox', { name: 'Font', exact: true })
  await expect(font).toHaveText('As all text')
  await font.click()
  const other = page.getByRole('option').nth(1)
  const name = (await other.innerText()).trim()
  await other.click()
  await expect.poll(() => asked.regions[0].font).toBe(name)
  // Nothing of the server's own spelling is shown.
  await expect(side).not.toContainText('down-left')
  // The values say what they count in.
  await expect(side).toContainText('100%')
  await page.keyboard.press('Escape')
  await panel(page).getByRole('button', { name: 'More…' }).first().click()
  await expect(panel(page)).toContainText(/% of height/)
})

test('the list of objects: name, lock, hide, order, duplicate and delete', async ({ page }) => {
  await bubble(page, [180, 200, 330, 290], 'One')
  await bubble(page, [360, 220, 520, 320], 'Two')
  // The one in front first, then the bubbles of the art.
  await expect(rows(page)).toHaveCount(4)
  await expect(rows(page).nth(0)).toHaveAccessibleName('Two')
  await expect(rows(page).nth(1)).toHaveAccessibleName('One')

  // Order: forward, and back by dragging the row.
  await rows(page).nth(1).getByRole('button', { name: /One/ }).first().click()
  await panel(page).getByRole('button', { name: 'Bring forward' }).click()
  await expect.poll(() => asked.regions.map((region) => region.text)).toEqual(['Two', 'One'])
  await expect(panel(page).getByRole('button', { name: 'Bring forward' })).toBeDisabled()
  await rows(page).nth(0).getByRole('button', { name: /One/ }).first().dragTo(rows(page).nth(1).getByRole('button', { name: /Two/ }).first())
  await expect.poll(() => asked.regions.map((region) => region.text)).toEqual(['One', 'Two'])

  // A name of its own; emptied, it is called by its text again.
  await rows(page).nth(0).getByRole('button', { name: /Two/ }).first().dblclick()
  await page.getByRole('textbox', { name: 'Name' }).fill('The answer')
  await page.keyboard.press('Enter')
  await expect(rows(page).nth(0)).toHaveAccessibleName('The answer')
  await rows(page).nth(0).getByRole('button', { name: /The answer/ }).first().dblclick()
  await page.getByRole('textbox', { name: 'Name' }).fill('')
  await page.keyboard.press('Enter')
  await expect(rows(page).nth(0)).toHaveAccessibleName('Two')

  // Hidden: it is not drawn, and stays in the list. Undo shows it again.
  await rows(page).nth(0).getByRole('button', { name: 'Hide Two' }).click()
  await expect.poll(() => asked.regions.map((region) => region.text)).toEqual(['One'])
  expect(asked.hidden).toHaveLength(1)
  await expect(rows(page)).toHaveCount(4)
  await page.keyboard.press('Control+z')
  await expect.poll(() => asked.regions.map((region) => region.text)).toEqual(['One', 'Two'])

  // Locked: no handles, no moving, no deleting.
  await rows(page).nth(0).getByRole('button', { name: /Two/ }).first().click()
  await expect(frame(page).locator('[data-side]')).toHaveCount(8)
  await rows(page).nth(0).hover()
  await rows(page).nth(0).getByRole('button', { name: 'Lock Two' }).click()
  await expect(frame(page).locator('[data-side]')).toHaveCount(0)
  await page.keyboard.press('Delete')
  await expect(rows(page)).toHaveCount(4)
  await rows(page).nth(0).getByRole('button', { name: 'Unlock Two' }).click()

  // A copy beside it, picked; Delete takes it away.
  await page.keyboard.press('Control+d')
  await expect(rows(page)).toHaveCount(5)
  await expect.poll(() => asked.regions.map((region) => region.text)).toEqual(['One', 'Two', 'Two'])
  expect(asked.regions[2].template!.box[0]).toBeGreaterThan(asked.regions[1].template!.box[0])
  await page.keyboard.press('Delete')
  await expect.poll(() => asked.regions.map((region) => region.text)).toEqual(['One', 'Two'])
  await expect(rows(page)).toHaveCount(4)
})

test('a caption and effects are added, moved among the art and taken away one by one', async ({ page }) => {
  await panel(page).getByRole('button', { name: '+ Caption' }).click()
  await expect(words(page)).toBeFocused()
  await page.keyboard.type('Later that night')
  await page.keyboard.press('Enter')
  await expect.poll(() => asked.caption).toBe('Later that night')
  await expect(named(page, 'Later that night')).toHaveCount(1)

  for (const word of ['BOOM', 'THUD']) {
    await panel(page).getByRole('button', { name: '+ Effect' }).click()
    await expect(words(page)).toBeFocused()
    await page.keyboard.type(word)
    await page.keyboard.press('Enter')
    await expect(named(page, word)).toHaveCount(1)
  }
  expect(asked.sfx).toBe('BOOM\nTHUD')

  // The second effect is locked; the first goes, and the lock stays with the one it was given to.
  await named(page, 'THUD').hover()
  await page.getByRole('button', { name: 'Lock THUD' }).click()
  await named(page, 'BOOM').getByRole('button', { name: /BOOM/ }).first().click()
  await page.keyboard.press('Delete')
  await expect.poll(() => asked.sfx).toBe('THUD')
  await expect(rows(page)).toHaveCount(4) // drawn again, the first effect gone
  await expect(page.getByRole('button', { name: 'Unlock THUD' })).toBeVisible()

  // An emptied caption is gone.
  await named(page, 'Later that night').getByRole('button', { name: /Later/ }).first().click()
  await words(page).fill('')
  await words(page).press('Enter')
  await expect.poll(() => asked.caption).toBe('')
  await expect(named(page, 'Later that night')).toHaveCount(0)
})

test('all texts at once, marks with favourites, and what is typed outlives the station', async ({ page }) => {
  await panel(page).getByRole('tab', { name: 'All texts at once' }).click()
  const all = panel(page).getByRole('textbox', { name: 'Bubbles' })
  await all.fill('First\nSecond')
  await all.press('Control+Enter')
  await expect(rows(page).nth(0)).toHaveAccessibleName('First')
  await expect(rows(page).nth(1)).toHaveAccessibleName('Second')
  await expect(panel(page)).not.toContainText('starts a new line inside a bubble.')
  await panel(page).getByRole('button', { name: 'Signs for breaks and sizes' }).click()
  await expect(panel(page)).toContainText('starts a new line inside a bubble.')

  // A mark put into the text of a bubble; kept among the favourites by a right click.
  await rows(page).nth(0).getByRole('button', { name: /First/ }).first().click()
  await rows(page).nth(0).getByRole('button', { name: 'All marks' }).click()
  const marks = page.getByRole('dialog', { name: 'All marks' })
  await expect(marks.getByRole('group', { name: 'Favourites' })).toHaveCount(0)
  const mark = marks.getByRole('group').last().getByRole('button').first()
  const name = (await mark.getAttribute('aria-label'))!
  await mark.click({ button: 'right' })
  await expect(marks.getByRole('group', { name: 'Favourites' }).getByRole('button', { name, exact: true })).toBeVisible()
  await marks.getByRole('group', { name: 'Favourites' }).getByRole('button', { name, exact: true }).click()
  await expect(marks).toHaveCount(0)
  await expect(words(page)).toHaveValue(/^First \S+$/)

  // Left in the middle of a word: it is there on coming back, and after the page is loaded anew.
  await words(page).fill('Not finished')
  await page.getByRole('navigation', { name: 'Stations' }).getByRole('button', { name: 'Library' }).click()
  await page.getByRole('navigation', { name: 'Stations' }).getByRole('button', { name: 'Letter', exact: true }).click()
  await expect(rows(page).nth(0)).toHaveAccessibleName('Not finished')
})

test('[LETTER-001] the table: a text is typed in its row, the settings unfold under the picked one only', async ({ page }) => {
  await expect(panel(page).getByRole('button', { name: 'Duplicate (Ctrl+D)' })).toHaveCount(0)
  // Typed in the row of the second bubble: it is picked by that, and only its settings are there.
  const second = rows(page).nth(1)
  await second.getByRole('textbox').click()
  await expect(words(page)).toBeFocused()
  await page.keyboard.type('In the row')
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('two lines')
  await page.keyboard.press('Enter')
  await expect.poll(() => asked.text).toBe('\nIn the row|two lines')
  await expect(second.getByRole('button', { name: 'Duplicate (Ctrl+D)' })).toBeVisible()
  await expect(rows(page).nth(0).getByRole('button', { name: 'Duplicate (Ctrl+D)' })).toHaveCount(0)
  // The look all bubbles share is shown once, in the row.
  await expect(panel(page).getByRole('combobox', { name: 'Font', exact: true })).toHaveCount(1)

  // The keyboard goes from row to row; the picked one follows.
  await rows(page).nth(0).getByRole('textbox').focus()
  await expect(rows(page).nth(0).getByRole('button', { name: 'Duplicate (Ctrl+D)' })).toBeVisible()
  await expect(second.getByRole('button', { name: 'Duplicate (Ctrl+D)' })).toHaveCount(0)

  // A caption asked for and left empty leaves nothing behind.
  await panel(page).getByRole('button', { name: '+ Caption' }).click()
  await expect(rows(page)).toHaveCount(3)
  await expect(words(page)).toBeFocused()
  await page.keyboard.press('Escape')
  await rows(page).nth(1).getByRole('button', { name: /^Bubble 1/ }).click()
  await expect(rows(page)).toHaveCount(2)
})

const stationTo = (page: Page, name: string) => page.getByRole('navigation', { name: 'Stations' }).getByRole('button', { name, exact: true }).click()

test('[LETTER-003] Undo on another picture does not bring the words of the last one', async ({ page, request }) => {
  await makeSheet(request, 'a second harbour', 1)
  const [sheet] = await sheets(request)
  const id = sheet.pictures[0].id
  expect((await request.post('/nyxdiffusion/mark', { data: { id, picked: true } })).ok()).toBe(true)
  await page.reload()
  await expect(rows(page)).toHaveCount(2)
  await rows(page).nth(0).getByRole('button').first().click()
  await words(page).fill('Only of the first')
  await words(page).press('Enter')
  await expect.poll(() => asked?.text).toMatch(/^Only of the first/)
  await page.locator('footer').getByRole('button', { name: /^Seed/ }).filter({ has: page.locator(`img[src*="${id}"]`) }).hover()
  await page.locator('[data-tray-panel]').getByRole('button', { name: 'Letter', exact: true }).click()
  await expect(rows(page).nth(0)).toHaveAccessibleName('No text')
  await expect(page.locator('header').getByRole('button', { name: 'Undo', exact: true })).toBeDisabled()
  await page.keyboard.press('Control+z')
  await expect(rows(page).nth(0)).toHaveAccessibleName('No text')
})

test('[LETTER-004] a word typed just before the comic page is asked for is kept with the picture', async ({ page }) => {
  await rows(page).nth(0).getByRole('button').first().click()
  await words(page).fill('Typed at the last moment')
  await page.getByRole('button', { name: 'Comic page', exact: true }).first().click()
  await expect.poll(async () => JSON.stringify(await kept(page, await lettered(page)))).toContain('Typed at the last moment')
  await stationTo(page, 'Library')
})

test('[LETTER-016] a picture the server has let go of is given to it again, and what is on it stays', async ({ page }) => {
  await bubble(page, [230, 220, 380, 300], 'Before')
  await page.keyboard.press('Escape')
  let lost = 0
  let gone = ''
  await page.route('**/letter/render', async (route) => {
    const body = route.request().postDataJSON() as { session: string }
    gone ||= body.session
    if (body.session !== gone) return route.continue()
    lost += 1
    return route.fulfill({ status: 404, json: { error: 'The image is gone from memory. Load it again.' } })
  })
  // On its way again it takes a while: the text is in before the picture is back.
  await page.route(/\/letter\/session\?/, async (route) => {
    await new Promise((done) => setTimeout(done, 1500))
    await route.continue()
  })
  await bubble(page, [230, 320, 380, 390], 'After')
  await expect.poll(() => lost).toBe(1)
  await expect(named(page, 'Before')).toHaveCount(1)
  await expect(named(page, 'After')).toHaveCount(1)
  await expect(page.getByText('The image is gone from memory')).toHaveCount(0)
  expect(asked.regions.map((region) => region.text)).toEqual(['Before', 'After'])
  // The steps back are of the same picture.
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+z')
  await page.keyboard.press('Control+z')
  await expect(named(page, 'After')).toHaveCount(0)
  await expect(named(page, 'Before')).toHaveCount(1)
})

for (const [speed, wait] of [['fast', 0], ['slow', 1500]] as const)
  test(`[LETTER-064] drawing a bubble and typing in it are two steps back where drawing is ${speed}`, async ({ page }) => {
    let drawing = 0
    await page.route('**/letter/render', async (route) => {
      drawing += 1
      await new Promise((done) => setTimeout(done, wait))
      await route.continue()
      drawing -= 1
    })
    await bubble(page, [230, 220, 380, 300], 'Before')
    await page.keyboard.press('Escape')
    // Where drawing is slow, "Before" is still being drawn while the next bubble is put and typed in.
    await bubble(page, [230, 320, 380, 390], 'After')
    await expect(named(page, 'After')).toHaveCount(1)
    await expect.poll(() => drawing).toBe(0)
    await page.keyboard.press('Escape')

    // The text goes, the bubble stays.
    await page.keyboard.press('Control+z')
    await expect(named(page, 'After')).toHaveCount(0)
    await expect(rows(page)).toHaveCount(4)
    // The bubble goes, and the one before it is as it was, also when the first step is still being drawn.
    await page.keyboard.press('Control+z')
    await expect(rows(page)).toHaveCount(3)
    await expect(named(page, 'Before')).toHaveCount(1)
    // And forth again, by the same two steps.
    await page.keyboard.press('Control+Shift+z')
    await expect(rows(page)).toHaveCount(4)
    await expect(named(page, 'After')).toHaveCount(0)
    await page.keyboard.press('Control+Shift+z')
    await expect(named(page, 'After')).toHaveCount(1)
  })

/** The picture in Letter gets a new version (hires fix) of this size, and Letter opens it. */
async function finished(page: Page, wide: number, tall: number) {
  const [sheet] = await sheets(page.request)
  const id = sheet.pictures[0].id
  await page.waitForTimeout(700) // what is placed is kept a moment after the change
  await stationTo(page, 'Library')
  const { settings } = (await (await page.request.get('/nyxdiffusion/options')).json()) as { settings: { finish?: unknown } }
  expect((await page.request.post('/nyxdiffusion/finish', { data: { ids: [id], how: settings.finish ?? {} } })).ok()).toBe(true)
  await settled(page.request)
  expect((await page.request.post('/nyxdiffusion/mark', { data: { id, picked: true } })).ok()).toBe(true)
  await page.route(/\/nyxdiffusion\/image\/.*full/, (route) => route.fulfill({ contentType: 'image/png', body: art(wide, tall) }))
  await open(page)
  await page.locator('footer').getByRole('button', { name: /^Seed \d+/ }).first().hover()
  await page.locator('[data-tray-panel]').getByRole('button', { name: 'Letter', exact: true }).click()
  await expect(rows(page).first()).toBeVisible()
}

test('[LETTER-017] bubbles put on a draft are on its larger version, where they stood', async ({ page }) => {
  await bubble(page, [230, 220, 380, 300], 'Twice')
  const before = asked.regions[0].template!.box
  await finished(page, WIDE * 2, TALL * 2)
  await expect(named(page, 'Twice')).toHaveCount(1)
  await expect.poll(() => asked.regions[0]?.template?.box.map((side) => Math.round(side))).toEqual(before.map((side) => Math.round(side * 2)))
})

test('[LETTER-018] bubbles of a picture that has another shape now are not lost, and it is said', async ({ page }) => {
  await bubble(page, [230, 220, 380, 300], 'Other shape')
  await finished(page, WIDE, TALL * 2)
  await expect(page.getByText(/^What was lettered on this picture at 600 × 400 px/)).toBeVisible()
  await expect(named(page, 'Other shape')).toHaveCount(0)
  await page.waitForTimeout(700)
  await stationTo(page, 'Library')
  expect(JSON.stringify(await kept(page, await lettered(page)))).toContain('Other shape')
})

test('[UI-147] a notice stands above the zoom of the canvas, in a low window too, and covers none of it', async ({ page }) => {
  await bubble(page, [230, 220, 380, 300], 'Other shape')
  await finished(page, WIDE, TALL * 2)
  const said = page.getByRole('status').filter({ hasText: /^What was lettered on this picture at/ })
  const zoom = page.getByRole('group', { name: 'Zoom' })
  for (const size of [{ width: 1093, height: 535 }, { width: 1280, height: 640 }, { width: 960, height: 520 }]) {
    await page.setViewportSize(size)
    await expect(zoom.getByRole('button', { name: 'Zoom out' })).toBeEnabled()
    await page.waitForTimeout(700) // its place is looked at anew a moment after
    await expect(said).toBeVisible()
    const [notice, bar] = [(await said.boundingBox())!, (await zoom.boundingBox())!]
    expect(notice.y + notice.height, JSON.stringify(size)).toBeLessThanOrEqual(bar.y)
    expect(notice.y).toBeGreaterThan(0)
  }
  await zoom.getByRole('button', { name: 'Zoom out' }).click()
  await expect(said).toBeVisible()
})

test('[LETTER-019] the eraser and the brush leave a locked and a hidden area alone', async ({ page }) => {
  await bubble(page, [230, 220, 380, 300], 'Kept')
  await page.keyboard.press('Escape')
  const shapes = asked.regions[0].shapes.length
  await named(page, 'Kept').hover()
  await named(page, 'Kept').getByRole('button', { name: 'Lock' }).click()
  await page.keyboard.press('e')
  await drag(page, await at(page, 240, 260), await at(page, 370, 260))
  await page.keyboard.press('v')
  await named(page, 'Kept').hover()
  await named(page, 'Kept').getByRole('button', { name: 'Hide' }).click()
  await expect.poll(() => asked.regions.length).toBe(0)
  await page.keyboard.press('e')
  await drag(page, await at(page, 240, 240), await at(page, 370, 280))
  await page.keyboard.press('v')
  await named(page, 'Kept').hover()
  await named(page, 'Kept').getByRole('button', { name: 'Show' }).click()
  await expect.poll(() => asked.regions[0]?.shapes.length).toBe(shapes)
})

test('[LETTER-032] a font installed since Letter was opened is in its lists', async ({ page }) => {
  await stationTo(page, 'Library')
  await page.route('**/letter/options', async (route) => {
    const answer = await route.fetch()
    const body = (await answer.json()) as { fonts: string[] }
    await route.fulfill({ json: { ...body, fonts: [...body.fonts, 'Installed Just Now'] } })
  })
  await stationTo(page, 'Letter')
  await bubble(page, [230, 220, 380, 300], 'In the new font')
  await panel(page).getByRole('combobox', { name: 'Font', exact: true }).first().click()
  await expect(page.getByRole('option', { name: 'Installed Just Now' })).toHaveCount(1)
})

test('[LETTER-033] a picture that cannot be opened leaves none of the former one under its name', async ({ page, request }) => {
  await makeSheet(request, 'a third harbour', 1)
  const [sheet] = await sheets(request)
  const id = sheet.pictures[0].id
  expect((await request.post('/nyxdiffusion/mark', { data: { id, picked: true } })).ok()).toBe(true)
  await page.reload()
  await expect(rows(page)).toHaveCount(2)
  await bubble(page, [230, 220, 380, 300], 'Of the first')
  const keep = page.locator('header').getByRole('button', { name: 'Keep', exact: true })
  await expect(keep).toBeEnabled()

  let fail = () => {}
  const waiting = new Promise<void>((resolve) => (fail = resolve))
  await page.route('**/letter/session?*', async (route) => {
    await waiting
    await route.fulfill({ status: 400, json: { error: 'The image is too large.' } })
  })
  const second = page.locator('footer').getByRole('button', { name: /^Seed/ }).filter({ has: page.locator(`img[src*="${id}"]`) })
  await second.hover()
  await page.locator('[data-tray-panel]').getByRole('button', { name: 'Letter', exact: true }).click()
  // While it is on its way the former one is still seen, and is not to be kept as this one.
  await expect(keep).toBeDisabled()
  fail()
  await expect(page.getByText('The image is too large.')).toBeVisible()
  await expect(picture(page)).toHaveCount(0)
  await expect(keep).toBeDisabled()
  await page.waitForTimeout(700)
  expect(await kept(page, id)).toBeNull()
  await expect.poll(() => inBrowser(page)).toEqual([]) // that of the first goes when the server has it

  // Coming back tries again, with nothing of the first on it.
  await page.unroute('**/letter/session?*')
  await stationTo(page, 'Library')
  await stationTo(page, 'Letter')
  await expect(rows(page)).toHaveCount(2)
  await expect(named(page, 'Of the first')).toHaveCount(0)
})

test('[LETTER-034] what is lettered on a picture is kept with it in the library, not in the browser', async ({ page }) => {
  const id = await lettered(page)
  await bubble(page, [230, 220, 380, 300], 'In the library')
  await expect.poll(async () => (await kept(page, id))?.regions.map((region) => region.text)).toEqual(['In the library'])
  await expect.poll(() => inBrowser(page)).toEqual([])
  // Nothing of it is in the browser: it is there.
  await page.reload()
  await expect(named(page, 'In the library')).toHaveCount(1)
  // Taken off again, nothing is kept.
  await named(page, 'In the library').hover()
  await named(page, 'In the library').getByRole('textbox').click()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Delete')
  await expect(named(page, 'In the library')).toHaveCount(0)
  await expect.poll(() => kept(page, id)).toBeNull()
})

test('[LETTER-034] what earlier versions kept in the browser goes to the pictures, once, and is no older than what is there', async ({ page, request }) => {
  await makeSheet(request, 'three harbours', 2)
  const [one, two] = (await sheets(request))[0].pictures.map((picture) => picture.id)
  const of = (at: number, text: string) => ({ at, width: WIDE, height: TALL, text, caption: '', sfx: '', pins: {}, regions: [], flags: {} })
  await keep(page, two, 5000, of(5000, 'Newer in the library'))
  const former = [[one, of(4000, 'From the browser')], [two, of(4000, 'Older')], ['0'.repeat(32), of(4000, 'Of a picture that is gone')]]
  await page.evaluate(`for (const [id, kept] of ${JSON.stringify(former)}) localStorage.setItem('nyxdiffusion.letter.' + id, JSON.stringify(kept)); localStorage.setItem('nyxdiffusion.letter.slices', '{"width":800}'); localStorage.setItem('nyxdiffusion.letter.broken', '{"at":')`)
  await page.reload()
  await expect.poll(async () => (await kept(page, one))?.text).toBe('From the browser')
  await expect.poll(async () => (await inBrowser(page)).sort()).toEqual([`nyxdiffusion.letter.${'0'.repeat(32)}`, 'nyxdiffusion.letter.broken', 'nyxdiffusion.letter.slices'])
  expect((await kept(page, two))?.text).toBe('Newer in the library')
})

test('[LETTER-035] lettering that could not be kept is said, stays in the browser and is kept later', async ({ page }) => {
  const id = await lettered(page)
  await page.route('**/letter/kept', (route) => (route.request().method() === 'POST' ? route.fulfill({ status: 500, json: { error: 'That could not be saved. Check that the disk has room.' } }) : route.continue()))
  await bubble(page, [230, 220, 380, 300], 'No room')
  await expect(page.getByText(/^The lettering could not be saved with the picture yet: That could not be saved/)).toBeVisible()
  expect(await inBrowser(page)).toEqual([`nyxdiffusion.letter.${id}`])
  expect(await kept(page, id)).toBeNull()
  await page.unroute('**/letter/kept')
  await page.reload()
  await expect(named(page, 'No room')).toHaveCount(1)
  await expect.poll(async () => (await kept(page, id))?.regions.map((region) => region.text)).toEqual(['No room'])
  await expect.poll(() => inBrowser(page)).toEqual([])
})

test('[LETTER-036] a picture has the look it was lettered with, and the next one the look set last', async ({ page, request }) => {
  const id = await lettered(page)
  const font = async (name: string) => {
    await panel(page).getByRole('combobox', { name: 'Font', exact: true }).first().click()
    await page.getByRole('option', { name, exact: true }).click()
    await expect.poll(() => asked.settings.font).toBe(name)
  }
  await bubble(page, [230, 220, 380, 300], 'In its own font')
  const { fonts } = (await (await request.get('/nyxdiffusion/letter/options')).json()) as { fonts: string[] }
  const other = fonts.find((name) => name !== asked.settings.font)!
  // The font all bubbles share is in the row of one found in the art.
  await named(page, 'No text').first().getByRole('textbox').click()
  await font(other)
  await expect.poll(async () => (await kept(page, id))?.settings.font).toBe(other)
  // The look is set otherwise meanwhile, on another picture.
  await page.waitForTimeout(600)
  const { settings } = (await (await request.get('/nyxdiffusion/letter/options')).json()) as { settings: Record<string, unknown> }
  expect(settings.font).toBe(other)
  await request.post('/nyxdiffusion/letter/settings', { data: { settings: { ...settings, font: fonts.find((name) => name !== other) }, auto: { enabled: false, text: '', caption: '', sfx: '' } } })
  await page.reload()
  await expect(named(page, 'In its own font')).toHaveCount(1)
  await expect.poll(() => asked.settings.font).toBe(other)

  // Its font taken from the computer: it is named, and comes back with the font.
  const now = (await kept(page, id))!
  await keep(page, id, Date.now(), { ...now, settings: { ...now.settings, font: 'Gone Hand' } })
  await page.reload()
  await expect(page.locator('footer', { hasText: 'Not on this computer: the font Gone Hand. Another one is drawn instead.' })).toBeVisible()
  await expect(named(page, 'In its own font')).toHaveCount(1)
  expect((await kept(page, id))?.settings.font).toBe('Gone Hand')
})

const zoom = (page: Page) => canvas(page).getByRole('group', { name: 'Zoom' })
const wide = async (page: Page) => (await picture(page).first().boundingBox())!

test('[LETTER-042] the picture is zoomed and moved as on Fix, and a bubble is drawn, dragged and typed in rightly there', async ({ page }) => {
  await letter(page)
  const fit = await wide(page)
  const found = await rows(page).count() // the bubbles of the art itself
  await expect(zoom(page).getByRole('button', { name: 'Fit' })).toHaveAttribute('aria-pressed', 'true')
  // The wheel, about the pointer: what is under it stays there.
  const spot = { x: fit.x + fit.width * 0.4, y: fit.y + fit.height * 0.4 }
  await page.mouse.move(spot.x, spot.y)
  await page.mouse.wheel(0, -700)
  await expect.poll(async () => (await wide(page)).width).toBeGreaterThan(fit.width * 2)
  const near = await wide(page)
  expect((spot.x - near.x) / near.width).toBeCloseTo(0.4, 1)
  expect((spot.y - near.y) / near.height).toBeCloseTo(0.4, 1)
  // Space moves it and draws nothing, with a drawing tool too.
  await page.keyboard.press('b')
  await page.keyboard.down('Space')
  await drag(page, spot, { x: spot.x + 60, y: spot.y + 40 })
  await page.keyboard.up('Space')
  const moved = await wide(page)
  expect([Math.round(moved.x - near.x), Math.round(moved.y - near.y)]).toEqual([60, 40])
  await expect(rows(page)).toHaveCount(found)

  // A bubble drawn while zoomed stands under the drag, in pixels of the picture.
  const to = { x: spot.x + 160, y: spot.y + 110 }
  await drag(page, spot, to)
  await expect(typing(page)).toBeFocused()
  await page.keyboard.type('Near')
  await page.keyboard.press('Enter')
  await expect(rows(page)).toHaveCount(found + 1)
  await page.keyboard.press('v')
  await expect(frame(page)).toHaveCount(1)
  const box = (await frame(page).boundingBox())!
  for (const [is, should] of [[box.x, spot.x], [box.y, spot.y], [box.x + box.width, to.x], [box.y + box.height, to.y]]) expect(Math.abs(is - should)).toBeLessThan(3)
  // Dragged by as much as the pointer went; the arrow of the tool moves the bubble and not the picture.
  const centre = await middle(frame(page))
  await drag(page, centre, { x: centre.x - 70, y: centre.y + 30 })
  const after = (await frame(page).boundingBox())!
  expect(Math.abs(after.x - box.x + 70)).toBeLessThan(2)
  expect(Math.abs(after.y - box.y - 30)).toBeLessThan(2)
  expect((await wide(page)).x).toBeCloseTo(moved.x, 0)
  // Typed in where it stands.
  await page.mouse.dblclick(centre.x - 70, centre.y + 30)
  const field = (await typing(page).boundingBox())!
  expect(Math.abs(field.x + field.width / 2 - (after.x + after.width / 2))).toBeLessThan(3)
  await page.keyboard.press('Escape')

  // The middle button moves it with any tool; Fit gives the whole picture back, over it the bubble at its place.
  const share = async () => ((await frame(page).boundingBox())!.x - (await wide(page)).x) / (await wide(page)).width
  const stood = await share()
  await zoom(page).getByRole('button', { name: 'Fit' }).click()
  await expect.poll(async () => Math.round((await wide(page)).width)).toBe(Math.round(fit.width))
  expect(await share()).toBeCloseTo(stood, 2)
  await zoom(page).getByRole('button', { name: '1:1' }).click()
  await expect(zoom(page).getByRole('combobox', { name: 'Zoom level' })).toContainText('100%')
  // Over the full window, and Esc leaves that alone.
  await zoom(page).getByRole('button', { name: 'Canvas over the full window' }).click()
  await page.keyboard.press('Escape')
  await expect(zoom(page).getByRole('button', { name: 'Canvas over the full window' })).toBeVisible()
  await expect(rows(page)).toHaveCount(found + 1)
})

test('[LETTER-052] the picture was lettered in another window meanwhile: that stays, and it is said', async ({ page }) => {
  const id = await lettered(page)
  await bubble(page, [230, 220, 380, 300], 'Here')
  await expect.poll(async () => (await kept(page, id))?.regions.map((region) => region.text)).toEqual(['Here'])
  // Several changes of this window alone are its own.
  await bubble(page, [230, 310, 380, 390], 'Here too')
  await expect.poll(async () => (await kept(page, id))?.regions.map((region) => region.text)).toEqual(['Here', 'Here too'])
  const there = { at: Date.now(), width: WIDE, height: TALL, text: '', caption: 'From the other window', sfx: '', pins: {}, regions: [], flags: {} }
  await keep(page, id, there.at, there)
  await bubble(page, [20, 310, 170, 390], 'Late')
  await expect(page.getByText(/^This picture was lettered in another window meanwhile, and that stays with it/)).toBeVisible()
  expect((await kept(page, id) as unknown as typeof there).caption).toBe('From the other window')
  await expect(named(page, 'Late')).toHaveCount(1)
  // Opened again, it goes on from what is kept.
  await page.reload()
  await expect(named(page, 'Late')).toHaveCount(0)
  await page.getByRole('tab', { name: 'All texts at once' }).click()
  await expect(page.getByRole('textbox', { name: 'Caption', exact: true })).toHaveValue('From the other window')
  expect(await inBrowser(page)).toEqual([])
})

test('[LETTER-068] after another window lettered the picture, the same picture sent to Letter again goes on from what is kept', async ({ page }) => {
  const id = await lettered(page)
  await bubble(page, [230, 220, 380, 300], 'Here')
  await expect.poll(async () => (await kept(page, id))?.regions.map((region) => region.text)).toEqual(['Here'])
  const there = { at: Date.now(), width: WIDE, height: TALL, text: '', caption: 'From the other window', sfx: '', pins: {}, regions: [], flags: {} }
  await keep(page, id, there.at, there)
  await bubble(page, [20, 310, 170, 390], 'Late')
  const said = page.getByText(/^This picture was lettered in another window meanwhile/)
  await expect(said).toBeVisible()
  // Another station and back is not opening it again: what stands here stays to be kept.
  const stations = page.getByRole('navigation', { name: 'Stations' })
  await stations.getByRole('button', { name: 'Library', exact: true }).click()
  await stations.getByRole('button', { name: 'Letter', exact: true }).click()
  await expect(named(page, 'Late')).toHaveCount(1)
  const thumb = page.locator('footer').getByRole('button', { name: /^Seed/ }).first()
  await thumb.hover()
  await page.locator('[data-tray-panel]').getByRole('button', { name: 'Letter', exact: true }).click()
  await expect(named(page, 'Late')).toHaveCount(0)
  await expect(said).toHaveCount(0)
  await page.getByRole('tab', { name: 'All texts at once' }).click()
  await expect(page.getByRole('textbox', { name: 'Caption', exact: true })).toHaveValue('From the other window')
  // And what is lettered from now on is kept.
  await bubble(page, [230, 310, 380, 390], 'After')
  await expect.poll(async () => (await kept(page, id))?.regions.map((region) => region.text)).toEqual(['After'])
  expect((await kept(page, id) as unknown as typeof there).caption).toBe('From the other window')
})
