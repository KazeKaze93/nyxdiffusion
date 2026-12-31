import { expect, test, type Page } from '@playwright/test'

import { current, open, settled, sheets } from './helpers'

// depth of field in Adjust's Light, and a part by depth. The fake
// host's depth reader gives the picture's brightness as its depth; the server works it out once
// (POST /adjust/depth) and keeps it. The focus is clicked on the picture, a gradient drawn on it.
test.describe.configure({ mode: 'serial' })

const panel = (page: Page) => page.locator('aside')
const focusMark = (page: Page) => page.getByTestId('dof-focus')

test('Depth of field: blurred by depth, focused by a click, by a gradient drawn, and kept', async ({ page, request }) => {
  const { settings } = await (await request.get('/nyxdiffusion/options')).json()
  const answer = await request.post('/nyxdiffusion/sheet', {
    data: { request: { ...settings, prompt: 'a lighthouse on a rock', count: 1, width: 512, height: 768, cards: [], refs: [] } },
  })
  expect(answer.ok()).toBe(true)
  await settled(request)
  const picture = (await sheets(request))[0].pictures[0]
  expect((await request.post('/nyxdiffusion/mark', { data: { id: picture.id, picked: true } })).ok()).toBe(true)
  await page.addInitScript(`sessionStorage.setItem('nyxdiffusion.begun', '1'); window.localStorage.setItem('nyxdiffusion.station', JSON.stringify({ station: 'fix', fixing: '${picture.id}' }))`)
  await open(page)
  await expect(current(page)).toHaveText('Fix')
  await page.getByRole('group', { name: 'Tool of the Fix station' }).getByRole('button', { name: 'Adjust', exact: true }).click()
  const light = panel(page).getByRole('button', { name: 'Lighting', exact: true })
  if ((await light.getAttribute('aria-expanded')) !== 'true') await light.click()

  // No blur, no mark and no depth asked for.
  await expect(panel(page).getByRole('slider', { name: 'Blur' })).toHaveAttribute('aria-valuenow', '0')
  await expect(focusMark(page)).toHaveCount(0)
  let depthAsked = 0
  page.on('request', (sent) => {
    if (sent.url().endsWith('/nyxdiffusion/adjust/depth')) depthAsked += 1
  })

  // Blur on: the depth is worked out once, and the focus goes where the server finds the subject
  // (the fake host detects nothing: on what stands out).
  const depth = page.waitForResponse((answer) => answer.url().endsWith('/nyxdiffusion/adjust/depth'))
  const found = page.waitForResponse((answer) => answer.url().endsWith('/nyxdiffusion/adjust/focus'))
  const blur = panel(page).getByRole('slider', { name: 'Blur' })
  await blur.focus()
  await page.keyboard.press('End')
  await expect(blur).toHaveAttribute('aria-valuenow', '100')
  expect((await depth).status()).toBe(200)
  await expect(focusMark(page)).toBeVisible()
  await expect(focusMark(page).locator('g')).toHaveAttribute('transform', /^translate\(/)
  const box = (await focusMark(page).boundingBox())!
  const markAt = async () => {
    const [x, y] = ((await focusMark(page).locator('g').getAttribute('transform')) ?? '').replace(/[^0-9. ]/g, '').trim().split(/\s+/).map(Number)
    return [x / box.width, y / box.height]
  }
  const focusAnswer = await found
  expect(focusAnswer.status()).toBe(200)
  const { focus, by } = await focusAnswer.json()
  expect(by).toBe('saliency')
  await expect
    .poll(async () => {
      const [mx, my] = await markAt()
      return Math.abs(mx - focus[0]) < 0.01 && Math.abs(my - focus[1]) < 0.01
    })
    .toBe(true)
  // Found, not set by hand: Undo takes the blur and the focus back together.
  await page.locator('header').getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(blur).toHaveAttribute('aria-valuenow', '0')
  await expect(focusMark(page)).toHaveCount(0)
  await page.locator('header').getByRole('button', { name: 'Redo', exact: true }).click()
  await expect(blur).toHaveAttribute('aria-valuenow', '100')
  const [rx, ry] = await markAt()
  expect(Math.abs(rx - focus[0])).toBeLessThan(0.01)
  expect(Math.abs(ry - focus[1])).toBeLessThan(0.01)
  await expect(panel(page)).not.toContainText('Working out the depth')

  // The focus clicked on the picture.
  const setFocus = panel(page).getByRole('button', { name: 'Set the focus' })
  await setFocus.click()
  await expect(panel(page).getByRole('button', { name: 'Click the picture…' })).toHaveAttribute('aria-pressed', 'true')
  await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.7)
  await expect(setFocus).toHaveAttribute('aria-pressed', 'false')
  const [fx, fy] = await markAt()
  expect(Math.abs(fx - 0.3)).toBeLessThan(0.02)
  expect(Math.abs(fy - 0.7)).toBeLessThan(0.02)

  // Esc stops picking without moving it.
  await setFocus.click()
  await page.keyboard.press('Escape')
  await expect(setFocus).toHaveAttribute('aria-pressed', 'false')

  // The sharp zone and the blur in front.
  const zone = panel(page).getByRole('slider', { name: 'Sharp zone' })
  await expect(zone).toHaveAttribute('aria-valuenow', '20')
  await zone.focus()
  await page.keyboard.press('Shift+ArrowRight')
  await expect(zone).toHaveAttribute('aria-valuenow', '30')
  await panel(page).getByLabel('Blur in front of the focus too').check()

  // By a gradient: drawn as a drag on the picture, from near to far.
  await expect(panel(page).getByRole('button', { name: 'Draw the gradient' })).toHaveCount(0)
  await panel(page).getByRole('radio', { name: 'By a gradient' }).click()
  await expect(panel(page)).toContainText('Drag on the picture from near to far.')
  const draw = panel(page).getByRole('button', { name: 'Draw the gradient' })
  await draw.click()
  await expect(panel(page).getByRole('button', { name: 'Drag on the picture…' })).toBeVisible()
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.9)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.2, { steps: 5 })
  await page.mouse.up()
  await expect(draw).toHaveAttribute('aria-pressed', 'false')
  const line = focusMark(page).locator('line')
  await expect(line).toHaveCount(1)
  expect(Number(await line.getAttribute('y1')) / box.height).toBeCloseTo(0.9, 1)
  expect(Number(await line.getAttribute('y2')) / box.height).toBeCloseTo(0.2, 1)

  // Undo takes the drawn gradient back as one step.
  const undo = page.locator('header').getByRole('button', { name: 'Undo', exact: true })
  await undo.click()
  expect(Number(await line.getAttribute('y1')) / box.height).toBeCloseTo(1, 1)
  await page.locator('header').getByRole('button', { name: 'Redo', exact: true }).click()
  expect(Number(await line.getAttribute('y1')) / box.height).toBeCloseTo(0.9, 1)

  // A part by depth: its range and how much of the picture it takes.
  await panel(page).getByRole('button', { name: 'By depth', exact: true }).click()
  await expect(panel(page)).toContainText('· by depth')
  await expect(panel(page)).toContainText('0 is the farthest thing in the picture, 100 the nearest.')
  await expect(panel(page)).toContainText(/· \d+% of the picture/)
  await expect(panel(page).getByRole('slider', { name: 'Lower limit', exact: true }).last()).toHaveAttribute('aria-valuenow', '50')
  await expect(panel(page).getByRole('slider', { name: 'Upper limit', exact: true }).last()).toHaveAttribute('aria-valuenow', '100')
  await panel(page).getByRole('slider', { name: 'Brightness' }).last().focus()
  await page.keyboard.press('Shift+ArrowLeft')
  expect(depthAsked).toBe(1)

  // Kept: what the server is sent, and a new version.
  const kept = page.waitForRequest((sent) => sent.url().endsWith('/nyxdiffusion/adjust/keep'))
  const keptAnswer = page.waitForResponse((sent) => sent.url().endsWith('/nyxdiffusion/adjust/keep'))
  await page.locator('header').getByRole('button', { name: 'Keep', exact: true }).click()
  const sent = (await kept).postDataJSON()
  const step = sent.stack.steps.find((entry: { op: string }) => entry.op === 'depth_of_field')
  expect(step).toMatchObject({ op: 'depth_of_field', amount: 100, zone: 30, near: true, source: 'gradient' })
  expect(step.focus[0]).toBeCloseTo(0.3, 1)
  expect(step.focus[1]).toBeCloseTo(0.7, 1)
  expect(step.from[1]).toBeCloseTo(0.9, 1)
  expect(step.to[1]).toBeCloseTo(0.2, 1)
  expect(sent.stack.parts).toHaveLength(1)
  expect(sent.stack.parts[0].mask).toEqual({ kind: 'depth', invert: false, from: 50, to: 100, soft: 10 })
  expect((await keptAnswer).status()).toBe(200)
  await expect(page.getByText('Kept.', { exact: true })).toBeVisible()
})
