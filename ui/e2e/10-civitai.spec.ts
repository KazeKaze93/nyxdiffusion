import { expect, test, type Page, type Route } from '@playwright/test'

import { choose, goTo, makeSheet, notice, open, results, sheets } from './helpers'

// The Civitai station and a draft post. Civitai itself is never reached: the
// station's routes are answered here; the draft's preview and its refusal are the server's own.
test.describe.configure({ mode: 'serial' })

const ITEM = {
  id: 7,
  name: 'Watercolor Look',
  type: 'LORA',
  kind: 'loras',
  nsfw: false,
  creator: 'maker',
  tags: ['style'],
  baseModel: 'Illustrious',
  picture: '',
  stats: { downloadCount: 41200, thumbsUpCount: 3100 },
  latest: 12,
}
const MODEL = {
  ...ITEM,
  description: 'A soft look.',
  versions: [
    {
      id: 12,
      model: 7,
      name: 'v2',
      baseModel: 'Illustrious',
      triggers: ['look style'],
      description: '',
      kind: 'loras',
      modelName: 'Watercolor Look',
      modelDescription: '',
      files: [{ id: 120, name: 'Watercolor Look v2.safetensors', size: 228589568, type: 'Model', format: 'SafeTensor', sha256: 'ab'.repeat(32), primary: true, url: '', safe: true }],
      pictures: [
        {
          url: '',
          width: 832,
          height: 1216,
          nsfwLevel: 1,
          settings: { prompt: 'a lighthouse at dusk', negative: 'blurry', steps: 28, cfg: 5, sampler: 'Euler a', scheduler: 'Karras', width: 832, height: 1216, seed: 1180244 },
        },
      ],
    },
  ],
}

const JOB = { id: 'd1', state: 'running', error: '', version: 12, model: 7, name: 'Watercolor Look', file: 'look.safetensors', kind: 'loras', folder: 'loras', size: 1000, done: 250, path: '' }

/** Answer the station's calls to Civitai; the asked search queries are kept in `asked`. */
async function civitai(page: Page, asked: URLSearchParams[]) {
  await page.route('**/nyxdiffusion/civitai/search?*', (route: Route) => {
    asked.push(new URL(route.request().url()).searchParams)
    return route.fulfill({ json: { items: [ITEM], next: null } })
  })
  await page.route('**/nyxdiffusion/civitai/model?*', (route: Route) => route.fulfill({ json: MODEL }))
  await page.route('**/nyxdiffusion/civitai/key', (route: Route) =>
    route.request().method() === 'GET' ? route.fulfill({ json: { set: false, from: '', end: '' } }) : route.fallback(),
  )
  await page.route('**/nyxdiffusion/civitai/enums', (route: Route) =>
    route.fulfill({ json: { types: ['Checkpoint', 'LORA', 'LoCon', 'DoRA', 'TextualInversion', 'Workflows'], bases: ['Illustrious', 'NoobAI', 'SDXL 1.0', 'Pony', 'Flux.1 D'] } }),
  )
  await page.route('**/nyxdiffusion/hf/filters', (route: Route) => route.fulfill({ json: { purposes: [], libraries: [], licenses: [] } }))
  await page.route('**/nyxdiffusion/hf/key', (route: Route) =>
    route.request().method() === 'GET' ? route.fulfill({ json: { set: false, from: '', end: '' } }) : route.fallback(),
  )
}

test('criterion 1: Civitai in the top bar; LoRAs on; the filters go to the search; tiles and the model page', async ({ page }) => {
  const asked: URLSearchParams[] = []
  await civitai(page, asked)
  await open(page)
  const sides = await page.getByRole('navigation', { name: 'Stations' }).getByRole('button', { name: /^(Recipes|Statistics|Catalog)/ }).allInnerTexts()
  expect(sides.map((text) => text.trim())).toEqual(['Recipes', 'Statistics', 'Catalog'])
  await goTo(page, 'Catalog')
  // [CAT-001] The filters stand in a row over the results; one of several values says them on its button.
  const kind = page.getByRole('search', { name: 'Search Civitai' }).getByRole('button', { name: /^Type: / })
  await expect(kind).toHaveAccessibleName('Type: LoRA, LoCon, DoRA')
  await kind.click()
  await page.getByRole('group', { name: 'Run in the program' }).getByRole('button', { name: 'Embedding' }).click()
  await expect(kind).toHaveAccessibleName('Type: LoRA, LoCon, DoRA, Embedding')
  await expect.poll(() => asked[asked.length - 1].get('types')).toBe('LORA,LoCon,DoRA,TextualInversion')
  // [MODEL-022] All of Civitai's types are here, those that do not run in a group of their own.
  await expect(page.getByRole('group', { name: 'Only downloaded' }).getByRole('button', { name: 'Workflows' })).toBeVisible()
  await page.getByRole('group', { name: 'Run in the program' }).getByRole('button', { name: 'Embedding' }).click()
  await page.keyboard.press('Escape')
  await expect(kind).toHaveAccessibleName('Type: LoRA, LoCon, DoRA')
  await expect(page.getByRole('option', { name: 'Watercolor Look' })).toBeVisible()
  const first = asked[asked.length - 1]
  expect([first.get('types'), first.get('nsfw'), first.get('sort'), first.get('period')]).toEqual(['LORA,LoCon,DoRA', 'false', 'Highest Rated', 'AllTime'])

  // Adult models on: nsfw=true goes along, and the button of the folded filters says it.
  const folded = page.getByRole('search', { name: 'Search Civitai' }).getByRole('button', { name: /^More: / })
  await folded.click()
  await page.getByRole('switch', { name: 'Adult models' }).click()
  await expect.poll(() => asked[asked.length - 1].get('nsfw')).toBe('true')
  await expect(folded).toHaveAccessibleName('More: adult models too')
  await page.getByRole('switch', { name: 'Adult models' }).click()
  await page.keyboard.press('Escape')

  // Typed words search after a pause.
  await page.getByRole('searchbox', { name: 'Search Civitai' }).fill('watercolor')
  await expect.poll(() => asked[asked.length - 1].get('query')).toBe('watercolor')
  await expect(page.getByText('1 shown · that is all')).toBeVisible()

  // The model page: version, examples, the settings box.
  await page.getByRole('option', { name: 'Watercolor Look' }).click()
  const side = page.getByRole('complementary', { name: 'The model on Civitai' })
  await expect(side.getByRole('heading', { name: 'Watercolor Look' })).toBeVisible()
  await expect(side.getByRole('link', { name: 'On Civitai' })).toHaveAttribute('href', 'https://civitai.com/models/7?modelVersionId=12')
  await expect(side).toContainText('Euler a, Karras')
  await expect(side).toContainText('832 × 1216')
  await expect(side.getByRole('button', { name: 'Download' })).toBeVisible()
})

test('[NET-011] tiles and examples load a small copy from Civitai, a video a still frame, never the original', async ({ page }) => {
  const base = 'https://image.civitai.com/key/0a1b'
  // By way of the app's server, which knows the proxy that was set.
  const by = (url: string) => `/nyxdiffusion/outside?url=${encodeURIComponent(url)}`
  const asked: URLSearchParams[] = []
  await civitai(page, asked)
  await page.route('**/nyxdiffusion/civitai/search?*', (route: Route) =>
    route.fulfill({ json: { items: [{ ...ITEM, picture: `${base}/original=true/1.jpeg` }, { ...ITEM, id: 8, name: 'Moving Look', picture: `${base}/original=true/2.mp4` }], next: null } }),
  )
  const version = MODEL.versions[0]
  await page.route('**/nyxdiffusion/civitai/model?*', (route: Route) =>
    route.fulfill({ json: { ...MODEL, versions: [{ ...version, pictures: [{ ...version.pictures[0], url: `${base}/width=450/3.png` }, { ...version.pictures[0], url: `${base}/4.webm` }] }] } }),
  )
  const loaded: string[] = []
  // One white pixel for every picture asked of Civitai; nothing leaves the machine.
  const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64')
  await page.route('**/nyxdiffusion/outside?*', (route: Route) => {
    const url = new URL(route.request().url()).searchParams.get('url')!
    loaded.push(url)
    // A playing copy: the tile's keeps loading (it stays), the example's fails.
    if (url.includes('transcode=true,width=320')) return new Promise<void>(() => undefined)
    if (url.includes('transcode=true,width=256')) return route.abort()
    return route.fulfill({ contentType: 'image/png', body: pixel })
  })
  await open(page)
  await goTo(page, 'Catalog')
  await expect(page.getByRole('option', { name: 'Watercolor Look' }).locator('img')).toHaveAttribute('src', by(`${base}/width=320/1.jpeg`))
  await expect(page.getByRole('option', { name: 'Moving Look' }).locator('img')).toHaveAttribute('src', by(`${base}/anim=false,transcode=true,width=320/2.mp4`))
  await page.getByRole('option', { name: 'Watercolor Look' }).click()
  const side = page.getByRole('complementary', { name: 'The model on Civitai' })
  await expect(side.getByRole('button', { name: 'Example 1' }).locator('img')).toHaveAttribute('src', by(`${base}/width=256/3.png`))
  await expect(side.getByRole('button', { name: 'Example 2' }).locator('img')).toHaveAttribute('src', by(`${base}/anim=false,transcode=true,width=256/4.webm`))
  await expect.poll(() => loaded.length).toBeGreaterThanOrEqual(4)
  expect(loaded.filter((url) => url.includes('original=true'))).toEqual([])

  // A video plays under the mouse, a small copy, and is gone when the mouse leaves; a picture never plays.
  const moving = page.getByRole('option', { name: 'Moving Look' })
  await expect(moving.locator('video')).toHaveCount(0)
  await moving.locator('img').hover()
  await expect(moving.locator('video')).toHaveAttribute('src', by(`${base}/transcode=true,width=320/2.mp4`))
  await page.getByRole('searchbox', { name: 'Search Civitai' }).hover()
  await expect(moving.locator('video')).toHaveCount(0)
  await page.getByRole('option', { name: 'Watercolor Look' }).locator('img').hover()
  await page.waitForTimeout(400)
  await expect(page.locator('video')).toHaveCount(0)
  // A copy that fails to load leaves the still frame, and is not asked again at once.
  const example = side.getByRole('button', { name: 'Example 2' })
  await example.hover()
  const tries = () => loaded.filter((url) => url.endsWith('transcode=true,width=256/4.webm')).length
  await expect.poll(tries).toBeGreaterThan(0)
  await expect(example.locator('video')).toHaveCount(0)
  // The video element may ask once more by itself before it gives up.
  await page.waitForTimeout(500)
  const before = tries()
  await page.getByRole('searchbox', { name: 'Search Civitai' }).hover()
  await example.hover()
  await page.waitForTimeout(500)
  await expect(example.locator('video')).toHaveCount(0)
  expect(tries()).toBe(before)
})

test('[MODEL-052] the other files of a version say where they go, and the one pressed is asked for', async ({ page }) => {
  await civitai(page, [])
  const [version] = MODEL.versions
  const file = (id: number, name: string, type: string, kind: string) => ({ ...version.files[0], id, name, type, kind, primary: false, sha256: String(id).repeat(64).slice(0, 64) })
  const files = [{ ...version.files[0], kind: 'checkpoints' }, file(3, 'its.vae.safetensors', 'VAE', 'vae'), file(7, 'main.yaml', 'Config', 'other')]
  await page.route('**/nyxdiffusion/civitai/model?*', (route: Route) => route.fulfill({ json: { ...MODEL, versions: [{ ...version, kind: 'checkpoints', files }] } }))
  const sent: Record<string, unknown>[] = []
  await page.route('**/nyxdiffusion/civitai/download', (route: Route) => {
    sent.push(route.request().postDataJSON() as Record<string, unknown>)
    return route.fulfill({ json: JOB })
  })
  await open(page)
  await goTo(page, 'Catalog')
  await page.getByRole('listbox', { name: 'Models on Civitai' }).getByRole('option').first().click()
  const side = page.getByRole('complementary', { name: 'The model on Civitai' })
  await side.getByRole('button', { name: /^Other files/ }).click()
  await expect(side.getByText('to your Downloads folder')).toHaveCount(1)
  for (const at of [1, 2]) await side.getByRole('button', { name: 'Download', exact: true }).nth(at).click()
  await expect.poll(() => sent.map((one) => one.file)).toEqual([3, 7])
})

test('criterion 11: Use these settings fills Compose, takes cards out, and Undo puts it all back', async ({ page }) => {
  await civitai(page, [])
  await open(page)
  await goTo(page, 'Generate')
  const words = page.getByLabel('Prompt', { exact: true })
  await words.fill('my own words')
  await goTo(page, 'Catalog')
  await page.getByRole('option', { name: 'Watercolor Look' }).click()
  await page.getByRole('button', { name: 'Use these settings' }).click()
  await expect(page.locator('nav[aria-label="Stations"] [aria-current] > span:first-of-type')).toHaveText('Generate')
  await expect(notice(page)).toContainText('Copied from the example: prompt, negative prompt, 832 × 1216, 28 steps, CFG 5, Euler a, Karras, seed 1180244.')
  await expect(words).toHaveValue('a lighthouse at dusk')
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await expect(words).toHaveValue('my own words')
  await words.fill('')
})

test('criteria 12, 13, 15: the tray button, what will be sent, and a draft that is not the one shown', async ({ page, request }) => {
  // Two pictures in work.
  await makeSheet(request, 'two lighthouses', 2)
  const [sheet] = await sheets(request)
  for (const picture of sheet.pictures.slice(0, 2)) await request.post('/nyxdiffusion/mark', { data: { id: picture.id, picked: true } })
  await open(page)
  await results(page)
  const tray = page.locator('footer')
  // In the tray's menu "With these", which stands before Finish.
  const text = await tray.innerText()
  expect(text.indexOf('With these')).toBeLessThan(text.lastIndexOf('Hires fix'))
  await tray.getByRole('button', { name: 'With these' }).click()
  const post = page.getByRole('menu', { name: 'With these' }).getByRole('menuitem', { name: 'Post a draft to Civitai…' })
  await expect(post).toBeVisible()

  await post.click()
  const dialog = page.getByRole('dialog', { name: 'A draft post on Civitai' })
  await expect(dialog.getByRole('button', { name: 'See exactly what will be sent' })).toBeDisabled()
  const pictures = dialog.getByRole('group', { name: 'Tray pictures' }).getByRole('checkbox')
  await pictures.nth(0).click()
  await pictures.nth(1).click()
  await expect(dialog).toContainText('Tray pictures · 2 of 20 chosen')
  await dialog.getByLabel('Title').fill('Lighthouses')
  const tag = dialog.getByLabel('Add a tag')
  await tag.fill('sea')
  await tag.press('Enter')
  await tag.fill('dusk, sea, light')
  await expect(dialog).toContainText('Tags · 3 of 10')
  await expect(dialog.getByRole('switch', { name: 'Send the prompt each picture was made with' })).not.toBeChecked()
  await dialog.getByRole('button', { name: 'See exactly what will be sent' }).click()

  const look = page.getByRole('dialog', { name: 'What will be sent' })
  // The pictures are written anew for it, twice: that takes its time when the computer is busy.
  await expect(look).toContainText('not included', { timeout: 60_000 })
  await expect(look.getByRole('list', { name: 'The pictures that will be sent' }).getByRole('listitem')).toHaveCount(2)
  await expect(look).toContainText('2 pictures ·')

  // Criterion 15: the title changed on its way, so the token no longer fits.
  await page.route('**/nyxdiffusion/civitai/post', (route: Route) =>
    route.continue({ postData: JSON.stringify({ ...route.request().postDataJSON(), title: 'Another title' }) }),
  )
  await look.getByRole('button', { name: 'Upload draft to Civitai' }).click()
  await expect(look).toContainText('The draft is not the one shown: look at it again before sending.', { timeout: 60_000 })
  await expect(look.getByRole('button', { name: 'Upload draft to Civitai' })).toBeEnabled()
  // Refused for want of a key: its row opens at once, though the Catalog was not on the page.
  await page.unroute('**/nyxdiffusion/civitai/post')
  await page.route('**/nyxdiffusion/civitai/post', (route: Route) => route.fulfill({ status: 400, json: { error: 'Civitai needs an API key for this.' } }))
  await civitai(page, [])
  await look.getByRole('button', { name: 'Upload draft to Civitai' }).click()
  await look.getByRole('button', { name: 'Set the key' }).click()
  await expect(page.getByRole('tab', { name: 'Civitai' })).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('dialog', { name: 'Civitai key' }).getByLabel('API key', { exact: true })).toBeVisible()
  await page.keyboard.press('Escape')

  // Not on Fix.
  await goTo(page, 'Fix')
  await expect(page.locator('footer').getByRole('button', { name: 'With these' })).toHaveCount(0)
  await page.keyboard.press('Escape')
  for (const picture of sheet.pictures.slice(0, 2)) await request.post('/nyxdiffusion/mark', { data: { id: picture.id, picked: false } })
})

test('section 12: model files still being read for their hash are counted under Look for newer versions', async ({ page }) => {
  await civitai(page, [])
  let reading = { checkpoints: 1, loras: 2, embeddings: 0 } as Record<string, number>
  const kinds: string[] = []
  await page.route('**/nyxdiffusion/civitai/installed', (route: Route) => {
    const kind = (route.request().postDataJSON() as { kind: string }).kind
    kinds.push(kind)
    const answer: Record<string, unknown> = { kind, models: [] }
    if (reading[kind]) answer.reading = reading[kind]
    return route.fulfill({ json: answer })
  })
  await open(page)
  await goTo(page, 'Catalog')
  await page.getByRole('tab', { name: 'Updates' }).click()
  // Every kind chosen on the tab is asked; their counts add up.
  await page.getByRole('button', { name: 'Check for newer versions' }).click()
  const line = page.getByText(/model files are still being checked for hashes/)
  await expect(line).toBeVisible()
  const asked = [...new Set(kinds)]
  const expected = asked.reduce((sum, kind) => sum + (reading[kind] ?? 0), 0)
  expect(expected).toBeGreaterThan(0)
  await expect(line).toHaveText(`${expected} model files are still being checked for hashes. Try again shortly to include them.`)
  // Read by the next press: the line goes.
  reading = { checkpoints: 0, loras: 0, embeddings: 0 }
  await page.getByRole('button', { name: 'Check again' }).click()
  await expect(page.getByRole('button', { name: 'Check again' })).toBeEnabled()
  await expect(line).toHaveCount(0)
})

test('a language model on Hugging Face: said plainly, no place guessed for its files', async ({ page }) => {
  await civitai(page, [])
  await page.route('**/nyxdiffusion/hf/search?*', (route: Route) =>
    route.fulfill({ json: { models: [{ id: 'maker/chat', downloads: 9, likes: 1, pipeline: 'text-generation', tags: ['gguf'], gated: false, updated: '' }], next: null } }))
  await page.route('**/nyxdiffusion/hf/model?*', (route: Route) =>
    route.fulfill({
      json: {
        id: 'maker/chat', rev: 'a'.repeat(40), gated: false, pipeline: 'text-generation', language: true, tags: ['gguf'], license: 'mit', downloads: 9, likes: 1, token: false,
        files: [{ path: 'chat-Q4.gguf', size: 2048, sha256: '', kind: '', split: false }],
      },
    }))
  await open(page)
  await goTo(page, 'Catalog')
  await page.getByRole('tab', { name: 'Hugging Face' }).click()
  await page.getByRole('option', { name: 'chat', exact: true }).click()
  const side = page.getByRole('complementary', { name: 'The model on Hugging Face' })
  await expect(side.getByRole('note')).toContainText('This is a language model: it writes text, not pictures')
  await expect(side.getByRole('button', { name: 'Download' })).toBeDisabled()
})

test('section 3a: Hugging Face beside Civitai: its search, a model’s files, where each goes, a download', async ({ page }) => {
  await civitai(page, [])
  const searched: URLSearchParams[] = []
  const downloads: Record<string, unknown>[] = []
  await page.route('**/nyxdiffusion/hf/search?*', (route: Route) => {
    searched.push(new URL(route.request().url()).searchParams)
    return route.fulfill({
      json: {
        models: [{ id: 'maker/look', downloads: 41200, likes: 3100, pipeline: 'text-to-image', tags: ['lora'], gated: true, updated: '2026-12-01T10:00:00Z' }],
        next: null,
      },
    })
  })
  await page.route('**/nyxdiffusion/hf/model?*', (route: Route) =>
    route.fulfill({
      json: {
        id: 'maker/look', rev: 'a'.repeat(40), gated: true, pipeline: 'text-to-image', tags: ['lora'], license: 'openrail', downloads: 41200, likes: 3100, token: false,
        files: [
          { path: 'look.safetensors', size: 228589568, sha256: 'ab'.repeat(32), kind: 'loras', split: false },
          { path: 'model-00001-of-00002.safetensors', size: 5, sha256: '', kind: '', split: true },
          { path: 'weights.bin', size: 2048, sha256: '', kind: '', split: false },
        ],
      },
    }),
  )
  await page.route('**/nyxdiffusion/hf/key', (route: Route) => route.fulfill({ json: { set: false, from: '', end: '' } }))
  await page.route('**/nyxdiffusion/hf/download', (route: Route) => {
    downloads.push(route.request().postDataJSON() as Record<string, unknown>)
    return route.fulfill({ json: { id: 'h1', state: 'waiting', error: '', version: null, model: 'maker/look', name: 'maker/look', file: 'look.safetensors', kind: 'loras', folder: '', size: 228589568, done: 0, path: '', source: 'huggingface', remote: 'look.safetensors' } })
  })
  await open(page)
  await goTo(page, 'Catalog')
  await page.getByRole('tab', { name: 'Hugging Face' }).click()
  const tile = page.getByRole('listbox', { name: 'Models on Hugging Face' }).getByRole('option', { name: 'look', exact: true })
  await expect(tile).toContainText('maker · ↓ 41.2k')
  await expect(tile).toContainText('Needs access')
  expect(searched[searched.length - 1].get('sort')).toBe('downloads')
  expect(searched[searched.length - 1].get('all')).toBe('')
  await page.getByRole('button', { name: /^Type: / }).click()
  await page.getByRole('option', { name: 'LoRA', exact: true }).click()
  await expect.poll(() => searched[searched.length - 1].get('type')).toBe('lora')
  await page.getByRole('searchbox', { name: 'Search Hugging Face' }).fill('flux')
  await expect.poll(() => searched[searched.length - 1].get('q')).toBe('flux')

  await tile.click()
  const side = page.getByRole('complementary', { name: 'The model on Hugging Face' })
  await expect(side.getByRole('heading', { name: 'look', exact: true, level: 2 })).toBeVisible()
  await expect(side.getByRole('link', { name: 'On Hugging Face' })).toHaveAttribute('href', 'https://huggingface.co/maker/look')
  await expect(side).toContainText('Restricted: request access on its page')
  await expect(side).toContainText('1 file is a part of a model split in several: those are not taken.')
  const files = side.getByRole('region', { name: 'Model files' }).getByRole('listitem')
  await expect(files).toHaveCount(2)
  // Where nothing tells, the user picks the folder before the download is offered.
  await expect(files.filter({ hasText: 'weights.bin' }).getByRole('button', { name: 'Download' })).toBeDisabled()
  await expect(side.getByRole('button', { name: 'goes to: LoRAs' })).toBeVisible()
  await files.filter({ hasText: 'look.safetensors' }).getByRole('button', { name: 'Download' }).click()
  await expect.poll(() => downloads.length).toBe(1)
  expect(downloads[0]).toEqual({ id: 'maker/look', path: 'look.safetensors', kind: 'loras', folder: '' })

  // The source is kept: the station opens on Hugging Face again, and goes back to Civitai.
  await open(page)
  // The page opens again on the side it was on.
  await expect(page.getByRole('searchbox', { name: 'Search Hugging Face' })).toBeVisible()
  await page.getByRole('tab', { name: 'Civitai' }).click()
  await expect(page.getByRole('searchbox', { name: 'Search Civitai' })).toBeVisible()
})

test('catalog: what a tile knows, the filters, a preview that fails, the page shown only for a pick', async ({ page }) => {
  const asked: URLSearchParams[] = []
  await civitai(page, asked)
  const items = [
    { ...ITEM, id: 7, name: 'Here Already', latest: 12, picture: 'https://image.civitai.com/k/1/original=true/1.jpeg' },
    { ...ITEM, id: 8, name: 'Has A Newer One', latest: 99 },
    { ...ITEM, id: 9, name: 'Coming Down With A Very Long Name That Takes Two Lines', level: 8, picture: 'https://image.civitai.com/k/2/original=true/2.jpeg' },
  ]
  await page.route('**/nyxdiffusion/civitai/search?*', (route: Route) => {
    asked.push(new URL(route.request().url()).searchParams)
    return route.fulfill({ json: { items, next: null } })
  })
  const entry = (name: string, model: number, mine = {}) => ({
    kind: 'loras', name, file: `${name}.safetensors`, folder: '', size: 1, modified: 1, picture: false, description: '', triggers: '', weight: null, notes: '', sha256: '',
    civitai: { model, version: 12 }, base: 'SDXL', line: '', tags: [], title: '', mine,
  })
  await page.route('**/nyxdiffusion/models?*', async (route: Route) => {
    const answer = await route.fetch()
    const body = (await answer.json()) as { models: unknown[] }
    return route.fulfill({ json: route.request().url().includes('loras') ? { ...body, models: [entry('one', 7, { favourite: true }), entry('two', 8)] } : body })
  })
  await page.route('**/nyxdiffusion/civitai/downloads', (route: Route) => route.fulfill({ json: { jobs: [{ ...JOB, model: 9 }] } }))
  let broken = true
  const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64')
  await page.route('**/nyxdiffusion/outside?*', (route: Route) => (broken ? route.abort() : route.fulfill({ contentType: 'image/png', body: pixel })))
  await open(page)
  await goTo(page, 'Catalog')
  const tile = (name: RegExp) => page.getByRole('option', { name })
  const side = page.getByRole('complementary', { name: 'The model on Civitai' })
  await expect(tile(/^Here/)).toContainText('installed')
  await expect(tile(/^Here/).getByRole('img', { name: 'Favourite' })).toBeVisible()
  await expect(tile(/^Has/)).toContainText('newer version')
  await expect(tile(/^Has/).getByRole('img', { name: 'Favourite' })).toHaveCount(0)
  await expect(tile(/^Has/)).toContainText('No preview')
  await expect(tile(/^Coming/)).toContainText('downloading')
  await expect(side).toHaveCount(0)

  // A preview that did not load is asked for again, and that does not open the model.
  await expect(tile(/^Here/)).toContainText('The preview did not load')
  broken = false
  await tile(/^Here/).getByRole('button', { name: 'Try again' }).click()
  await expect(tile(/^Here/).locator('img[src]')).toBeVisible()
  await expect(tile(/^Here/)).not.toContainText('did not load')
  await expect(side).toHaveCount(0)

  // Adult models off, as in a new library: a preview for adults is not loaded.
  await expect(tile(/^Coming/)).toContainText('Adult preview hidden')
  await expect(tile(/^Coming/).locator('img[src]')).toHaveCount(0)
  await page.getByRole('button', { name: /^More: / }).click()
  await page.getByRole('switch', { name: 'Adult models' }).click()
  await expect(tile(/^Coming/)).not.toContainText('Adult preview hidden')

  // What is here can be left out; the author and the tag go to the search.
  await page.getByRole('switch', { name: 'Hide installed' }).click()
  await expect(page.getByRole('option', { name: /^(Here|Has|Coming)/ })).toHaveCount(1)
  await expect(page.getByText('2 installed hidden')).toBeVisible()
  await page.getByRole('switch', { name: 'Hide installed' }).click()
  await expect(page.getByRole('option', { name: /^(Here|Has|Coming)/ })).toHaveCount(3)
  await page.keyboard.press('Escape')
  // Both at once: their timers fire one after the other with no drawing between, and neither is lost.
  await page.evaluate(`for (const [name, value] of [['Author', 'maker'], ['Tag', 'style']]) {
    const input = document.querySelector('input[aria-label="' + name + '"]')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }`)
  await expect.poll(() => [asked[asked.length - 1].get('username'), asked[asked.length - 1].get('tag')]).toEqual(['maker', 'style'])
  await page.getByLabel('Author', { exact: true }).fill('')
  await page.getByLabel('Tag', { exact: true }).fill('')
  await expect.poll(() => [asked[asked.length - 1].get('username'), asked[asked.length - 1].get('tag')]).toEqual([null, null])

  await tile(/^Has/).click()
  await expect(side).toBeVisible()
  // The searches stay as they were left while another tab is on show.
  const count = asked.length
  await page.getByRole('tab', { name: /^Updates/ }).click()
  await expect(side).toHaveCount(0)
  await page.getByRole('tab', { name: 'Civitai' }).click()
  await expect(side).toBeVisible()
  expect(asked.length).toBe(count)
  await side.getByRole('button', { name: 'Close the model' }).click()
  await expect(side).toHaveCount(0)
})

test('catalog: downloads are in reach from every station, with their share, and can be cancelled while waiting', async ({ page }) => {
  await civitai(page, [])
  let jobs: Record<string, unknown>[] = [{ ...JOB }, { ...JOB, id: 'd2', state: 'waiting', name: 'Second', size: 1000, done: 0 }]
  const cancelled: string[] = []
  await page.route('**/nyxdiffusion/civitai/downloads', (route: Route) => route.fulfill({ json: { jobs } }))
  await page.route('**/nyxdiffusion/civitai/downloads/cancel', (route: Route) => {
    const id = (route.request().postDataJSON() as { id: string }).id
    cancelled.push(id)
    jobs = jobs.map((job) => (job.id === id ? { ...job, state: 'cancelled' } : job))
    return route.fulfill({ json: { jobs } })
  })
  await open(page)
  await goTo(page, 'Library')
  await page.getByRole('button', { name: 'Downloads: 13%' }).click()
  const list = page.getByRole('dialog', { name: 'Downloads' })
  await expect(list.getByRole('listitem')).toHaveCount(2)
  jobs = [{ ...JOB, done: 750 }, jobs[1]]
  await expect(list.getByRole('listitem').first()).toContainText('75%')
  await expect(list.getByRole('listitem').first()).toContainText('/s')
  await list.getByRole('listitem').nth(1).getByRole('button', { name: 'Cancel' }).click()
  await expect(list.getByRole('listitem').nth(1)).toContainText('cancelled')
  expect(cancelled).toEqual(['d2'])
  jobs = [{ ...JOB, state: 'done', done: 1000, path: 'D:/m/look.safetensors' }, jobs[1]]
  await expect(list.getByRole('button', { name: 'Clear finished' })).toBeVisible()
  await expect(list.getByRole('listitem').first()).toContainText('D:/m/look.safetensors')
  await list.getByRole('button', { name: 'Clear finished' }).click()
  await expect(page.locator('header').getByRole('button', { name: /^Downloads/ })).toHaveCount(0)
  await goTo(page, 'Catalog')
  await page.getByRole('tab', { name: /^Downloads/ }).click()
  await expect(page.getByText('Nothing downloading.')).toBeVisible()
})

/** What Civitai says of three models here: one with a newer version of its family, one whose newer version is for
 * another, one that is the newest. */
const release = (id: number, name: string, baseModel: string, published: string, more = {}) => ({ id, name, baseModel, published, size: 200 * 1024 ** 2, file: `${name}.safetensors`, picture: '', level: 1, early: false, ...more })
const UPDATES = [
  { file: 'sub/old look.safetensors', model: 7, version: 11, name: 'v1', latest: 12, update: true, baseModel: 'Illustrious', about: { name: 'Old Look', type: 'LORA', versions: [release(12, 'v2', 'Illustrious', '2026-11-02T00:00:00Z'), release(11, 'v1', 'Illustrious', '2026-01-02T00:00:00Z')] } },
  { file: 'moved.safetensors', model: 8, version: 21, name: 'v1', latest: 23, update: true, baseModel: 'Illustrious', about: { name: 'Moved', type: 'LORA', versions: [release(23, 'v3', 'Illustrious', '2026-12-20T00:00:00Z', { early: true }), release(22, 'v2', 'Flux.1 D', '2026-11-05T00:00:00Z'), release(21, 'v1', 'Illustrious', '2026-01-02T00:00:00Z')] } },
  { file: 'fresh.safetensors', model: 9, version: 31, name: 'v1', latest: 31, update: false, baseModel: 'Illustrious', about: { name: 'Fresh', type: 'LORA', versions: [release(31, 'v1', 'Illustrious', '2026-01-02T00:00:00Z')] } },
]
async function updates(page: Page) {
  const sent: Record<string, unknown>[] = []
  await civitai(page, [])
  await page.route('**/nyxdiffusion/civitai/installed', (route: Route) => {
    const kind = (route.request().postDataJSON() as { kind: string }).kind
    return route.fulfill({ json: { kind, models: kind === 'loras' ? UPDATES : [] } })
  })
  await page.route('**/nyxdiffusion/civitai/downloads', (route: Route) => route.fulfill({ json: { jobs: [] } }))
  await page.route('**/nyxdiffusion/civitai/download', (route: Route) => {
    sent.push(route.request().postDataJSON() as Record<string, unknown>)
    return route.fulfill({ json: JOB })
  })
  await open(page)
  await goTo(page, 'Catalog')
  await page.getByRole('tab', { name: 'Updates' }).click()
  await page.getByRole('button', { name: 'Check for newer versions' }).click()
  return { sent, rows: page.getByRole('list', { name: 'Your models with a newer version' }).getByRole('listitem') }
}

test('[MODEL-020] updates: one of the same family takes the place of the old file, one for another family goes beside it', async ({ page }) => {
  const { sent, rows } = await updates(page)
  await expect(rows).toHaveCount(2)
  await expect(page.getByRole('tab', { name: 'Updates 2' })).toBeVisible()
  const old = rows.filter({ hasText: 'Old Look' })
  const moved = rows.filter({ hasText: 'Moved' })
  await expect(old).toContainText('v1 → v2')
  await expect(old).not.toContainText('another family')
  // One not open to everyone yet is not offered; the one before it is for another architecture, and that is said.
  await expect(moved).toContainText('v1 → v2')
  await expect(moved).toContainText('another family')
  await expect(moved).toContainText('Illustrious → Flux.1 D: will not work')
  await expect(moved.getByRole('button', { name: 'Replace' })).toHaveCount(0)

  await old.getByRole('button', { name: 'Replace' }).click()
  await expect.poll(() => sent.length).toBe(1)
  expect(sent[0]).toMatchObject({ version: 12, file: 0, replace: { kind: 'loras', file: 'sub/old look.safetensors' } })
  await moved.getByRole('button', { name: 'Put beside' }).click()
  await expect.poll(() => sent.length).toBe(2)
  expect(sent[1]).toMatchObject({ version: 22 })
  expect(sent[1].replace ?? null).toBeNull()

  // By family, and by a name.
  await page.getByRole('group', { name: 'Show', exact: true }).getByRole('button', { name: /^Another family/ }).click()
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toContainText('Moved')
  await page.getByRole('group', { name: 'Show', exact: true }).getByRole('button', { name: /^All/ }).click()
  await page.getByRole('searchbox', { name: 'Find a model' }).fill('old')
  await expect(rows).toHaveCount(1)
})

test('[MODEL-020] updates: the version is chosen in a window, and whether the old one stays', async ({ page }) => {
  const { sent, rows } = await updates(page)
  await rows.filter({ hasText: 'Moved' }).getByRole('button', { name: 'Choose' }).click()
  const dialog = page.getByRole('dialog', { name: 'Moved: which version to take' })
  await expect(dialog.getByRole('radio', { name: /v3/ }).first()).toBeDisabled()
  await expect(dialog).toContainText('early access, not for everyone yet')
  await expect(dialog.getByRole('radio', { name: /you have it/ })).toBeDisabled()
  // Another family: beside, unless the user says otherwise.
  await expect(dialog.getByRole('radio', { name: 'Put beside' })).toBeChecked()
  await dialog.getByRole('radio', { name: 'Replace the old one' }).click()
  await expect(dialog).toContainText('The old file goes to the bin once the new one is here and whole.')
  await dialog.getByRole('button', { name: 'Download' }).click()
  await expect.poll(() => sent.length).toBe(1)
  expect(sent[0]).toMatchObject({ version: 22, replace: { kind: 'loras', file: 'moved.safetensors' } })
  await expect(dialog).toHaveCount(0)
  // Its page on the Civitai tab.
  await rows.filter({ hasText: 'Old Look' }).getByRole('button', { name: 'Choose' }).click()
  await page.getByRole('button', { name: 'Its page and pictures' }).click()
  await expect(page.getByRole('tab', { name: 'Civitai' })).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('complementary', { name: 'The model on Civitai' })).toBeVisible()
})

test('[MODEL-021] the pictures and words the models lack are filled in on a press, and what could not be is said', async ({ page }) => {
  const asked: { kind: string; files: string[] }[] = []
  await page.route('**/nyxdiffusion/civitai/fill', (route: Route) => {
    const body = route.request().postDataJSON() as { kind: string; files: string[] }
    asked.push(body)
    return route.fulfill({ json: { filled: body.files.slice(0, 1), unknown: body.files.length - 1, failed: [] } })
  })
  await updates(page)
  const part = page.getByRole('region', { name: 'Pictures and data of your models' })
  await expect(part).toContainText('What you wrote and your own previews are not changed.')
  expect(asked).toEqual([])
  await part.getByRole('button', { name: 'Fill in from Civitai' }).click()
  await expect(part.getByRole('status')).toContainText('Filled in: ')
  expect(asked.length).toBeGreaterThan(0)
  expect(asked.every((one) => one.files.length > 0 && one.files.length <= 20)).toBe(true)
})

test('[MODEL-023] Hugging Face: tiles say how a model goes with this computer; its page advises a file and takes what it needs', async ({ page }) => {
  await civitai(page, [])
  const GB = 1024 ** 3
  const file = (path: string, size: number, kind: string, here = '') => ({ path, size: size * GB, sha256: '', kind, split: false, ...(here && { here }) })
  const about: Record<string, unknown> = {
    'maker/fits': { files: [file('diffusion_models/fits_fp8.safetensors', 6, 'diffusion_models'), file('diffusion_models/fits_bf16.safetensors', 20, 'diffusion_models'), file('text_encoders/words.safetensors', 4, 'text_encoders'), file('vae/ae.safetensors', 0.3, 'vae', 'ae.safetensors')] },
    'zed/more': { files: [file('more.safetensors', 6, 'checkpoints', 'D:/m/more.safetensors')] },
    'maker/huge': { files: [file('huge.safetensors', 60, 'checkpoints')] },
  }
  const base = { rev: 'a'.repeat(40), gated: false, pipeline: 'text-to-image', tags: [], license: 'mit', downloads: 9, likes: 1, token: false, memory: 12 * GB }
  const searched: URLSearchParams[] = []
  const row = (id: string) => ({ id, downloads: 41200, likes: 5, pipeline: 'text-to-image', tags: [], gated: false, updated: '2026-12-01T10:00:00Z' })
  await page.route('**/nyxdiffusion/hf/search?*', (route: Route) => {
    const query = new URL(route.request().url()).searchParams
    searched.push(query)
    if (query.get('q') === 'nothing') return route.fulfill({ json: { models: [], next: null } })
    if (query.get('cursor')) return route.fulfill({ json: { models: [row('zed/more'), row('maker/huge')], next: null } })
    return route.fulfill({ json: { models: [row('maker/fits'), row('maker/huge')], next: 'a,b' } })
  })
  await page.route('**/nyxdiffusion/hf/model?*', (route: Route) => {
    const id = new URL(route.request().url()).searchParams.get('id') ?? ''
    return about[id] ? route.fulfill({ json: { id, ...base, ...(about[id] as object) } }) : route.fulfill({ status: 404, json: { error: 'No such model.' } })
  })
  const taken: Record<string, unknown>[] = []
  await page.route('**/nyxdiffusion/hf/download', (route: Route) => {
    taken.push(route.request().postDataJSON() as Record<string, unknown>)
    return route.fulfill({ json: { ...JOB, source: 'huggingface' } })
  })
  await open(page)
  await goTo(page, 'Catalog')
  await page.getByRole('tab', { name: 'Hugging Face' }).click()
  const list = page.getByRole('listbox', { name: 'Models on Hugging Face' })
  // The next part comes by itself, and one that is there already comes once.
  await expect(list.getByRole('option')).toHaveCount(3)
  expect(searched[searched.length - 1].get('cursor')).toBe('a,b')
  await expect(list.getByRole('option', { name: 'huge' })).toContainText('Too big for your card, 60.0 GB')
  await expect(list.getByRole('option', { name: 'more' })).toContainText('Already here')
  await expect(list.getByRole('option', { name: 'fits' })).toContainText('Fits, 6.0 GB') // its VAE is here, the model is not

  await list.getByRole('option', { name: 'fits' }).click()
  const side = page.getByRole('complementary', { name: 'The model on Hugging Face' })
  const files = side.getByRole('region', { name: 'Model files' }).getByRole('listitem')
  await expect(files).toHaveCount(2)
  await expect(files.first()).toContainText('Take this one: it fits in the 12 GB of your card')
  await expect(files.last()).toContainText('Slower: a part of it stays')
  const beside = side.getByRole('region', { name: 'It also needs' })
  await expect(beside).toContainText('already here')
  await files.first().getByRole('button', { name: 'Download' }).click()
  await expect.poll(() => taken.map((one) => one.path)).toEqual(['diffusion_models/fits_fp8.safetensors', 'text_encoders/words.safetensors'])

  // The filters go to the search, and all of the Hub is searched only when asked for.
  await page.getByRole('button', { name: /^Purpose: / }).click()
  await page.getByRole('option', { name: 'Audio', exact: true }).click()
  await expect.poll(() => searched[searched.length - 1].get('purpose')).toBe('text-to-audio')
  await page.getByRole('button', { name: 'Clear the filter Purpose' }).click()
  await page.getByRole('button', { name: /^Format: / }).click()
  await page.getByRole('option', { name: 'GGUF', exact: true }).click()
  await expect.poll(() => searched[searched.length - 1].get('format')).toBe('gguf')
  await page.getByRole('searchbox', { name: 'Search Hugging Face' }).fill('nothing')
  await page.getByRole('button', { name: 'Search everything on it' }).click()
  await expect.poll(() => searched[searched.length - 1].get('all')).toBe('1')
  await expect(page.getByRole('switch', { name: 'Everything on Hugging Face' })).toBeChecked()
})

test('[MODEL-022] the key: one word opens the steps; it is checked before it is kept, and no part of it is ever shown', async ({ page }) => {
  await civitai(page, [])
  let set = false
  await page.route('**/nyxdiffusion/civitai/account', (route: Route) => route.fulfill({ json: { known: true, name: 'maker' } }))
  await page.route('**/nyxdiffusion/civitai/key', (route: Route) => {
    if (route.request().method() !== 'GET') {
      if (!(route.request().postData() ?? '').includes('good')) return route.fulfill({ status: 400, json: { error: 'Civitai did not accept this key. Copy all of it, or make a new one.' } })
      set = true
    }
    return route.fulfill({ json: set ? { set: true, from: 'file', end: '6789' } : { set: false, from: '', end: '' } })
  })
  await open(page)
  await goTo(page, 'Catalog')
  await page.getByRole('button', { name: 'No key', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Civitai key' })
  await expect(dialog.getByRole('link', { name: 'Open the page of keys' })).toHaveAttribute('href', 'https://civitai.com/user/account')
  await expect(dialog.getByRole('button', { name: 'Check and save' })).toBeDisabled()
  await dialog.getByLabel('API key', { exact: true }).fill('bad')
  await dialog.getByRole('button', { name: 'Check and save' }).click()
  await expect(dialog.getByRole('alert')).toContainText('did not accept this key')
  await dialog.getByLabel('API key', { exact: true }).fill('good-6789')
  await dialog.getByRole('button', { name: 'Check and save' }).click()
  await expect(dialog.getByRole('status')).toContainText('It works. Account: maker.')
  await expect(page.getByRole('button', { name: 'Key is set' })).toBeVisible()
  await expect(page.getByText(/6789/)).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: 'Delete' })).toBeVisible()
})

test('[MODEL-002] a checkpoint whose family no file names: nothing is said to fit, the family is asked for once', async ({ page, request }) => {
  const note = (defaults: object | null) => request.post('/nyxdiffusion/models/note', { data: { kind: 'checkpoints', file: 'fake-a.safetensors', defaults } })
  await note(null)
  const asked: URLSearchParams[] = []
  await civitai(page, asked)
  await open(page)
  await goTo(page, 'Catalog')
  const base = page.getByRole('note', { name: 'Base model' })
  await expect(base).toContainText('Its family is not known')
  await expect(base).not.toContainText('Fits the loaded checkpoint')
  await expect.poll(() => asked.at(-1)?.get('baseModels')).toBe('Illustrious,NoobAI,SDXL 1.0,Pony')
  await base.getByRole('combobox', { name: /^Model family of/ }).click()
  await page.getByRole('option', { name: 'NoobAI', exact: true }).click()
  await expect(base).toContainText('Fits the loaded checkpoint')
  await expect.poll(() => asked.at(-1)?.get('baseModels')).toBe('Illustrious,NoobAI')
  // Kept: another opening does not ask.
  await page.reload()
  await expect(base).toContainText('Fits the loaded checkpoint')
  await note(null)
})
