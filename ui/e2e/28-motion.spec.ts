import { expect, test, type Page } from '@playwright/test'

import { current, goTo, open, settled, sheets } from './helpers'

// Motion in Fix. A looping film from the still, no model: the preview
// film plays, the depth moves show their "stays still" depth and the plain ones do not, the
// film's size follows the choice and never passes the picture's, the settings are kept for the
// next time, and Keep makes a film of its own that the Video station shows (made from a still,
// with no Finish), while the tray picture stays as it was.
test.describe.configure({ mode: 'serial' })

const panel = (page: Page) => page.locator('aside')
const preview = (page: Page) => page.locator('video[aria-label="Video from a still"]')

test('Motion: previewed, changed, kept as a film, shown in the Video station', async ({ page, request }) => {
  const { settings } = await (await request.get('/nyxdiffusion/options')).json()
  const answer = await request.post('/nyxdiffusion/sheet', {
    data: { request: { ...settings, prompt: 'a lighthouse on a rock', count: 1, width: 512, height: 768, cards: [], refs: [] } },
  })
  expect(answer.ok()).toBe(true)
  await settled(request)
  const picture = (await sheets(request))[0].pictures[0]
  expect((await request.post('/nyxdiffusion/mark', { data: { id: picture.id, picked: true } })).ok()).toBe(true)
  const trayBefore = JSON.stringify((await (await request.get('/nyxdiffusion/library')).json()).tray)
  await page.addInitScript(`sessionStorage.setItem('nyxdiffusion.begun', '1'); window.localStorage.setItem('nyxdiffusion.station', JSON.stringify({ station: 'fix', fixing: '${picture.id}' }))`)
  // The settings of an earlier run cleared once, not again on the reload below.
  await page.addInitScript(() => {
    if (sessionStorage.getItem('motion-cleared')) return
    localStorage.removeItem('nyxdiffusion.motion')
    sessionStorage.setItem('motion-cleared', '1')
  })
  await open(page)
  await expect(current(page)).toHaveText('Fix')
  await page.getByRole('group', { name: 'Tool of the Fix station' }).getByRole('button', { name: 'Motion', exact: true }).click()

  // Push in at first: a preview film plays; the depth that stays still is offered.
  await expect(panel(page).getByRole('radio', { name: 'Push in' })).toHaveAttribute('aria-checked', 'true')
  await expect(preview(page)).toHaveAttribute('src', /^blob:/, { timeout: 60_000 })
  await expect(panel(page).getByText('Stays still')).toBeVisible()
  const keep = page.locator('header').getByRole('button', { name: 'Save as MP4', exact: true })
  await expect(keep).toBeEnabled()
  // 1080 on the long side, but never larger than the picture: its own 512 × 768.
  await expect(panel(page).locator('[data-video-facts]')).toContainText('512 × 768 ·')
  await panel(page).getByRole('radio', { name: '720' }).click()
  await expect(panel(page).locator('[data-video-facts]')).toContainText('480 × 720 ·')

  // Zoom needs no depth: no "stays still"; a new preview comes.
  const first = await preview(page).getAttribute('src')
  await panel(page).getByRole('radio', { name: 'Zoom' }).click()
  await expect(panel(page).getByText('Stays still', { exact: true })).toHaveCount(0)
  await expect(preview(page)).not.toHaveAttribute('src', first!, { timeout: 60_000 })
  await panel(page).getByRole('radio', { name: 'Orbit' }).click()
  await expect(panel(page).getByText('Stays still')).toBeVisible()

  // The length: 2 seconds at the slider's lower end.
  const length = panel(page).getByRole('slider').nth(2)
  await length.focus()
  await page.keyboard.press('Home')
  await expect(panel(page)).toContainText('2 s')
  await panel(page).getByRole('radio', { name: '30' }).click()

  // Particles: none at first; snow shows how many and, with a depth move, in front or behind.
  await expect(page.getByRole('region', { name: 'Particles' }).getByRole('radio', { name: 'None' })).toHaveAttribute('aria-checked', 'true')
  await expect(panel(page).getByText('How many')).toHaveCount(0)
  const before = await preview(page).getAttribute('src')
  await panel(page).getByRole('radio', { name: 'Snow' }).click()
  await expect(panel(page).getByText('How many')).toBeVisible()
  await panel(page).getByRole('radio', { name: 'Behind' }).click()
  await expect(preview(page)).not.toHaveAttribute('src', before!, { timeout: 60_000 })
  await panel(page).getByRole('radio', { name: 'Zoom' }).click()
  await expect(panel(page).getByRole('radio', { name: 'Behind' })).toHaveCount(0)
  await panel(page).getByRole('radio', { name: 'Orbit' }).click()
  await expect(panel(page).getByRole('radio', { name: 'Behind' })).toHaveAttribute('aria-checked', 'true')

  // Kept: a film of its own in the Video station, and the tray picture as it was.
  await expect(keep).toBeEnabled({ timeout: 60_000 })
  await keep.click()
  await expect(page.getByText('Kept as a video in Video.', { exact: true })).toBeVisible({ timeout: 120_000 })
  const { sheets: films } = await (await request.get('/nyxdiffusion/videos')).json()
  const film = films[0].pictures[0]
  expect(film.params.motion).toEqual({ move: 'orbit', strength: 50, focus: 70, seconds: 2, fps: 30, size: 720, overlay: 'snow', amount: 50, place: 'behind', light: 'none', glow: 50, part: 'none', swing: 50, blink: false, glance: false })
  expect(film.video).toEqual({ frames: 60, fps: 30, seconds: 2, sound: null })
  expect([film.width, film.height]).toEqual([480, 720])
  expect(JSON.stringify((await (await request.get('/nyxdiffusion/library')).json()).tray)).toBe(trayBefore)

  // The settings are kept for the next time.
  await page.reload()
  await page.getByRole('group', { name: 'Tool of the Fix station' }).getByRole('button', { name: 'Motion', exact: true }).click()
  await expect(panel(page).getByRole('radio', { name: 'Orbit' })).toHaveAttribute('aria-checked', 'true')
  await expect(panel(page).getByRole('radio', { name: '720' })).toHaveAttribute('aria-checked', 'true')

  // In the Video station: said to be made from a still, played, and with nothing to finish.
  await goTo(page, 'Video')
  await expect(page.getByText('Made from a still by Motion, a tool of Fix')).toBeVisible()
  await page.locator('[data-film]').first().click()
  const player = page.getByRole('complementary', { name: 'Chosen video' })
  await expect(player.locator('video')).toHaveAttribute('src', new RegExp(`/library/${film.id}/video$`))
  await expect(player.getByRole('button', { name: 'Regenerate with all steps', exact: true })).toHaveCount(0)

  // Saved as a Wallpaper Engine wallpaper: a zip named by the seed.
  const saving = page.waitForEvent('download')
  await player.getByRole('link', { name: 'Save as a wallpaper' }).click()
  const saved = await saving
  expect(saved.suggestedFilename()).toBe(`wallpaper-${film.params.seed}.zip`)
  const zip = await (await saved.createReadStream()).toArray()
  expect(Buffer.concat(zip).subarray(0, 4).toString('latin1')).toBe('PK\u0003\u0004')

  // Saved as a Wallpaper Engine scene: the first frame cut into layers by depth, a zip of one
  // folder with the scene's project, named by the seed.
  const savingScene = page.waitForEvent('download', { timeout: 120_000 })
  await player.getByRole('button', { name: 'Save as a scene wallpaper' }).click()
  const scene = await savingScene
  expect(scene.suggestedFilename()).toBe(`scene-wallpaper-${film.params.seed}.zip`)
  const sceneZip = Buffer.concat(await (await scene.createReadStream()).toArray())
  expect(sceneZip.subarray(0, 4).toString('latin1')).toBe('PK\u0003\u0004')
  const names = sceneZip.toString('latin1')
  for (const name of ['project.json', 'scene.json', 'preview.jpg', 'materials/layer1.png', 'materials/layer1.tex-json', 'models/layer1.json']) {
    expect(names).toContain(`scene-wallpaper-${film.params.seed}/${name}`)
  }
  await expect(player.getByRole('button', { name: 'Save as a scene wallpaper' })).toBeEnabled()
})

test('Motion: Painted, strokes drawn, undone, cleared, and kept with the film', async ({ page, request }) => {
  const picture = (await sheets(request))[0].pictures[0]
  await page.addInitScript(`sessionStorage.setItem('nyxdiffusion.begun', '1'); window.localStorage.setItem('nyxdiffusion.station', JSON.stringify({ station: 'fix', fixing: '${picture.id}' }))`)
  await page.addInitScript(() => {
    if (sessionStorage.getItem('paint-cleared')) return
    localStorage.setItem('nyxdiffusion.motion', JSON.stringify({ move: 'paint', seconds: 2, fps: 24, size: 720, strength: 80 }))
    localStorage.removeItem('nyxdiffusion.motion.brush')
    sessionStorage.setItem('paint-cleared', '1')
  })
  const sent: { paint?: { how: string; width: number; points: number[][] }[]; move: string }[] = []
  page.on('request', (one) => { if (/\/motion\/(preview|keep)$/.test(one.url())) sent.push(one.postDataJSON().motion) })
  await open(page)
  await page.getByRole('group', { name: 'Tool of the Fix station' }).getByRole('button', { name: 'Motion', exact: true }).click()

  // Nothing painted: the picture to paint on, a hint, no preview asked, nothing to keep.
  await expect(panel(page).getByRole('radio', { name: 'Painted' })).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByText('Draw on the moving areas, following their motion.', { exact: true })).toBeVisible()
  await expect(panel(page).getByText('Stays still', { exact: true })).toHaveCount(0)
  const keep = page.locator('header').getByRole('button', { name: 'Save as MP4', exact: true })
  await expect(keep).toBeDisabled()
  await page.waitForTimeout(600)
  expect(sent).toHaveLength(0)
  await expect(panel(page).getByRole('radio', { name: 'Flows' })).toHaveAttribute('aria-checked', 'true')

  // A stroke drawn from left to right across the middle: a preview with it.
  const canvas = page.getByRole('application', { name: 'Paint where the picture moves' })
  const box = (await canvas.boundingBox())!
  const draw = async (from: [number, number], to: [number, number]) => {
    await page.mouse.move(box.x + box.width * from[0], box.y + box.height * from[1])
    await page.mouse.down()
    for (let k = 1; k <= 10; k++) {
      await page.mouse.move(box.x + box.width * (from[0] + (to[0] - from[0]) * k / 10), box.y + box.height * (from[1] + (to[1] - from[1]) * k / 10))
    }
    await page.mouse.up()
  }
  await draw([0.2, 0.5], [0.8, 0.5])
  await expect(canvas.locator('[data-stroke="flow"]')).toHaveCount(1)
  await expect(preview(page)).toHaveAttribute('src', /^blob:/, { timeout: 60_000 })
  const first = sent[sent.length - 1]
  expect(first.move).toBe('paint')
  expect(first.paint).toHaveLength(1)
  expect(first.paint![0].how).toBe('flow')
  expect(first.paint![0].width).toBe(8)
  const points = first.paint![0].points
  expect(points.length).toBeGreaterThanOrEqual(5)
  expect(points[0][0]).toBeLessThan(0.25)
  expect(points[points.length - 1][0]).toBeGreaterThan(0.75)
  expect(Math.abs(points[0][1] - 0.5)).toBeLessThan(0.03)

  // A swaying stroke with a wider brush; undone; the flowing one cleared: the hint again.
  await panel(page).getByRole('radio', { name: 'Sways' }).click()
  await panel(page).getByRole('slider').nth(0).focus()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  await draw([0.5, 0.2], [0.5, 0.4])
  await expect(canvas.locator('[data-stroke="sway"]')).toHaveCount(1)
  await expect.poll(() => sent[sent.length - 1].paint?.map((one) => [one.how, one.width])).toEqual([['flow', 8], ['sway', 10]])
  await panel(page).getByRole('button', { name: 'Undo the last stroke' }).click()
  await expect(canvas.locator('[data-stroke]')).toHaveCount(1)
  await panel(page).getByRole('button', { name: 'Clear' }).click()
  await expect(page.getByText('Draw on the moving areas, following their motion.', { exact: true })).toBeVisible()
  await expect(keep).toBeDisabled()

  // Strokes hidden while they are not wanted: the picture is still painted on when empty.
  await panel(page).getByRole('switch', { name: 'Show the strokes' }).click()
  await expect(canvas).toBeVisible()
  await draw([0.3, 0.7], [0.7, 0.6])
  await expect(page.getByRole('application', { name: 'Paint where the picture moves' })).toHaveCount(0)
  await panel(page).getByRole('switch', { name: 'Show the strokes' }).click()
  await expect(canvas.locator('[data-stroke="sway"]')).toHaveCount(1)

  // Kept: the film's params hold the strokes.
  await expect(preview(page)).toHaveAttribute('src', /^blob:/, { timeout: 60_000 })
  await expect(keep).toBeEnabled({ timeout: 60_000 })
  await keep.click()
  await expect(page.getByText('Kept as a video in Video.', { exact: true })).toBeVisible({ timeout: 120_000 })
  const { sheets: films } = await (await request.get('/nyxdiffusion/videos')).json()
  const film = films[0].pictures[0]
  expect(film.params.motion.move).toBe('paint')
  expect(film.params.motion.paint).toHaveLength(1)
  expect(film.params.motion.paint[0].how).toBe('sway')
  expect(film.params.motion.paint[0].width).toBe(10)
})

test('Motion: light and water over a painted area, with any move, kept with the film', async ({ page, request }) => {
  const picture = (await sheets(request))[0].pictures[0]
  await page.addInitScript(`sessionStorage.setItem('nyxdiffusion.begun', '1'); window.localStorage.setItem('nyxdiffusion.station', JSON.stringify({ station: 'fix', fixing: '${picture.id}' }))`)
  await page.addInitScript(() => {
    if (sessionStorage.getItem('light-cleared')) return
    localStorage.setItem('nyxdiffusion.motion', JSON.stringify({ move: 'zoom', seconds: 2, fps: 24, size: 720, strength: 30 }))
    localStorage.removeItem('nyxdiffusion.motion.brush')
    sessionStorage.setItem('light-cleared', '1')
  })
  const sent: { paint?: { how: string }[]; move: string; light?: string; glow?: number }[] = []
  page.on('request', (one) => { if (/\/motion\/(preview|keep)$/.test(one.url())) sent.push(one.postDataJSON().motion) })
  await open(page)
  await page.getByRole('group', { name: 'Tool of the Fix station' }).getByRole('button', { name: 'Motion', exact: true }).click()
  const light = page.getByRole('region', { name: 'Light and water' })

  // No light: nothing to paint on, the light's strength hidden.
  await expect(light.getByRole('radio', { name: 'None' })).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByRole('application', { name: 'Paint where the picture moves' })).toHaveCount(0)
  await expect(panel(page).getByText('Strength of the light', { exact: true })).toHaveCount(0)
  await expect(preview(page)).toHaveAttribute('src', /^blob:/, { timeout: 60_000 })

  // Caustics: over the whole picture at first, then over a painted area.
  await light.getByRole('radio', { name: 'Caustics' }).click()
  await expect(panel(page).getByText('Strength of the light', { exact: true })).toBeVisible()
  await expect.poll(() => sent[sent.length - 1]).toMatchObject({ move: 'zoom', light: 'caustics', glow: 50 })
  expect(sent[sent.length - 1].paint).toBeUndefined()
  // The paint tools hold only the area's brush with another move.
  await expect(panel(page).getByRole('radio', { name: 'Flows' })).toHaveCount(0)
  const canvas = page.getByRole('application', { name: 'Paint where the picture moves' })
  const box = (await canvas.boundingBox())!
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.8)
  await page.mouse.down()
  for (let k = 1; k <= 8; k++) await page.mouse.move(box.x + box.width * (0.2 + 0.06 * k), box.y + box.height * 0.8)
  await page.mouse.up()
  await expect(canvas.locator('[data-stroke="area"]')).toHaveCount(1)
  await expect.poll(() => sent[sent.length - 1].paint?.map((one) => one.how)).toEqual(['area'])

  // Painted: the area stays and the brush can paint it too; with only the area, nothing moves yet.
  await panel(page).getByRole('radio', { name: 'Painted' }).click()
  await expect(panel(page).getByRole('radio', { name: 'Light here' })).toBeVisible()
  await expect(page.getByText('Draw on the moving areas, following their motion.', { exact: true })).toBeVisible()
  const keep = page.locator('header').getByRole('button', { name: 'Save as MP4', exact: true })
  await expect(keep).toBeDisabled()

  // No light: the area strokes are not shown or sent; back to caustics, they are again.
  await light.getByRole('radio', { name: 'None' }).click()
  await expect(canvas.locator('[data-stroke="area"]')).toHaveCount(0)
  await panel(page).getByRole('radio', { name: 'Zoom' }).click()
  await expect.poll(() => sent[sent.length - 1]).toMatchObject({ move: 'zoom', light: 'none' })
  expect(sent[sent.length - 1].paint).toBeUndefined()
  await light.getByRole('radio', { name: 'Caustics' }).click()
  await expect(page.getByRole('application', { name: 'Paint where the picture moves' }).locator('[data-stroke="area"]')).toHaveCount(1)

  // The light's strength, then Keep: the film's params hold the light and its area.
  await panel(page).getByRole('slider').last().focus()
  await page.keyboard.press('ArrowRight')
  await expect.poll(() => sent[sent.length - 1].glow).toBe(51)
  await expect(preview(page)).toHaveAttribute('src', /^blob:/, { timeout: 60_000 })
  await expect(keep).toBeEnabled({ timeout: 60_000 })
  await keep.click()
  await expect(page.getByText('Kept as a video in Video.', { exact: true })).toBeVisible({ timeout: 120_000 })
  const { sheets: films } = await (await request.get('/nyxdiffusion/videos')).json()
  const film = films[0].pictures[0]
  expect(film.params.motion).toMatchObject({ move: 'zoom', light: 'caustics', glow: 51 })
  expect(film.params.motion.paint.map((one: { how: string }) => one.how)).toEqual(['area'])
})

test('Motion: a part that moves, painted over, cut out and kept with the film', async ({ page, request }) => {
  const picture = (await sheets(request))[0].pictures[0]
  await page.addInitScript(`sessionStorage.setItem('nyxdiffusion.begun', '1'); window.localStorage.setItem('nyxdiffusion.station', JSON.stringify({ station: 'fix', fixing: '${picture.id}' }))`)
  await page.addInitScript(() => {
    if (sessionStorage.getItem('part-cleared')) return
    localStorage.setItem('nyxdiffusion.motion', JSON.stringify({ move: 'zoom', seconds: 2, fps: 24, size: 720, strength: 0 }))
    localStorage.removeItem('nyxdiffusion.motion.brush')
    sessionStorage.setItem('part-cleared', '1')
  })
  const sent: { paint?: { how: string }[]; part?: string; swing?: number }[] = []
  page.on('request', (one) => { if (/\/motion\/(preview|keep)$/.test(one.url())) sent.push(one.postDataJSON().motion) })
  await open(page)
  await page.getByRole('group', { name: 'Tool of the Fix station' }).getByRole('button', { name: 'Motion', exact: true }).click()
  const part = page.getByRole('region', { name: 'A part that moves' })
  await expect(part.getByRole('radio', { name: 'None' })).toHaveAttribute('aria-checked', 'true')
  await expect(panel(page).getByText('How much it moves', { exact: true })).toHaveCount(0)
  await expect(preview(page)).toHaveAttribute('src', /^blob:/, { timeout: 60_000 })

  // Spin with nothing painted: a hint, no preview asked, nothing to keep; one brush, no choice.
  await part.getByRole('radio', { name: 'Spin' }).click()
  await expect(page.getByText('Paint over the part that moves.', { exact: true })).toBeVisible()
  const keep = page.locator('header').getByRole('button', { name: 'Save as MP4', exact: true })
  await expect(keep).toBeDisabled()
  const before = sent.length
  await page.waitForTimeout(600)
  expect(sent.length).toBe(before)
  await expect(panel(page).getByRole('radio', { name: 'The part' })).toHaveCount(0)

  // The part painted: a preview with it; the hint goes.
  const canvas = page.getByRole('application', { name: 'Paint where the picture moves' })
  const box = (await canvas.boundingBox())!
  await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.3)
  await page.mouse.down()
  for (let k = 1; k <= 8; k++) await page.mouse.move(box.x + box.width * (0.4 + 0.025 * k), box.y + box.height * 0.3)
  await page.mouse.up()
  await expect(canvas.locator('[data-stroke="part"]')).toHaveCount(1)
  await expect(page.getByText('Paint over the part that moves.', { exact: true })).toHaveCount(0)
  await expect.poll(() => sent[sent.length - 1]).toMatchObject({ part: 'spin', swing: 50 })
  expect(sent[sent.length - 1].paint?.map((one) => one.how)).toEqual(['part'])

  // With a light too, the brush paints either; the part's strokes stay.
  await page.getByRole('region', { name: 'Light and water' }).getByRole('radio', { name: 'Rays' }).click()
  await expect(panel(page).getByRole('radio', { name: 'The part' })).toHaveAttribute('aria-checked', 'true')
  await expect(panel(page).getByRole('radio', { name: 'Light here' })).toBeVisible()
  await page.getByRole('region', { name: 'Light and water' }).getByRole('radio', { name: 'None' }).click()

  // Pulse, more of it; kept: the film's params hold the part and its strokes.
  await part.getByRole('radio', { name: 'Pulse' }).click()
  await panel(page).getByRole('slider').last().focus()
  await page.keyboard.press('ArrowRight')
  await expect.poll(() => sent[sent.length - 1]).toMatchObject({ part: 'pulse', swing: 51 })
  await expect(preview(page)).toHaveAttribute('src', /^blob:/, { timeout: 60_000 })
  await expect(keep).toBeEnabled({ timeout: 60_000 })
  await keep.click()
  await expect(page.getByText('Kept as a video in Video.', { exact: true })).toBeVisible({ timeout: 120_000 })
  const { sheets: films } = await (await request.get('/nyxdiffusion/videos')).json()
  const film = films[0].pictures[0]
  expect(film.params.motion).toMatchObject({ part: 'pulse', swing: 51 })
  expect(film.params.motion.paint.map((one: { how: string }) => one.how)).toEqual(['part'])
})

test('Motion: eyes that blink, painted, repainted closed by the model, one variant kept, and filmed', async ({ page, request }) => {
  const picture = (await sheets(request))[0].pictures[0]
  await page.addInitScript(`sessionStorage.setItem('nyxdiffusion.begun', '1'); window.localStorage.setItem('nyxdiffusion.station', JSON.stringify({ station: 'fix', fixing: '${picture.id}' }))`)
  await page.addInitScript(() => {
    if (sessionStorage.getItem('eyes-cleared')) return
    localStorage.setItem('nyxdiffusion.motion', JSON.stringify({ move: 'zoom', seconds: 2, fps: 24, size: 720, strength: 0 }))
    localStorage.removeItem('nyxdiffusion.motion.brush')
    sessionStorage.setItem('eyes-cleared', '1')
  })
  const sent: { paint?: { how: string }[]; blink?: boolean }[] = []
  page.on('request', (one) => { if (one.url().includes('/motion/preview') || one.url().includes('/motion/keep')) sent.push(one.postDataJSON().motion) })
  await open(page)
  await page.getByRole('group', { name: 'Tool of the Fix station' }).getByRole('button', { name: 'Motion', exact: true }).click()
  const eyes = page.getByRole('region', { name: 'Eyes' })
  await expect(preview(page)).toHaveAttribute('src', /^blob:/, { timeout: 60_000 })
  await expect(eyes.getByRole('button', { name: 'Make the closed eyes' })).toHaveCount(0)

  // Blink with nothing painted: a hint, nothing to keep, nothing to make yet.
  await eyes.getByText('Blink', { exact: true }).click()
  await expect(page.getByText('Paint over the eyes.', { exact: true })).toBeVisible()
  const keep = page.locator('header').getByRole('button', { name: 'Save as MP4', exact: true })
  await expect(keep).toBeDisabled()
  const make = eyes.getByRole('button', { name: 'Make the closed eyes', exact: true })
  await expect(make).toBeDisabled()

  // The eyes painted: the closed eyes can be made; still no film until they are.
  const canvas = page.getByRole('application', { name: 'Paint where the picture moves' })
  const box = (await canvas.boundingBox())!
  await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.35)
  await page.mouse.down()
  for (let k = 1; k <= 8; k++) await page.mouse.move(box.x + box.width * (0.4 + 0.025 * k), box.y + box.height * 0.35)
  await page.mouse.up()
  await expect(canvas.locator('[data-stroke="eyes"]')).toHaveCount(1)
  await expect(page.getByText('Paint over the eyes.', { exact: true })).toHaveCount(0)
  await expect(keep).toBeDisabled()
  const before = sent.length
  const repaint = page.waitForRequest((asking) => asking.url().endsWith('/nyxdiffusion/fix/repaint'))
  await make.click()
  const body = (await repaint).postDataJSON() as { prompt: string; count: number; soft?: boolean; strokes: { width: number; points: number[][] }[] }
  expect([body.prompt, body.count, body.soft, body.strokes.length]).toEqual(['closed eyes', 4, true, 1])
  // In the version's pixels: the stroke ran across 40–60 % of its width, at 35 % of its height.
  const { sheets: all } = await (await request.get('/nyxdiffusion/library')).json()
  const width = Number(all.flatMap((one: { pictures: { id: string; width?: number }[] }) => one.pictures).find((one: { id: string }) => one.id === picture.id).width)
  expect(width).toBeGreaterThan(0)
  expect(body.strokes[0].points[0][0]).toBeGreaterThan(width * 0.38)
  expect(body.strokes[0].points[0][0]).toBeLessThan(width * 0.42)
  expect(sent.length).toBe(before)

  // A variant chosen: kept beside the version, the film blinks; kept with its strokes.
  const first = eyes.getByRole('button', { name: 'Use these eyes: variant 1' })
  await expect(first).toBeVisible({ timeout: 120_000 })
  const kept = page.waitForRequest((asking) => asking.url().endsWith('/nyxdiffusion/motion/eyes'))
  await first.click()
  expect((await kept).postDataJSON()).toMatchObject({ which: 'closed', id: picture.id })
  await expect(eyes.getByText('The closed eyes are made.', { exact: true })).toBeVisible()
  await expect(first).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(() => sent[sent.length - 1]).toMatchObject({ blink: true })
  expect(sent[sent.length - 1].paint?.map((one) => one.how)).toEqual(['eyes'])
  await expect(preview(page)).toHaveAttribute('src', /^blob:/, { timeout: 60_000 })
  await expect(keep).toBeEnabled({ timeout: 60_000 })
  await keep.click()
  await expect(page.getByText('Kept as a video in Video.', { exact: true })).toBeVisible({ timeout: 120_000 })
  const { sheets: films } = await (await request.get('/nyxdiffusion/videos')).json()
  const film = films[0].pictures[0]
  expect(film.params.motion).toMatchObject({ blink: true, glance: false })
  expect(film.params.motion.paint.map((one: { how: string }) => one.how)).toEqual(['eyes'])

  // After a reload the closed eyes are still there for this version; looking aside is not made.
  await page.reload()
  await page.getByRole('group', { name: 'Tool of the Fix station' }).getByRole('button', { name: 'Motion', exact: true }).click()
  await expect(eyes.getByText('The closed eyes are made.', { exact: true })).toBeVisible()
  await expect(eyes.getByRole('button', { name: 'Make the closed eyes again' })).toBeVisible()
  await eyes.getByText('Look aside', { exact: true }).click()
  await expect(eyes.getByRole('button', { name: 'Make the eyes that look aside', exact: true })).toBeVisible()
  await settled(request)
})

