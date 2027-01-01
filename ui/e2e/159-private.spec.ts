import { expect, test, type Page, type Route } from '@playwright/test'

import { goTo, open } from './helpers'

// What the Catalog shows by itself, and what it asks of other sites.
const ITEM = {
  id: 7, name: 'Watercolor Look', type: 'LORA', kind: 'loras', nsfw: true, level: 16, creator: 'maker', tags: [], baseModel: 'Illustrious',
  picture: 'https://image.civitai.com/a/b/original=true/1.jpeg', stats: {}, latest: 12,
}
const OTHER = 'https://pictures.example'
const DESCRIPTION = `<p>A soft look. <img src="${OTHER}/1.png"> ![a](${OTHER}/2.png)</p><video src="${OTHER}/3.mp4" poster="${OTHER}/4.png"></video>
  <picture><source srcset="${OTHER}/5.png"><img src="${OTHER}/6.png"></picture><p style="background:url(${OTHER}/7.png)">Made by hand.</p><iframe src="${OTHER}/8"></iframe><a href="${OTHER}/more">More of it</a>`
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64')

/** The Catalog with nothing behind it. `begun`: what the server says of the library, null where it says nothing. */
async function catalog(page: Page, begun?: string | null) {
  const asked: URLSearchParams[] = []
  const away: string[] = []
  page.on('request', (one) => {
    if (!/^(https?:\/\/127\.0\.0\.1|data:|blob:)/.test(one.url())) away.push(one.url())
  })
  const json = (body: unknown) => (route: Route) => route.fulfill({ json: body })
  await page.route('**/nyxdiffusion/civitai/search?*', (route) => {
    asked.push(new URL(route.request().url()).searchParams)
    return route.fulfill({ json: { items: [ITEM], next: null } })
  })
  await page.route('**/nyxdiffusion/civitai/model?*', json({
    ...ITEM, description: DESCRIPTION,
    versions: [{ id: 12, name: 'v1', baseModel: 'Illustrious', published: '2026-11-02T00:00:00Z', triggers: [], description: '', files: [], pictures: [] }],
  }))
  await page.route('**/nyxdiffusion/civitai/key', json({ set: false, from: '', end: '' }))
  await page.route('**/nyxdiffusion/civitai/enums', json({ types: ['LORA'], bases: ['Illustrious'] }))
  await page.route('**/nyxdiffusion/hf/filters', json({ purposes: [], libraries: [], licenses: [] }))
  await page.route('**/nyxdiffusion/hf/key', json({ set: false, from: '', end: '' }))
  await page.route('**/nyxdiffusion/hf/search?*', json({ models: [
    { id: 'maker/own', downloads: 2, likes: 1, pipeline: 'text-to-image', tags: [], gated: false, updated: '', picture: 'https://huggingface.co/maker/own/resolve/main/a.png' },
    { id: 'maker/other', downloads: 1, likes: 1, pipeline: 'text-to-image', tags: [], gated: false, updated: '', picture: '' },
    { id: 'maker/grown', downloads: 1, likes: 1, pipeline: 'text-to-image', tags: [], gated: false, updated: '', picture: 'https://huggingface.co/maker/grown/resolve/main/a.png', adult: true },
  ], next: null }))
  await page.route('**/nyxdiffusion/hf/model?*', (route) => {
    const id = new URL(route.request().url()).searchParams.get('id')
    return route.fulfill({ json: {
      id, rev: 'a'.repeat(40), gated: false, pipeline: 'text-to-image', language: false, tags: [], license: 'mit', downloads: 1, likes: 1, token: false, files: [], picture: '',
      elsewhere: id === 'maker/other' ? `${OTHER}/a/very/long/way/to/the/picture.png?size=1` : '',
    } })
  })
  await page.route('**/nyxdiffusion/outside?*', (route) => route.fulfill({ contentType: 'image/png', body: PIXEL }))
  if (begun !== undefined) await page.route('**/nyxdiffusion/page-settings', (route) => (begun === null ? route.fulfill({ status: 404 }) : route.fulfill({ json: { rev: 0, values: {}, begun } })))
  await open(page)
  await goTo(page, 'Catalog')
  return { asked, away }
}
const more = (page: Page) => page.getByRole('search', { name: 'Search Civitai' }).getByRole('button', { name: /^More/ }).first()
const tile = (page: Page) => page.getByRole('option', { name: 'Watercolor Look' })

test('[PRIVACY-004] a picture on a site of its own is a link, those of the Catalog are shown, and a description loads nothing', async ({ page, request }) => {
  const { away } = await catalog(page)
  await tile(page).click()
  const side = page.getByRole('complementary', { name: 'The model on Civitai' })
  await expect(side).toContainText('Made by hand.')

  await page.getByRole('tab', { name: 'Hugging Face' }).click()
  await expect(page.getByRole('option', { name: 'own', exact: true }).locator('img[src]')).toBeVisible()
  await expect(page.getByRole('option', { name: 'other', exact: true }).locator('img[src]')).toHaveCount(0)
  await page.getByRole('option', { name: 'other', exact: true }).click()
  const link = page.getByRole('complementary', { name: 'The model on Hugging Face' }).getByRole('link', { name: 'A picture of it on pictures.example' })
  await expect(link).toHaveAttribute('href', `${OTHER}/a/very/long/way/to/the/picture.png?size=1`)
  await expect(link).toHaveAttribute('rel', 'noreferrer')
  await page.getByRole('option', { name: 'own', exact: true }).click()
  await expect(link).toHaveCount(0)
  expect(away).toEqual([])

  // The server itself: no other site, and a site of the Catalog is not told of this page.
  const outside = (url: string) => request.get(`/nyxdiffusion/outside?url=${encodeURIComponent(url)}`, { maxRedirects: 0 })
  expect((await outside(`${OTHER}/a.png`)).status()).toBe(400)
  const sent = await outside(ITEM.picture)
  // Through a proxy of the environment the server fetches it instead.
  if (sent.status() === 302) expect(sent.headers()['referrer-policy']).toBe('no-referrer')
})
