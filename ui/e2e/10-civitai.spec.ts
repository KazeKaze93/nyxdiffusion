import { expect, test, type Page, type Route } from '@playwright/test'

import { goTo, makeSheet, notice, open, results, sheets } from './helpers'

// Handoff 15d: the Civitai station and a draft post. Civitai itself is never reached: the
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
}

test('criterion 1: Civitai in the top bar; LoRAs on; the filters go to the search; tiles and the model page', async ({ page }) => {
  const asked: URLSearchParams[] = []
  await civitai(page, asked)
  await open(page)
  const sides = await page.getByRole('navigation', { name: 'Stations' }).getByRole('button', { name: /^(Recipes|Statistics|Civitai)/ }).allInnerTexts()
  expect(sides.map((text) => text.trim())).toEqual(['Recipes', 'Statistics', 'Civitai'])
  await goTo(page, 'Civitai')
  await expect(page.getByRole('group', { name: 'Kind' }).getByRole('button', { name: 'LoRAs' })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('option', { name: 'Watercolor Look' })).toBeVisible()
  const first = asked[asked.length - 1]
  expect([first.get('types'), first.get('nsfw'), first.get('sort'), first.get('period')]).toEqual(['LORA,LoCon,DoRA', 'true', 'Highest Rated', 'AllTime'])

  // Adult models off: nsfw=false goes along.
  await page.getByRole('switch', { name: 'Adult models' }).click()
  await expect.poll(() => asked[asked.length - 1].get('nsfw')).toBe('false')
  await page.getByRole('switch', { name: 'Adult models' }).click()

  // Typed words search after a pause.
  await page.getByRole('searchbox', { name: 'Search Civitai' }).fill('watercolor')
  await expect.poll(() => asked[asked.length - 1].get('query')).toBe('watercolor')
  await expect(page.getByText('LoRAs', { exact: false }).filter({ hasText: '· that is all' })).toBeVisible()

  // The model page: version, examples, the settings box.
  await page.getByRole('option', { name: 'Watercolor Look' }).click()
  const side = page.getByRole('complementary', { name: 'The model on Civitai' })
  await expect(side.getByRole('heading', { name: 'Watercolor Look' })).toBeVisible()
  await expect(side.getByRole('link', { name: 'On Civitai' })).toHaveAttribute('href', 'https://civitai.com/models/7?modelVersionId=12')
  await expect(side).toContainText('Euler a, Karras')
  await expect(side).toContainText('832 × 1216')
  await expect(side.getByRole('button', { name: 'Download' })).toBeVisible()
})

test('remark 37: tiles and examples load a small copy from Civitai, a video a still frame, never the original', async ({ page }) => {
  const base = 'https://image.civitai.com/key/0a1b'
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
  await page.route('https://image.civitai.com/**', (route: Route) => {
    const url = route.request().url()
    loaded.push(url)
    // A playing copy: the tile's keeps loading (it stays), the example's fails.
    if (url.includes('transcode=true,width=320')) return new Promise<void>(() => undefined)
    if (url.includes('transcode=true,width=256')) return route.abort()
    return route.fulfill({ contentType: 'image/png', body: pixel })
  })
  await open(page)
  await goTo(page, 'Civitai')
  await expect(page.getByRole('option', { name: 'Watercolor Look' }).locator('img')).toHaveAttribute('src', `${base}/width=320/1.jpeg`)
  await expect(page.getByRole('option', { name: 'Moving Look' }).locator('img')).toHaveAttribute('src', `${base}/anim=false,transcode=true,width=320/2.mp4`)
  await page.getByRole('option', { name: 'Watercolor Look' }).click()
  const side = page.getByRole('complementary', { name: 'The model on Civitai' })
  await expect(side.getByRole('button', { name: 'Example 1' }).locator('img')).toHaveAttribute('src', `${base}/width=256/3.png`)
  await expect(side.getByRole('button', { name: 'Example 2' }).locator('img')).toHaveAttribute('src', `${base}/anim=false,transcode=true,width=256/4.webm`)
  await expect.poll(() => loaded.length).toBeGreaterThanOrEqual(4)
  expect(loaded.filter((url) => url.includes('original=true'))).toEqual([])

  // A video plays under the mouse, a small copy, and is gone when the mouse leaves; a picture never plays.
  const moving = page.getByRole('option', { name: 'Moving Look' })
  await expect(moving.locator('video')).toHaveCount(0)
  await moving.locator('img').hover()
  await expect(moving.locator('video')).toHaveAttribute('src', `${base}/transcode=true,width=320/2.mp4`)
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

test('criterion 11: Use these settings fills Compose, takes cards out, and Undo puts it all back', async ({ page }) => {
  await civitai(page, [])
  await open(page)
  await goTo(page, 'Generate')
  const words = page.getByLabel('Prompt', { exact: true })
  await words.fill('my own words')
  await goTo(page, 'Civitai')
  await page.getByRole('option', { name: 'Watercolor Look' }).click()
  await page.getByRole('button', { name: 'Use these settings' }).click()
  await expect(page.locator('nav[aria-label="Stations"] [aria-current]')).toHaveText('Generate')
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
  await expect(look).toContainText('none: the pictures alone')
  await expect(look.getByRole('list', { name: 'The pictures that will be sent' }).getByRole('listitem')).toHaveCount(2)
  await expect(look).toContainText('2 pictures ·')

  // Criterion 15: the title changed on its way, so the token no longer fits.
  await page.route('**/nyxdiffusion/civitai/post', (route: Route) =>
    route.continue({ postData: JSON.stringify({ ...route.request().postDataJSON(), title: 'Another title' }) }),
  )
  await look.getByRole('button', { name: 'Make the draft' }).click()
  await expect(look).toContainText('The draft is not the one shown: look at it again before sending.')
  await expect(look.getByRole('button', { name: 'Make the draft' })).toBeEnabled()
  await look.getByRole('button', { name: 'Cancel' }).click()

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
  await goTo(page, 'Civitai')
  // The kinds chosen on the station are asked (LoRAs at first); their counts add up.
  await page.getByRole('button', { name: 'Look for newer versions…' }).click()
  const line = page.getByText(/model files are still being checked for hashes/)
  await expect(line).toBeVisible()
  const asked = [...new Set(kinds)]
  const expected = asked.reduce((sum, kind) => sum + (reading[kind] ?? 0), 0)
  expect(expected).toBeGreaterThan(0)
  await expect(line).toHaveText(`${expected} model files are still being checked for hashes. Try again shortly to include them.`)
  // Read by the next press: the line goes.
  reading = { checkpoints: 0, loras: 0, embeddings: 0 }
  await page.getByRole('button', { name: 'Look for newer versions…' }).click()
  await expect(page.getByRole('button', { name: 'Look for newer versions…' })).toBeEnabled()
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
  await goTo(page, 'Civitai')
  await page.getByRole('group', { name: 'Source' }).getByRole('button', { name: 'Hugging Face' }).click()
  await page.getByRole('option', { name: /maker\/chat/ }).click()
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
  await goTo(page, 'Civitai')
  await page.getByRole('group', { name: 'Source' }).getByRole('button', { name: 'Hugging Face' }).click()
  await expect(page.getByRole('option', { name: /maker\/look/ })).toBeVisible()
  expect(searched[searched.length - 1].get('sort')).toBe('downloads')
  await page.getByRole('group', { name: 'Kind' }).getByRole('button', { name: 'LoRA' }).click()
  await expect.poll(() => searched[searched.length - 1].get('filter')).toBe('lora')
  await page.getByRole('searchbox', { name: 'Search Hugging Face' }).fill('flux')
  await expect.poll(() => searched[searched.length - 1].get('q')).toBe('flux')

  await page.getByRole('option', { name: /maker\/look/ }).click()
  const side = page.getByRole('complementary', { name: 'The model on Hugging Face' })
  await expect(side.getByRole('heading', { name: 'maker/look' })).toBeVisible()
  await expect(side.getByRole('link', { name: 'Its page on Hugging Face' })).toHaveAttribute('href', 'https://huggingface.co/maker/look')
  await expect(side).toContainText('Restricted: request access on its page')
  await expect(side).toContainText('One part of a model split in several: not taken.')
  const files = side.getByRole('list', { name: 'Model files' }).getByRole('listitem')
  await expect(files).toHaveCount(3)
  // Where nothing tells, the user picks before the download is offered.
  await expect(files.nth(2).getByRole('button', { name: 'Download' })).toBeDisabled()
  await files.nth(0).getByRole('button', { name: 'Download' }).click()
  await expect.poll(() => downloads.length).toBe(1)
  expect(downloads[0]).toEqual({ id: 'maker/look', path: 'look.safetensors', kind: 'loras', folder: '' })

  // The source is kept: the station opens on Hugging Face again, and goes back to Civitai.
  await open(page)
  // The page opens again on the side it was on.
  await expect(page.getByRole('searchbox', { name: 'Search Hugging Face' })).toBeVisible()
  await page.getByRole('group', { name: 'Source' }).getByRole('button', { name: 'Civitai' }).click()
  await expect(page.getByRole('searchbox', { name: 'Search Civitai' })).toBeVisible()
})
