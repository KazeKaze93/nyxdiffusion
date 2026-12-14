import { expect, test, type Page } from '@playwright/test'

import { current, goTo, open, settled, sheets } from './helpers'

// ROADMAP 6c, iteration 31: Motion in Fix. A looping film from the still, no model: the preview
// film plays, the depth moves show their "stays still" depth and the plain ones do not, the
// film's size follows the choice and never passes the picture's, the settings are kept for the
// next time, and Keep makes a film of its own that the Video station shows (made from a still,
// with no Finish), while the tray picture stays as it was.
test.describe.configure({ mode: 'serial' })

const panel = (page: Page) => page.locator('aside')
const preview = (page: Page) => page.locator('video[aria-label="The film from the still"]')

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
  await page.addInitScript(`window.localStorage.setItem('nyxdiffusion.station', JSON.stringify({ station: 'fix', fixing: '${picture.id}' }))`)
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
  const keep = page.locator('header').getByRole('button', { name: 'Keep', exact: true })
  await expect(keep).toBeEnabled()
  // 1080 on the long side, but never larger than the picture: its own 512 × 768.
  await expect(page.locator('header')).toContainText('512 × 768')
  await panel(page).getByRole('radio', { name: '720' }).click()
  await expect(page.locator('header')).toContainText('480 × 720')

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
  await expect(panel(page).getByRole('radio', { name: 'None' })).toHaveAttribute('aria-checked', 'true')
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
  await expect(page.getByText('Kept as a film: it is in the Video station.', { exact: true })).toBeVisible({ timeout: 120_000 })
  const { sheets: films } = await (await request.get('/nyxdiffusion/videos')).json()
  const film = films[0].pictures[0]
  expect(film.params.motion).toEqual({ move: 'orbit', strength: 50, focus: 70, seconds: 2, fps: 30, size: 720, overlay: 'snow', amount: 50, place: 'behind' })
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
  await page.getByRole('main', { name: 'Films' }).getByRole('button').first().click()
  const player = page.getByRole('dialog')
  await expect(player.locator('video')).toHaveAttribute('src', new RegExp(`/library/${film.id}/video$`))
  await expect(player.getByRole('button', { name: 'Finish', exact: true })).toHaveCount(0)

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
  await page.addInitScript(`window.localStorage.setItem('nyxdiffusion.station', JSON.stringify({ station: 'fix', fixing: '${picture.id}' }))`)
  await page.addInitScript(() => {
    if (sessionStorage.getItem('paint-cleared')) return
    localStorage.setItem('nyxdiffusion.motion', JSON.stringify({ move: 'paint', seconds: 2, fps: 24, size: 720, strength: 80 }))
    localStorage.removeItem('nyxdiffusion.motion.brush')
    sessionStorage.setItem('paint-cleared', '1')
  })
  const sent: { paint?: { how: string; width: number; points: number[][] }[]; move: string }[] = []
  page.on('request', (one) => { if (one.url().includes('/motion/')) sent.push(one.postDataJSON().motion) })
  await open(page)
  await page.getByRole('group', { name: 'Tool of the Fix station' }).getByRole('button', { name: 'Motion', exact: true }).click()

  // Nothing painted: the picture to paint on, a hint, no preview asked, nothing to keep.
  await expect(panel(page).getByRole('radio', { name: 'Painted' })).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByText('Draw on the picture where it moves, the way it moves.', { exact: true })).toBeVisible()
  await expect(panel(page).getByText('Stays still', { exact: true })).toHaveCount(0)
  const keep = page.locator('header').getByRole('button', { name: 'Keep', exact: true })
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
  await expect(page.getByText('Draw on the picture where it moves, the way it moves.', { exact: true })).toBeVisible()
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
  await expect(page.getByText('Kept as a film: it is in the Video station.', { exact: true })).toBeVisible({ timeout: 120_000 })
  const { sheets: films } = await (await request.get('/nyxdiffusion/videos')).json()
  const film = films[0].pictures[0]
  expect(film.params.motion.move).toBe('paint')
  expect(film.params.motion.paint).toHaveLength(1)
  expect(film.params.motion.paint[0].how).toBe('sway')
  expect(film.params.motion.paint[0].width).toBe(10)
})
