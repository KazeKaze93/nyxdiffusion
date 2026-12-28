import { expect, test, type Page } from '@playwright/test'

import { goTo, open } from './helpers'

/* Krea 2: what it follows a reference by is a set of its own, offered where the references are.
 * The fake engine has no such model: its family, the sets and what they can do are given here. */

test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

const MB = 1024 ** 2
const set = (id: string, name: string, size: number) => ({
  id, name, license: 'Apache-2.0', size, missing: size, ready: false,
  files: [{ name: `${id}.safetensors`, folder: 'loras', size, here: false, path: '', page: 'https://huggingface.co/a/b' }],
})

async function play(page: Page) {
  const state = { kits: [set('krea-look', 'Krea 2 Identity Edit', 457 * MB), set('krea-pose', 'Krea 2 OpenPose', 229 * MB)], ways: [] as { kind: string; with: string }[], jobs: [] as unknown[] }
  await page.route('**/nyxdiffusion/options', async (route) => {
    const answer = await route.fetch()
    const options = await answer.json()
    options.modelDefaults = { ...options.modelDefaults, [options.model]: { ...options.modelDefaults?.[options.model], family: 'krea2' } }
    await route.fulfill({ response: answer, json: options })
  })
  await page.route('**/nyxdiffusion/kits', (route) => route.fulfill({ json: { kits: state.kits } }))
  await page.route('**/nyxdiffusion/civitai/downloads', (route) => route.fulfill({ json: { jobs: state.jobs } }))
  await page.route('**/nyxdiffusion/kits/install', (route) => {
    const { id } = route.request().postDataJSON() as { id: string }
    const kit = state.kits.find((one) => one.id === id)!
    state.jobs = [{ id: 'one', state: 'running', error: '', version: null, model: 'a/b', name: kit.name, file: kit.files[0].name, kind: 'kit', kit: id, folder: 'loras', size: kit.size, done: 0, path: '', source: 'huggingface', remote: kit.files[0].name }]
    return route.fulfill({ json: { jobs: state.jobs } })
  })
  await page.route(/\/nyxdiffusion\/references(\?|$)/, async (route) => {
    const answer = await route.fetch()
    await route.fulfill({ response: answer, json: { ...(await answer.json()), ways: state.ways } })
  })
  return state
}

test('[MODEL-036] Krea 2 offers the models it follows a reference by, and follows one as soon as it has come', async ({ page }) => {
  const state = await play(page)
  await open(page)
  await goTo(page, 'Generate')
  await page.getByRole('navigation', { name: 'Style packs' }).getByRole('button', { name: /^Reference images/ }).click()
  const said = page.getByText('Krea 2 follows a reference image by a small model of its own.')
  await expect(said).toBeVisible()
  await expect(page.getByText('not with Krea 2')).toBeVisible() // ControlNet: the family by its name, not by its key
  await expect(page.getByRole('button', { name: /Krea 2: follow a person/ })).toContainText('457 MB')
  await page.getByRole('button', { name: /Krea 2: follow a pose/ }).click()
  await page.locator('[data-kit="krea-pose"]').getByRole('button', { name: /^Download/ }).click()
  await expect(page.locator('[data-kit="krea-pose"]').getByRole('progressbar')).toBeVisible()

  // It came: its offer goes, and the pose can be followed with no other step.
  Object.assign(state.kits[1], { missing: 0, ready: true })
  state.ways = [{ kind: 'pose', with: 'DWPose with krea-pose' }]
  state.jobs = state.jobs.map((job) => ({ ...(job as object), state: 'done' }))
  await expect(page.locator('[data-kit="krea-pose"]')).toHaveCount(0)
  await expect(said).toHaveCount(0)
  await expect(page.getByRole('button', { name: /Krea 2: follow a person/ })).toBeVisible()
})
