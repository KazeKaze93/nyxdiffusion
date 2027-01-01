import fs from 'node:fs'

import { expect, test, type Page, type Route } from '@playwright/test'

import { current, goTo, makeSheet, notice, open, sheets } from './helpers'

// What goes wrong in the Catalog, the Merge station and the presets, and what is said of it.
const GB = 1024 ** 3
const release = (id: number, name: string, baseModel: string, published: string) => ({ id, name, baseModel, published, size: 200 * 1024 ** 2, file: `${name}.safetensors`, picture: '', level: 1, early: false })
const model = (file: string, id: number) => ({
  file, model: id, version: id * 10 + 1, name: 'v1', latest: id * 10 + 2, update: true, baseModel: 'Illustrious',
  about: { name: `Look ${file.replace('.safetensors', '')}`, type: 'LORA', versions: [release(id * 10 + 2, 'v2', 'Illustrious', '2026-11-02T00:00:00Z'), release(id * 10 + 1, 'v1', 'Illustrious', '2026-01-02T00:00:00Z')] },
})
const JOB = { id: 'd1', state: 'running', error: '', version: 12, model: 1, name: 'Look', file: 'v2.safetensors', kind: 'loras', folder: 'loras', size: 1000, done: 250, path: '' }

/** The Catalog with nothing behind it: Civitai and Hugging Face are never reached. */
async function catalog(page: Page) {
  await page.route('**/nyxdiffusion/civitai/search?*', (route: Route) => route.fulfill({ json: { items: [], next: null } }))
  await page.route('**/nyxdiffusion/civitai/key', (route: Route) => route.fulfill({ json: { set: false, from: '', end: '' } }))
  await page.route('**/nyxdiffusion/civitai/enums', (route: Route) => route.fulfill({ json: { types: ['LORA'], bases: ['Illustrious'] } }))
  await page.route('**/nyxdiffusion/hf/filters', (route: Route) => route.fulfill({ json: { purposes: [], libraries: [], licenses: [] } }))
  await page.route('**/nyxdiffusion/hf/key', (route: Route) => route.fulfill({ json: { set: false, from: '', end: '' } }))
}
async function updates(page: Page, models: object[], jobs: object[] = [], bin?: boolean) {
  await catalog(page)
  await page.route('**/nyxdiffusion/civitai/installed', (route: Route) => {
    const kind = (route.request().postDataJSON() as { kind: string }).kind
    return route.fulfill({ json: { kind, models: kind === 'loras' ? models : [], bin } })
  })
  await page.route('**/nyxdiffusion/civitai/downloads', (route: Route) => route.fulfill({ json: { jobs } }))
  await open(page)
  await goTo(page, 'Catalog')
  await page.getByRole('tab', { name: 'Updates' }).click()
  await page.getByRole('button', { name: 'Check for newer versions' }).click()
  return page.getByRole('list', { name: 'Your models with a newer version' }).getByRole('listitem')
}

test('[MODEL-025] updates of several: one that cannot be had does not keep the others from coming, and is named', async ({ page }) => {
  const sent: { version: number; replace?: { file: string } }[] = []
  await page.route('**/nyxdiffusion/civitai/download', (route: Route) => {
    const body = route.request().postDataJSON() as (typeof sent)[0]
    sent.push(body)
    return body.replace?.file === 'one.safetensors' ? route.fulfill({ status: 404, json: { error: 'There is no such model here.' } }) : route.fulfill({ json: JOB })
  })
  const rows = await updates(page, [model('one.safetensors', 1), model('two.safetensors', 2), model('three.safetensors', 3)])
  await expect(rows).toHaveCount(3)
  await page.getByRole('button', { name: 'Update 3…' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Update', exact: true }).click()
  await expect.poll(() => sent.map((one) => one.replace?.file)).toEqual(['one.safetensors', 'two.safetensors', 'three.safetensors'])
  await expect(page.getByRole('alert')).toContainText('one: There is no such model here.')
})

test('[MODEL-025] updates: two files of one model are each their own, and a download of one says nothing of the other', async ({ page }) => {
  const rows = await updates(page, [model('one.safetensors', 1), { ...model('copy.safetensors', 1) }], [{ ...JOB, replaces: { kind: 'loras', file: 'one.safetensors' } }])
  await expect(rows).toHaveCount(2)
  await expect(rows.filter({ hasText: 'Look one' })).toContainText('In the downloads')
  await expect(rows.filter({ hasText: 'Look copy' }).getByRole('button', { name: 'Replace' })).toBeVisible()
})

test('[MODEL-025] filling in goes on when the tab is left, is not started twice, says what was not read yet, and stops', async ({ page }) => {
  let asked = 0
  const held: (() => void)[] = []
  await page.route('**/nyxdiffusion/civitai/fill', async (route: Route) => {
    asked += 1
    await new Promise<void>((go) => held.push(go))
    return route.fulfill({ json: { filled: [], unknown: 0, failed: [], reading: 2 } })
  })
  await updates(page, [])
  const part = page.getByRole('region', { name: 'Pictures and data of your models' })
  await part.getByRole('button', { name: 'Fill in from Civitai' }).click()
  await expect(part.getByRole('progressbar')).toBeVisible()
  await page.getByRole('tab', { name: 'Civitai' }).click()
  await page.getByRole('tab', { name: 'Updates' }).click()
  await expect(part.getByRole('progressbar')).toBeVisible()
  await expect(part.getByRole('button', { name: 'Fill in from Civitai' })).toHaveCount(0)
  expect(asked).toBe(1)
  await part.getByRole('button', { name: 'Stop' }).click()
  while (await part.getByRole('progressbar').count()) {
    held.splice(0).forEach((go) => go())
    await page.waitForTimeout(50)
  }
  await expect(part.getByRole('status')).toContainText('model files are still being checked for hashes')
  // The part under way is let finish; no other is asked for.
  expect(asked).toBe(1)
})

test('[MODEL-025] a download that failed is asked for again as it was: its file, its folder, what it replaces', async ({ page }) => {
  const sent: Record<string, unknown>[] = []
  await page.route('**/nyxdiffusion/civitai/download', (route: Route) => {
    sent.push(route.request().postDataJSON() as Record<string, unknown>)
    return route.fulfill({ json: JOB })
  })
  await updates(page, [], [{ ...JOB, state: 'failed', error: 'x', again: { file: 5, folder: 'style/new' } }])
  await page.getByRole('tab', { name: /^Downloads/ }).click()
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect.poll(() => sent).toEqual([{ version: 12, file: 5, folder: 'style/new' }])
})

test('[MODEL-052] a file of a recipe that failed is asked for again by its sha256, not as the main file', async ({ page }) => {
  const sent: Record<string, unknown>[] = []
  await page.route('**/nyxdiffusion/civitai/download', (route: Route) => {
    sent.push(route.request().postDataJSON() as Record<string, unknown>)
    return route.fulfill({ json: JOB })
  })
  await updates(page, [], [{ ...JOB, state: 'failed', error: 'x', kind: 'vae', sha256: 'ab'.repeat(32), again: { file: 3, folder: '' } }])
  await page.getByRole('tab', { name: /^Downloads/ }).click()
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect.poll(() => sent).toEqual([{ version: 12, file: 3, folder: '', sha256: 'ab'.repeat(32) }])
})

test('[MODEL-055] a VAE and an upscaler that came are in the lists at once, with the values of a new checkpoint', async ({ page }) => {
  await catalog(page)
  let state = 'running'
  await page.route('**/nyxdiffusion/civitai/downloads', (route: Route) => route.fulfill({ json: { jobs: [{ ...JOB, kind: 'vae', state }] } }))
  await page.route('**/nyxdiffusion/options', async (route: Route) => {
    const answer = await route.fetch()
    const options = await answer.json()
    return route.fulfill({ response: answer, json: state === 'done' ? { ...options, vaes: [...options.vaes, 'just-came.safetensors'], upscalers: [...options.upscalers, 'JustCame_x4'] } : options })
  })
  await open(page)
  await expect(page.getByRole('button', { name: /^Downloads: / })).toBeVisible()
  state = 'done'
  await expect(page.getByRole('button', { name: 'Downloads', exact: true })).toBeVisible()
  await goTo(page, 'Generate')
  await page.getByRole('button', { name: /^Generation settings: / }).first().click()
  const form = page.getByRole('region', { name: 'Generation settings' })
  // The first VAE here: the field itself was not shown before it.
  await form.getByLabel('VAE', { exact: true }).click()
  await expect(page.getByRole('option', { name: /just-came/ })).toBeVisible()
})

test('[MODEL-053] where there is no bin the old file is not promised to it, and one that stayed is named', async ({ page }) => {
  await page.route('**/nyxdiffusion/civitai/download', (route: Route) => route.fulfill({ json: JOB }))
  const rows = await updates(page, [model('one.safetensors', 1), model('two.safetensors', 2)], [{ ...JOB, version: 999, state: 'done', path: 'D:/m/v2.safetensors', stayed: 'D:/m/one (old).safetensors' }], false)
  await expect(rows.first().getByRole('button', { name: 'Replace' })).toHaveAttribute('title', 'The old file stays: there is no bin here')
  await rows.first().getByRole('button', { name: 'Choose' }).click()
  await expect(page.getByRole('dialog')).toContainText('There is no bin here, so the old file stays too.')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Update 2…' }).click()
  await expect(page.getByRole('dialog')).toContainText('There is no bin here, so the old files stay too.')
  await expect(page.getByRole('dialog')).not.toContainText('goes to the bin')
  await page.keyboard.press('Escape')
  await page.getByRole('tab', { name: /^Downloads/ }).click()
  await expect(page.getByRole('list', { name: 'Downloads' })).toContainText('The old version stays, no bin takes it here: D:/m/one (old).safetensors')
})

test('[MODEL-025] Hugging Face: what a model lacks comes by itself when the model is here; a file on its way is not asked for twice', async ({ page }) => {
  await catalog(page)
  const file = (path: string, size: number, kind: string, here = '') => ({ path, size: size * GB, sha256: '', kind, split: false, ...(here && { here }) })
  const base = { rev: 'a'.repeat(40), gated: false, pipeline: 'text-to-image', tags: [], license: 'mit', downloads: 9, likes: 1, token: false, memory: 12 * GB }
  let jobs: object[] = []
  let reads = 0
  await page.route('**/nyxdiffusion/civitai/downloads', (route: Route) => route.fulfill({ json: { jobs } }))
  await page.route('**/nyxdiffusion/hf/search?*', (route: Route) => route.fulfill({ json: { models: [{ id: 'maker/fits', downloads: 1, likes: 1, pipeline: 'text-to-image', tags: [], gated: false, updated: '' }], next: null } }))
  await page.route('**/nyxdiffusion/hf/model?*', (route: Route) => {
    reads += 1
    return route.fulfill({ json: { id: 'maker/fits', ...base, files: [file('diffusion_models/fits.safetensors', 6, 'diffusion_models', 'D:/m/fits.safetensors'), file('text_encoders/words.safetensors', 4, 'text_encoders'), file('text_encoders/more.safetensors', 2, 'text_encoders'), file('vae/ae.safetensors', 0.3, 'vae')] } })
  })
  const taken: string[] = []
  await page.route('**/nyxdiffusion/hf/download', (route: Route) => {
    const path = (route.request().postDataJSON() as { path: string }).path
    taken.push(path)
    return path.includes('words') ? route.fulfill({ status: 400, json: { error: 'The folder has words.safetensors already; NyxDiffusion does not write over a file.' } }) : route.fulfill({ json: { ...JOB, source: 'huggingface' } })
  })
  jobs = [{ ...JOB, id: 'h1', source: 'huggingface', model: 'maker/fits', remote: 'text_encoders/more.safetensors' }]
  await open(page)
  await goTo(page, 'Catalog')
  await page.getByRole('tab', { name: 'Hugging Face' }).click()
  await page.getByRole('option', { name: 'fits' }).click()
  const beside = page.getByRole('complementary', { name: 'The model on Hugging Face' }).getByRole('region', { name: 'It also needs' })
  await beside.getByRole('button', { name: 'Download what is missing' }).click()
  // One refused, and the other still comes.
  await expect.poll(() => [...taken].sort()).toEqual(['text_encoders/words.safetensors', 'vae/ae.safetensors'])
  await expect(beside.getByRole('alert')).toContainText('The folder has words.safetensors already')
  expect(reads).toBeGreaterThan(0)
})

test('[MODEL-109] Hugging Face: of one VAE under two names only the fuller one comes with the model', async ({ page }) => {
  await catalog(page)
  const file = (path: string, size: number, kind: string, sha256: string) => ({ path, size: size * GB, sha256, kind, split: false })
  await page.route('**/nyxdiffusion/civitai/downloads', (route: Route) => route.fulfill({ json: { jobs: [] } }))
  await page.route('**/nyxdiffusion/hf/search?*', (route: Route) => route.fulfill({ json: { models: [{ id: 'maker/SeedVR2', downloads: 1, likes: 1, pipeline: '', tags: [], gated: false, updated: '' }], next: null } }))
  // As Comfy-Org/SeedVR2 has them; another VAE that is no copy stays taken.
  await page.route('**/nyxdiffusion/hf/model?*', (route: Route) => route.fulfill({ json: {
    id: 'maker/SeedVR2', rev: 'a'.repeat(40), gated: false, pipeline: '', tags: [], license: '', downloads: 9, likes: 1, token: false, memory: 16 * GB,
    files: [file('diffusion_models/seedvr2_3b_fp16.safetensors', 6, 'diffusion_models', '1'), file('vae/ema_vae_fp16.safetensors', 0.47, 'vae', '2'), file('vae/seedvr2_ema_vae_fp16.safetensors', 0.47, 'vae', '2'), file('vae/sound_vae.safetensors', 0.2, 'vae', '3')],
  } }))
  const taken: string[] = []
  await page.route('**/nyxdiffusion/hf/download', (route: Route) => {
    taken.push((route.request().postDataJSON() as { path: string }).path)
    return route.fulfill({ json: { ...JOB, source: 'huggingface' } })
  })
  await open(page)
  await goTo(page, 'Catalog')
  await page.getByRole('tab', { name: 'Hugging Face' }).click()
  await page.getByRole('option', { name: 'SeedVR2' }).click()
  const side = page.getByRole('complementary', { name: 'The model on Hugging Face' })
  const row = side.getByRole('region', { name: 'It also needs' }).getByRole('listitem')
  await expect(row).toHaveCount(3)
  await expect(row.filter({ hasText: /VAE.*[^_]ema_vae/ }).filter({ hasNotText: 'seedvr2_ema' }).getByRole('switch')).not.toBeChecked()
  await expect(row.filter({ hasText: 'seedvr2_ema_vae' }).getByRole('switch')).toBeChecked()
  await side.getByRole('region', { name: 'Model files' }).getByRole('button', { name: 'Download' }).first().click()
  await expect.poll(() => [...taken].sort()).toEqual(['diffusion_models/seedvr2_3b_fp16.safetensors', 'vae/seedvr2_ema_vae_fp16.safetensors', 'vae/sound_vae.safetensors'])
})

/** A text of the page in Russian. */
const texts = (JSON.parse(fs.readFileSync('../nyxdiffusion/locales/ru.json', 'utf8')) as { strings: Record<string, string> }).strings
const ru = (english: string) => {
  if (!texts[english]) throw new Error(`no such text: ${english}`)
  return texts[english]
}

test('[UI-057] in another language a draft that has changed is looked at again, and the way to the key is offered', async ({ page, request }) => {
  await makeSheet(request, 'two lighthouses', 1)
  const [sheet] = await sheets(request)
  await request.post('/nyxdiffusion/mark', { data: { id: sheet.pictures[0].id, picked: true } })
  await catalog(page)
  let refusal = 'The draft is not the one shown: look at it again before sending.'
  let looks = 0
  await page.route('**/nyxdiffusion/civitai/post/preview', (route: Route) => ((looks += 1), route.continue()))
  await page.route('**/nyxdiffusion/civitai/post', (route: Route) => route.fulfill({ status: 400, json: { error: refusal } }))
  await page.addInitScript("localStorage.setItem('nyxdiffusion.language', 'ru')")
  await page.goto('/')
  await page.locator('footer').getByRole('button', { name: ru('With these') }).click()
  await page.getByRole('menuitem', { name: ru('Post a draft to Civitai…') }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('checkbox').first().click()
  await dialog.getByRole('button', { name: ru('See exactly what will be sent') }).click()
  await dialog.getByRole('button', { name: ru('Upload draft to Civitai') }).click()
  await expect(dialog.getByRole('alert')).toContainText(ru(refusal))
  await expect(dialog.getByRole('button', { name: ru('Set the key') })).toHaveCount(0)
  expect(looks).toBe(2)
  refusal = 'Posting to Civitai needs an API key.'
  await dialog.getByRole('button', { name: ru('Upload draft to Civitai') }).click()
  await dialog.getByRole('button', { name: ru('Set the key') }).click()
  await expect(page.getByRole('dialog', { name: ru('Civitai key') })).toBeVisible()
})

test('[UI-057] in another language a search that wants a key offers the way to it', async ({ page }) => {
  await catalog(page)
  await page.route('**/nyxdiffusion/civitai/search?*', (route: Route) => route.fulfill({ status: 502, json: { error: 'Civitai asks for an API key for this.' } }))
  await page.addInitScript("localStorage.setItem('nyxdiffusion.language', 'ru')")
  await page.goto('/')
  await page.getByRole('button', { name: 'Каталог', exact: true }).first().click()
  await expect(page.getByText('Для этого Civitai требует ключ API.')).toBeVisible()
  await expect(page.getByRole('button', { name: ru('Set the key') })).toBeVisible()
})

test('[UI-058] what the server alone says comes in the language chosen, a broken download with both its sentences', async ({ page }) => {
  await catalog(page)
  const jobs = [
    { ...JOB, state: 'failed', error: 'Civitai cannot be reached: timed out. The downloaded part is kept: try again to resume.' },
    // Another file: of one asked for twice only the last try is shown.
    { ...JOB, id: 'd2', version: 13, file: 'v3.safetensors', state: 'failed', error: 'The old version could not be removed, another program holds it: D:\\m\\a.safetensors.' },
  ]
  await page.route('**/nyxdiffusion/civitai/downloads', (route: Route) => route.fulfill({ json: { jobs } }))
  await page.addInitScript("localStorage.setItem('nyxdiffusion.language', 'ru')")
  await page.goto('/')
  await page.getByRole('button', { name: 'Каталог', exact: true }).first().click()
  await page.getByRole('tab', { name: ru('Downloads') }).click()
  await expect(page.locator('body')).toContainText('Скачанное сохранено: повторите попытку, чтобы продолжить.')
  await expect(page.locator('body')).toContainText('Старую версию не удалось убрать, её держит другая программа: D:\\m\\a.safetensors.')
})

test('[UI-057] presets: a name that is taken is said, one with a style whose pack is away comes back by Undo', async ({ page, request }) => {
  const style = ((await (await request.get('/nyxdiffusion/cards/find?q=&offset=0')).json()) as { cards: { source: string; name: string }[] }).cards[0]
  const cards = [{ source: style.source, name: style.name }]
  for (const name of ['First', 'Second']) expect((await request.post('/nyxdiffusion/cards/presets/save', { data: { name, note: '', cards, replace: true } })).ok()).toBe(true)
  const gone = { cards: [...cards, { source: 'away.csv', name: 'Away' }], note: '', replace: true, back: true }
  expect((await request.post('/nyxdiffusion/cards/presets/save', { data: { ...gone, name: 'Second' } })).ok()).toBe(true)
  await open(page)
  await goTo(page, 'Generate')
  await page.getByRole('navigation', { name: 'Style packs' }).getByRole('button', { name: /^Presets \d+$/ }).click()
  const preset = (name: string) => page.locator(`[data-preset="${name}"]`)
  await preset('First').getByRole('button', { name: 'More for First' }).click()
  await page.getByRole('menuitem', { name: 'Rename…' }).click()
  await page.getByLabel('New name of First').fill('SECOND')
  await page.getByRole('button', { name: 'Rename', exact: true }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'There is a preset called SECOND already.' })).toBeVisible()
  await page.getByLabel('New name of First').press('Escape')
  await expect(preset('First')).toBeVisible()

  await expect(preset('Second')).toContainText('1 of 2 not found in the packs')
  await preset('Second').getByRole('button', { name: 'More for Second' }).click()
  await page.getByRole('menuitem', { name: 'Delete' }).click()
  await expect(preset('Second')).toHaveCount(0)
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await expect(preset('Second')).toContainText('1 of 2 not found in the packs')
  for (const name of ['First', 'Second']) await request.post('/nyxdiffusion/cards/presets/delete', { data: { name } })
})

test('[UI-057] merge: a third checkpoint chosen for a difference hides nothing in a weighted sum, and is let go of when it is taken', async ({ page }) => {
  await page.route('**/nyxdiffusion/options', async (route: Route) => {
    const answer = await (await route.fetch()).json()
    return route.fulfill({ json: { ...answer, models: ['one.safetensors', 'two.safetensors', 'three.safetensors'], modelDefaults: {}, merge: { can: true, ranks: [4, 256], rank: 32, loraWeights: [-2, 2], mostLoras: 8, folder: 'NyxDiffusion' } } })
  })
  await page.route('**/nyxdiffusion/merge/blocks?*', (route: Route) => route.fulfill({ json: { blocks: [] } }))
  await page.route('**/nyxdiffusion/merge/about', (route: Route) => route.fulfill({ status: 500, json: { error: 'x' } }))
  const saved: Record<string, unknown>[] = []
  await page.route('**/nyxdiffusion/merge/save', (route: Route) => {
    saved.push(route.request().postDataJSON() as Record<string, unknown>)
    return route.fulfill({ status: 400, json: { error: 'The checkpoint one.safetensors is not here.' } })
  })
  await open(page)
  await goTo(page, 'Merge')
  const pick = async (label: string, name: string) => {
    await page.getByRole('button', { name: new RegExp(`^${label}: `) }).click()
    await page.getByRole('list', { name: label, exact: true }).getByRole('button', { name, exact: true }).click()
  }
  const form = page.getByRole('region', { name: 'Save the model' })
  await pick('A', 'one.safetensors')
  await pick('B', 'two.safetensors')
  await form.getByRole('button', { name: /^Method/ }).click()
  await form.getByRole('radio', { name: 'Add difference' }).click()
  await pick('C: what B was trained from', 'three.safetensors')
  await form.getByRole('radio', { name: 'Weighted sum' }).click()
  await pick('B', 'three.safetensors')
  // Nothing known of the files does not keep the merge from being asked for; the refusal is said.
  await form.getByRole('button', { name: 'Save the checkpoint' }).click()
  await expect(page.getByRole('alert')).toContainText('The checkpoint one.safetensors is not here.')
  expect(saved[0]).toMatchObject({ merge: { a: 'one.safetensors', b: 'three.safetensors' } })
  await form.getByRole('radio', { name: 'Add difference' }).click()
  await expect(page.getByRole('button', { name: /^C: what B was trained from: / })).toHaveAccessibleName(/Choose…$/)
  await expect(form.getByRole('button', { name: 'Save the checkpoint' })).toBeDisabled()
})

test('[UI-057] parts that show nothing new are not asked for without end; a press goes on, and another search begins afresh', async ({ page }) => {
  await catalog(page)
  const item = (id: number) => ({ id, name: `Look ${id}`, type: 'LORA', kind: 'loras', nsfw: false, creator: 'maker', tags: [], baseModel: 'Illustrious', picture: '', stats: {}, latest: id })
  const asked: string[] = []
  // The search may begin once more as the page learns which base models fit: each is counted by itself.
  const each = new Map<string, number>()
  await page.route('**/nyxdiffusion/civitai/search?*', (route: Route) => {
    const given = new URL(route.request().url()).searchParams
    const [words, cursor] = [given.get('query') ?? '', Number(given.get('cursor') ?? 0)]
    asked.push(`${words}:${cursor}`)
    given.delete('cursor')
    each.set(String(given), (each.get(String(given)) ?? 0) + 1)
    // The first search gives the same model over and over; the other one a new one each time, to its end.
    return route.fulfill({ json: words ? { items: [item(100 + cursor)], next: cursor < 5 ? String(cursor + 1) : null } : { items: [item(1)], next: String(cursor + 1) } })
  })
  await open(page)
  await goTo(page, 'Catalog')
  await page.getByRole('tab', { name: 'Civitai' }).click()
  const press = page.locator('[data-more]').getByRole('button', { name: 'Show more' })
  await expect(press).toBeVisible()
  const before = asked.length
  await page.waitForTimeout(500)
  expect(asked.length).toBe(before)
  expect(Math.max(...each.values())).toBeLessThanOrEqual(4)
  await press.click()
  await expect.poll(() => asked.length).toBeGreaterThan(before)
  await expect(press).toBeVisible()
  await page.getByRole('searchbox', { name: 'Search Civitai' }).fill('other')
  await expect(page.locator('[data-item]')).toHaveCount(6)
  await expect(page.locator('[data-more]')).toHaveCount(0)
})

for (const place of ['Civitai', 'Hugging Face'] as const) {
  test(`[UI-086] a new search is never asked for with the place in the list of the one before: ${place}`, async ({ page }) => {
    await catalog(page)
    // The end of the list is told of at once, before the page has drawn that a new search is on its way.
    await page.addInitScript(() => {
      const Real = window.IntersectionObserver
      window.IntersectionObserver = class extends Real {
        said: IntersectionObserverCallback
        constructor(said: IntersectionObserverCallback, options?: IntersectionObserverInit) {
          super(said, options)
          this.said = said
        }
        observe(target: Element) {
          super.observe(target)
          if (target.hasAttribute('data-more')) this.said([{ isIntersecting: true, target } as IntersectionObserverEntry], this)
        }
      }
    })
    const asked: string[] = []
    await page.route(/\/nyxdiffusion\/(civitai|hf)\/search\?/, (route: Route) => {
      const civitai = route.request().url().includes('/civitai/')
      const given = new URL(route.request().url()).searchParams
      const [words, cursor] = [given.get('query') ?? given.get('q') ?? '', Number(given.get('cursor') ?? 0)]
      if (civitai === (place === 'Civitai')) asked.push(`${words}:${cursor}`)
      // The first search gives the same model over and over and waits for a press.
      const id = words ? 100 + cursor : 1
      const next = !words || cursor < 2 ? String(cursor + 1) : null
      return route.fulfill({
        json: civitai
          ? { items: [{ id, name: `Look ${id}`, type: 'LORA', kind: 'loras', nsfw: false, creator: 'maker', tags: [], baseModel: 'Illustrious', picture: '', stats: {}, latest: id }], next }
          : { models: [{ id: `maker/look-${id}`, downloads: 1, likes: 1, pipeline: 'text-to-image', tags: [], gated: false, updated: '' }], next },
      })
    })
    await open(page)
    await goTo(page, 'Catalog')
    await page.getByRole('tab', { name: place }).click()
    await expect(page.locator('[data-more]:visible').getByRole('button', { name: 'Show more' })).toBeVisible()
    await page.getByRole('searchbox', { name: `Search ${place}` }).fill('other')
    await expect.poll(() => asked.filter((one) => one.startsWith('other')).length).toBeGreaterThanOrEqual(3)
    expect(asked.filter((one) => one.startsWith('other'))).toEqual(['other:0', 'other:1', 'other:2'])
    await expect(page.locator('[data-more]:visible')).toHaveCount(0) // the other tab keeps its own
  })
}

test('sound settings that were kept badly are the usual ones where they are bad, and nothing plays by itself', async ({ page }) => {
  await page.route('**/nyxdiffusion/page-settings', (route: Route) => route.fulfill({ status: 404 }))
  for (const [kept, on, volume] of [['{not json', false, 50], ['[]', false, 50], ['{"on":"yes","volume":"loud","off":5}', false, 50], ['{"on":true,"volume":7,"off":["nothing","done"]}', true, 100], ['{"on":true,"volume":-1}', true, 0]] as const) {
    await page.goto('/')
    await page.evaluate((text) => localStorage.setItem('nyxdiffusion.sounds', text), kept)
    await page.reload()
    await expect(current(page)).toBeVisible()
    const play = page.getByRole('switch', { name: 'Play sounds' })
    if (!(await page.getByRole('navigation', { name: 'Settings' }).isVisible())) await page.getByRole('button', { name: 'Settings', exact: true }).click()
    await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Sounds' }).click()
    await expect(play, kept).toBeChecked({ checked: on })
    await expect(page.getByText(`${volume}%`, { exact: true }), kept).toBeVisible()
  }
})
