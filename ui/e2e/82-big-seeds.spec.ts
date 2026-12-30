import { deflateSync } from 'node:zlib'

import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

import { choose, current, goTo, open, settled } from './helpers'
import { asSeed, largeRange, readJson, typedSeed, writeJson } from '../src/lib/seeds'
import { numberProblem, numbersOf } from '../src/lib/axes'

// Seeds of ComfyUI, up to 2^64 - 1: JavaScript counts exactly only up to 2^53, so every
// answer here is read as text, digit for digit.

const MOST = '18446744073709551615'
const LARGE = '12345678901234567890'

const field = (page: Page) => page.getByRole('textbox', { name: 'Seed', exact: true })
/** The seeds of the newest batch, as they stand in the server's own answer. */
const newest = async (request: APIRequestContext) => {
  const text = await (await request.get('/nyxdiffusion/library')).text()
  return [...text.slice(text.indexOf('"pictures"'), text.indexOf('"pictures"', text.indexOf('"pictures"') + 12) >>> 0).matchAll(/"seed":\s*(\d+)/g)].map((one) => one[1])
}
const generate = async (page: Page, request: APIRequestContext, path = 'sheet') => {
  const asked = page.waitForRequest((one) => one.url().endsWith(`/nyxdiffusion/${path}`) && one.method() === 'POST')
  const answer = page.waitForResponse((one) => one.url().endsWith(`/nyxdiffusion/${path}`))
  await page.locator('aside').first().getByRole('button', { name: /^Generate/ }).click()
  const sent = (await asked).postData() ?? ''
  expect((await answer).status()).toBe(200)
  await settled(request)
  return sent
}
/** The seed of the form is remembered: the files after this one start with a random one. */
test.afterEach(async ({ request }) => {
  const options = JSON.parse((await (await request.get('/nyxdiffusion/options')).text()).replace(/"seed":\s*\d{16,20}/g, '"seed":-1')) as { settings: object }
  await request.post('/nyxdiffusion/sheet', { data: { request: { ...options.settings, prompt: 'a small boat', count: 1, seed: -1, cards: [], refs: [], controls: [], regions: null } } })
  await settled(request)
})

test('[UI-114] a seed is read, typed, counted and written digit for digit', () => {
  expect([5, -1, '5', '0', MOST, '9007199254740991', '9007199254740992', '007'].map(asSeed)).toEqual([5, -1, 5, 0, MOST, 9007199254740991, '9007199254740992', 7])
  expect([1.5, -2, 2 ** 53, '18446744073709551616', 'x', '', null, undefined, '1e5'].map(asSeed)).toEqual(Array(9).fill(undefined))
  expect(['42', ' 12 345 ', '+7', '-5', '−1', MOST, '18446744073709551616', '9'.repeat(5000), `000${LARGE}`].map((text) => typedSeed(text, -1))).toEqual([42, 12345, 7, -1, -1, MOST, MOST, MOST, LARGE])
  expect(['', 'x', '1.5', '12x', '-'].map((text) => typedSeed(text, -1))).toEqual(Array(5).fill(null))
  expect(typedSeed('-5', 0)).toBe(0)
  const text = `{"seed": ${LARGE},"subseed":7,"raw":"{\\"seed\\": ${LARGE}}","list":[{"seed":${MOST}}],"steps":20}`
  const read = readJson(text)
  expect(read).toEqual({ seed: LARGE, subseed: 7, raw: `{"seed": ${LARGE}}`, list: [{ seed: MOST }], steps: 20 })
  expect(writeJson(read)).toBe(text.replaceAll('": ', '":').replace('\\":', '\\": '))
  expect(numbersOf(`${LARGE}-12345678901234567894 (+2), 1-3`)).toEqual([LARGE, '12345678901234567892', '12345678901234567894', '1', '2', '3'])
  expect(numbersOf(`${MOST}-18446744073709551611 [3]`)).toEqual([MOST, '18446744073709551613', '18446744073709551611'])
  expect(largeRange(LARGE, MOST, '1', 100)).toHaveLength(100)
  expect([largeRange(LARGE, MOST, '0', 100), largeRange('1', '5', '1', 100)]).toEqual([[], null])
  const limits: [number, number] = [-1, 2 ** 64]
  expect([MOST, '0', '-1', '4294967296'].map((value) => numberProblem(value, limits))).toEqual(['', '', '', ''])
  expect(numberProblem('18446744073709551616', limits)).toContain(MOST)
})

test('[UI-114] a large seed typed is the one drawn, kept, shown, taken again and found', async ({ page, request }) => {
  await open(page)
  await goTo(page, 'X/Y/Z plot')
  await field(page).fill('18446744073709551614')
  await goTo(page, 'Generate')
  await page.getByLabel('Prompt', { exact: true }).fill('a boat on a lake')
  const sent = await generate(page, request)
  expect(sent).toContain('"seed":18446744073709551614')
  expect((await newest(request))[0]).toBe('18446744073709551614')
  // After a reload the form has it still, and what is made says the same.
  await page.reload()
  await goTo(page, 'X/Y/Z plot')
  await expect(field(page)).toHaveValue('18446744073709551614')
  await field(page).fill('99999999999999999999999')
  await field(page).press('Enter')
  await expect(field(page)).toHaveValue(MOST)
  await page.getByRole('button', { name: 'Random seed' }).click()
  await page.getByRole('button', { name: 'Seed of the last picture' }).click()
  await expect(field(page)).toHaveValue(/^184467440737095516\d\d$/)
  // Two of one plot, a digit apart.
  await choose(page, page.getByRole('combobox', { name: 'X axis' }), 'Seed')
  const add = page.getByLabel('X axis: add a value')
  await add.fill(`${LARGE}, 12345678901234567891`)
  await add.press('Enter')
  await generate(page, request, 'matrix')
  expect((await newest(request)).filter((one) => one.length === 20)).toEqual(expect.arrayContaining([LARGE, '12345678901234567891']))
})

test('[PLOT-010] the seed of the last picture is that of a picture made after the last plot', async ({ page, request }) => {
  await open(page)
  await page.getByLabel('Prompt', { exact: true }).fill('a lighthouse')
  await goTo(page, 'X/Y/Z plot')
  await field(page).fill('4321')
  await choose(page, page.getByRole('combobox', { name: 'X axis' }), 'Steps')
  const add = page.getByLabel('X axis: add a value')
  await add.fill('5, 6')
  await add.press('Enter')
  await generate(page, request, 'matrix')
  await field(page).fill('8765')
  await goTo(page, 'Generate')
  await generate(page, request)
  await goTo(page, 'X/Y/Z plot')
  await page.getByRole('button', { name: 'Random seed' }).click()
  await expect(page.getByRole('button', { name: 'Seed of the last picture' })).toHaveAttribute('title', /: 87\d\d$/)
  await page.getByRole('button', { name: 'Seed of the last picture' }).click()
  await expect(field(page)).toHaveValue(/^87\d\d$/)
})

const crcs = Array.from({ length: 256 }, (_, at) => {
  let value = at
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
  return value >>> 0
})
const chunk = (kind: string, data: Buffer) => {
  const whole = Buffer.concat([Buffer.from(kind), data])
  const size = Buffer.alloc(4)
  size.writeUInt32BE(data.length)
  const sum = Buffer.alloc(4)
  sum.writeUInt32BE((whole.reduce((all, byte) => crcs[(all ^ byte) & 255] ^ (all >>> 8), 0xffffffff) ^ 0xffffffff) >>> 0)
  return Buffer.concat([size, whole, sum])
}
/** A grey picture of ComfyUI, its sampler in parts as today's workflows of Flux, Krea and Qwen have it. */
const comfy = () => {
  const node = (kind: string, inputs: object) => ({ class_type: kind, inputs })
  const graph = JSON.stringify({
    1: node('UNETLoader', { unet_name: 'krea.safetensors' }),
    2: node('CLIPTextEncode', { text: 'a mill by a stream', clip: ['9', 0] }),
    3: node('RandomNoise', { noise_seed: 'SEED' }),
    4: node('BasicGuider', { model: ['1', 0], conditioning: ['2', 0] }),
    5: node('KSamplerSelect', { sampler_name: 'euler' }),
    6: node('BasicScheduler', { model: ['1', 0], scheduler: 'karras', steps: 9, denoise: 1 }),
    7: node('EmptySD3LatentImage', { width: 512, height: 768 }),
    8: node('SamplerCustomAdvanced', { noise: ['3', 0], guider: ['4', 0], sampler: ['5', 0], sigmas: ['6', 0], latent_image: ['7', 0] }),
  }).replace('"SEED"', LARGE)
  const head = Buffer.alloc(13)
  head.writeUInt32BE(64, 0)
  head.writeUInt32BE(64, 4)
  head.set([8, 0], 8)
  const rows = Buffer.concat(Array(64).fill(Buffer.concat([Buffer.from([0]), Buffer.alloc(64, 128)])))
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('tEXt', Buffer.from(`prompt\0${graph}`)), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))])
}

test('[UI-114] the seed of a picture of ComfyUI goes into the form as it is, and a recipe brings it back', async ({ page, request }) => {
  await open(page)
  const data = await page.evaluateHandle((bytes) => {
    const data = new DataTransfer()
    data.items.add(new File([new Uint8Array(bytes)], 'ComfyUI_00001_.png', { type: 'image/png' }))
    return data
  }, [...comfy()])
  await goTo(page, 'Generate')
  await page.locator('main').dispatchEvent('drop', { dataTransfer: data })
  const window = page.getByRole('dialog')
  await expect(window).toContainText(LARGE)
  await expect(window).toContainText('a mill by a stream')
  await window.getByRole('button', { name: /^Use/ }).first().click()
  await page.keyboard.press('Escape')
  await goTo(page, 'X/Y/Z plot')
  await expect(field(page)).toHaveValue(LARGE)
  // A recipe kept and used again.
  const { recipe } = JSON.parse(await (await request.post('/nyxdiffusion/recipes/save', { headers: { 'Content-Type': 'application/json' }, data: `{"name":"Mill","request":{"prompt":"a mill","seed":${MOST},"steps":9}}` })).text()) as { recipe: { id: string } }
  await goTo(page, 'Recipes')
  await page.locator('main').getByRole('button', { name: /Use/ }).first().click()
  await expect(current(page)).toHaveText('Generate') // it opens there when it has been read
  await goTo(page, 'X/Y/Z plot')
  await expect(field(page)).toHaveValue(MOST)
  await request.post('/nyxdiffusion/recipes/delete', { data: { id: recipe.id } })
})
