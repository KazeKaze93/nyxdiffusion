import { expect, test, type Page } from '@playwright/test'

import { choose, goTo, open } from './helpers'

/* ControlNet with the models of families of their own: only the files made for them are offered, a family
 * nobody published one for says so, and what a file cannot do is not on the page. The files are given here. */

const CARD = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABgAAAAgCAIAAACHPC9vAAAAQUlEQVR4nGM8YaPBQA3ARBVTGEYNGpqBzYIppLHlBDE6b/hY0MRFTKMGEQSjYUQYjIbRiA4jxtEKkiAYfLFGNYMAVq8FmcVXzlIAAAAASUVORK5CYII=',
  'base64',
)
const NET = 'z-union.safetensors'
const LORA = 'moss_image_canny_control.safetensors'
const BASES = { 'fake-union': 'SDXL', [NET]: 'Z-Image', [LORA]: 'MOSS-Image' }

const panel = (page: Page) => page.locator('aside')

test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

/** The form stands on a model of `family`; `without`: the files that are not here. */
async function stand(page: Page, family: string, without: string[] = []) {
  const now = { family, without }
  await page.route(/\/nyxdiffusion\/options(\?|$)/, async (route) => {
    const answer = await route.fetch()
    const options = await answer.json()
    const kind = (models: string[]) => ({ preprocessors: [], models: models.filter((model) => !now.without.includes(model)), modes: ['balanced'] })
    options.controls = {
      ...options.controls,
      types: { pose: kind(['fake-union', NET]), edges: kind(['fake-union', NET, LORA]), normal: kind(['fake-union']) },
      bases: BASES,
      without: { [LORA]: ['mask', 'steps'] },
    }
    if (now.family) options.modelDefaults = { ...options.modelDefaults, [options.model]: { ...options.modelDefaults?.[options.model], family: now.family } }
    await route.fulfill({ response: answer, json: options })
  })
  return now
}

async function add(page: Page) {
  await panel(page).getByRole('button', { name: 'Add a ControlNet' }).click()
  await page.getByRole('radio', { name: 'Reference images' }).click()
  await page.getByRole('button', { name: 'family card: press to choose it' }).first().click()
  await expect(page.getByText(/^ControlNet 1 · /)).toBeVisible()
}

test.beforeEach(async ({ request }) => {
  expect((await request.post('/nyxdiffusion/references/add?name=family%20card.png', { data: CARD })).ok()).toBe(true)
})

test('[CN-017] a family is offered its own ControlNet and its kinds alone, and the request carries it', async ({ page }) => {
  const now = await stand(page, 'zimage')
  await open(page)
  await goTo(page, 'Generate')
  await add(page)
  await expect(panel(page)).toContainText('1 · Pose')
  const kinds = page.getByRole('combobox', { name: 'Control type' })
  await kinds.click()
  await expect(page.getByRole('option')).toHaveText(['Pose', 'Edges (Canny)']) // surfaces: only a file for SDXL knows them
  await page.keyboard.press('Escape')
  await expect(page.locator('main').getByRole('combobox', { name: 'Model', exact: true })).toContainText(NET)
  await expect(page.getByRole('button', { name: 'Choose a mask' })).toBeVisible()
  await panel(page).getByLabel('Prompt', { exact: true }).fill('a lamp')
  const sent = page.waitForRequest((one) => one.method() === 'POST' && one.url().endsWith('/nyxdiffusion/sheet'))
  await page.route('**/nyxdiffusion/sheet', (route) => route.fulfill({ status: 409, json: { error: 'Not now.' } }))
  await panel(page).getByRole('button', { name: /^Generate/ }).click()
  expect((await sent).postDataJSON().request.controls).toMatchObject([{ type: 'pose', model: NET }])

  // The file of another family stops the run and says for which it is.
  await choose(page, page.locator('main').getByRole('combobox', { name: 'Model', exact: true }), /^fake-union/)
  await expect(page.getByText('This model is for SDXL, the checkpoint is Z-Image.')).toBeVisible()
  await expect(panel(page)).toContainText('ControlNet 1: its model is for SDXL, the checkpoint is Z-Image. Choose another ControlNet model.')
  expect(now.family).toBe('zimage')
})

test('[CN-018] no file for the family, and a family with none published, are told apart', async ({ page }) => {
  const now = await stand(page, 'zimage', [NET])
  await open(page)
  await goTo(page, 'Generate')
  const button = panel(page).getByRole('button', { name: 'Add a ControlNet' })
  await expect(button).toBeDisabled()
  await expect(panel(page)).toContainText('no models for it')
  await expect(page.getByTitle('No ControlNet model for Z-Image is installed. Get one in Settings › Optional models.').first()).toBeVisible()
  now.family = 'chroma'
  now.without = []
  await page.reload()
  await goTo(page, 'Generate')
  await expect(button).toBeDisabled()
  await expect(panel(page)).toContainText('not with Chroma')
  await expect(page.getByTitle('No ControlNet was published for Chroma.').first()).toBeVisible()
})

test('[CN-019] a control LoRA has no mask and no steps, and lets go of those set before', async ({ page }) => {
  await stand(page, 'mossimage')
  await open(page)
  await goTo(page, 'Generate')
  await add(page)
  await expect(panel(page)).toContainText(/1 · Edges \(Canny\)weight 1\.00(?! · steps)/)
  await expect(page.getByText('this model always acts on the whole picture')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Choose a mask' })).toHaveCount(0)
  await expect(page.getByText('Starting and ending step')).toHaveCount(0)
})

test('[CN-020] a new unit starts where the makers of the family files say', async ({ page }) => {
  await stand(page, 'flux1')
  await page.route(/\/nyxdiffusion\/options(\?|$)/, async (route) => {
    const answer = await route.fetch()
    const options = await answer.json()
    expect(options.controls.starts['FLUX.1']).toEqual({ weight: 0.7, end: 0.8 }) // the server's own word
    options.controls = { ...options.controls, types: { edges: { preprocessors: [], models: ['flux-union.safetensors'], modes: ['balanced'] } }, bases: { 'flux-union.safetensors': 'FLUX.1' } }
    options.modelDefaults = { ...options.modelDefaults, [options.model]: { ...options.modelDefaults?.[options.model], family: 'flux1' } }
    await route.fulfill({ response: answer, json: options })
  })
  await open(page)
  await goTo(page, 'Generate')
  await add(page)
  await expect(panel(page)).toContainText('weight 0.70')
})

test('[CN-021] in the smallest window the heading of a ControlNet ends in an ellipsis, with the whole name in its tooltip', async ({ page }) => {
  await stand(page, 'mossimage')
  await open(page)
  await goTo(page, 'Generate')
  await add(page)
  await page.setViewportSize({ width: 960, height: 520 })
  const heading = page.locator('.nx-guide-room').getByText('ControlNet 1 · Edges (Canny)', { exact: true })
  const row = () =>
    heading.evaluate((node) => {
      const [own, room] = [node.getBoundingClientRect(), node.closest('.nx-guide-room')!.getBoundingClientRect()]
      return { inside: own.right <= room.right, whole: node.scrollWidth <= node.clientWidth, dots: getComputedStyle(node).textOverflow === 'ellipsis' }
    })
  expect(await row()).toMatchObject({ inside: true, dots: true })
  await expect(heading).toHaveAttribute('title', 'ControlNet 1 · Edges (Canny)')
  // Where there is room it is whole: the hint beside it gives way first.
  await page.setViewportSize({ width: 1280, height: 800 })
  await expect.poll(async () => (await row()).whole).toBe(true)
})
