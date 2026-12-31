import { deflateSync } from 'node:zlib'

import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

import { goTo, notice, open, settled, sheets } from './helpers'

/* Settings read from the pictures of other programs: what the page shows of them, and what it takes. */

// The form is that of the last batch made: the files after this one get it as it was.
let before: Record<string, unknown> = {}
test.beforeAll(async ({ request }) => void (before = (await (await request.get('/nyxdiffusion/options')).json()).settings))
test.afterAll(async ({ request }) => {
  await request.post('/nyxdiffusion/sheet', { data: { request: { ...before, prompt: before.prompt || 'a harbour', count: 1, cards: [], refs: [], controls: [], regions: null } } })
  await settled(request)
})
test.beforeEach(({ request }) => settled(request))
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

/** A small PNG with a text of its own under `key`. */
function png(key: string, words: string, side = 64) {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
    const out = Buffer.alloc(8 + data.length + 4)
    out.writeUInt32BE(data.length, 0)
    body.copy(out, 4)
    let crc = 0xffffffff
    for (const byte of body) {
      crc ^= byte
      for (let i = 0; i < 8; i++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1
    }
    out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 8 + data.length)
    return out
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(side, 0)
  head.writeUInt32BE(side, 4)
  head.set([8, 2, 0, 0, 0], 8)
  const rows = Buffer.concat(Array(side).fill(Buffer.concat([Buffer.from([0]), Buffer.alloc(side * 3, 130)])))
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('tEXt', Buffer.from(`${key}\0${words}`, 'latin1')), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))])
}
const A1111 =
  'a harbour at dawn\nNegative prompt: blurry\nSteps: 20, Sampler: Euler a, Schedule type: Karras, CFG scale: 6.5, Seed: 7, Size: 512x768, Model: harbour_xl, ' +
  'Variation seed: 99, Variation seed strength: 0.2, RNG: CPU, ENSD: 31337, Denoising strength: 0.4, Hires upscale: 1.5, Hires steps: 12, Hires upscaler: Lanczos, Version: v1.10.1'

const reading = (page: Page) => page.getByRole('dialog', { name: 'What this file says' })
const row = (page: Page, label: string) => reading(page).locator('div.grid').filter({ has: page.locator('> span:first-child', { hasText: new RegExp(`^${label}$`) }) })
async function read(page: Page, bytes: Buffer, name = 'theirs.png') {
  await page.evaluate(([bytes, name]) => {
    const data = new DataTransfer()
    data.items.add(new File([new Uint8Array(bytes as number[])], name as string, { type: 'image/png' }))
    document.querySelector('textarea')!.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }))
  }, [[...bytes], name] as const)
  await expect(reading(page)).toBeVisible()
}
const finish = async (request: APIRequestContext) => (await (await request.get('/nyxdiffusion/options')).json()).finish

test('[GEN-201] an A1111 picture gives its noise, its variation and its second pass, and Undo takes all of it back', async ({ page, request }) => {
  await open(page)
  await goTo(page, 'Generate')
  const before = await finish(request)
  await read(page, png('parameters', A1111))
  await expect(row(page, 'Seed')).toContainText('7 · variation seed 99, strength 0.2')
  await expect(row(page, 'Sampling options')).toContainText('A1111 noise: CPU, ENSD 31337')
  await expect(row(page, 'Hires fix')).toContainText('Lanczos × 1.5 · denoising strength 0.4 · 12 steps')
  await reading(page).getByRole('button', { name: 'Use its settings' }).click()
  await expect(notice(page)).toContainText('Hires fix')
  // The form shows the variation, and what it makes is asked for with all of it.
  await page.getByRole('button', { name: /^Generation settings/ }).first().click()
  await expect(page.getByLabel('Variation seed', { exact: true })).toHaveValue('99')
  await expect(page.getByRole('spinbutton', { name: 'Variation strength (empty: none)' })).toHaveValue('0.2')
  await expect.poll(async () => { const { scale, denoise, upscaler, hires_steps } = await finish(request); return { scale, denoise, upscaler, hires_steps } }).toEqual({ scale: 1.5, denoise: 0.4, upscaler: 'Lanczos', hires_steps: 12 })
  // The variation is gone from the form when the strength is emptied; its fields stay open.
  await page.getByRole('spinbutton', { name: 'Variation strength (empty: none)' }).fill('')
  await page.getByRole('spinbutton', { name: 'Variation strength (empty: none)' }).press('Enter')
  await expect(page.getByRole('spinbutton', { name: 'Variation strength (empty: none)' })).toHaveValue('')
  await expect(page.getByRole('button', { name: 'Variation', exact: true })).toBeVisible()
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await expect.poll(async () => { const now = await finish(request); return [now.scale, now.denoise, now.hires_steps ?? 0] }).toEqual([before.scale, before.denoise, before.hires_steps ?? 0])
})

test('[GEN-234] the Clip skip, the VAE and the Distilled CFG of one file do not stay for the next', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  const plain = 'a harbour at dawn\nNegative prompt: blurry\nSteps: 20, Sampler: Euler a, Schedule type: Karras, CFG scale: 6.5, Seed: 7, Size: 512x768, Model: harbour_xl'
  await read(page, png('parameters', `${plain}, Clip skip: 2, Distilled CFG Scale: 3.5, Version: v1.10.1`))
  await reading(page).getByRole('button', { name: 'Use its settings' }).click()
  await page.getByRole('button', { name: /^Generation settings/ }).first().click()
  const skip = page.getByRole('spinbutton', { name: /^Clip skip/ })
  await expect(skip).toHaveValue('2')
  await page.keyboard.press('Escape')
  await read(page, png('parameters', `${plain}, Version: v1.10.1`))
  await expect(row(page, 'Clip skip')).toContainText('the model’s')
  await expect(row(page, 'Distilled CFG')).toContainText('the model’s')
  await reading(page).getByRole('button', { name: 'Use its settings' }).click()
  await page.getByRole('button', { name: /^Generation settings/ }).first().click()
  await expect(skip).toHaveValue('0')
})

test('[GEN-235] the variation seed is found beside the seed; opening it changes nothing', async ({ page, request }) => {
  await open(page)
  await goTo(page, 'Generate')
  await page.locator('textarea').first().fill('a harbour')
  await page.getByRole('button', { name: /^Generation settings/ }).first().click()
  const second = page.getByLabel('Variation seed', { exact: true })
  const strength = page.getByRole('spinbutton', { name: 'Variation strength (empty: none)' })
  // The pin of the field lies beside the word, not on it.
  const [word, pin] = [await page.getByRole('button', { name: 'Variation', exact: true }).boundingBox(), await page.getByRole('button', { name: 'Pin: Seed' }).boundingBox()]
  expect(word!.x + word!.width).toBeLessThanOrEqual(pin!.x)
  await page.getByRole('button', { name: 'Variation', exact: true }).click()
  await expect(strength).toHaveValue('')
  const sent = async (from: typeof second) => {
    const [asked] = await Promise.all([page.waitForRequest((one) => one.url().endsWith('/nyxdiffusion/sheet')), from.press('Control+Enter')])
    await settled(request)
    const { variation, subseed } = asked.postDataJSON().request
    return [variation, subseed === undefined ? undefined : Number(subseed)]
  }
  await second.fill('99')
  await second.press('Tab')
  expect(await sent(second)).toEqual([undefined, undefined])
  await strength.fill('0.3')
  await strength.press('Tab')
  expect(await sent(strength)).toEqual([0.3, 99])
  // Emptied, the fields stay to be used again, and fold at one press.
  await strength.fill('')
  await strength.press('Enter')
  await expect(second).toHaveValue('99')
  await page.getByRole('button', { name: 'Variation', exact: true }).click()
  await expect(second).toHaveCount(0)
})

test('[GEN-202] a variation set in the form is made and kept with the picture under its own seed', async ({ page, request }) => {
  const answer = await request.post('/nyxdiffusion/sheet', { data: { request: { prompt: 'a harbour', width: 512, height: 512, steps: 4, cfg: 5, seed: 7, count: 2, variation: 0.2, subseed: 99 } } })
  expect(answer.ok()).toBe(true)
  await settled(request)
  const [sheet] = await sheets(request)
  // As A1111 counts: the seed stays, the variation seed goes on.
  expect((sheet.pictures as unknown as { params: Record<string, unknown> }[]).map((picture) => [Number(picture.params.seed), Number(picture.params.subseed), picture.params.variation])).toEqual([[7, 99, 0.2], [7, 100, 0.2]])
  await open(page)
  await page.getByLabel('What the middle shows').getByRole('radio', { name: /Results/ }).click()
  await expect(page.getByRole('button', { name: /^Seed 7\b/ }).first()).toBeVisible()
})

test('[GEN-203] pictures of SwarmUI and InvokeAI are named, their LoRAs stand apart, and what is not here is said', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  const swarm = { sui_image_params: { prompt: 'a harbour at dawn', negativeprompt: 'blurry', model: 'harbour_xl', seed: 7, steps: 24, cfgscale: 6.5, width: 832, height: 1216, sampler: 'euler_ancestral', scheduler: 'karras', loras: ['Ink'], loraweights: ['0.75'], swarm_version: '0.9.6.4' } }
  await read(page, png('parameters', JSON.stringify(swarm)))
  await expect(reading(page).getByText('SwarmUI', { exact: true })).toBeVisible()
  await expect(row(page, 'Prompt')).toContainText('a harbour at dawn')
  await expect(row(page, 'LoRAs')).toContainText('Ink 0.75')
  await expect(row(page, 'LoRAs')).toContainText('⚠ not here')
  await page.keyboard.press('Escape')
  const invoke = { generation_mode: 'sdxl_img2img', positive_prompt: '("a harbour", "a storm").blend(0.7, 0.3)', negative_prompt: '', positive_style_prompt: 'oil painting', width: 832, height: 1216, seed: 7, cfg_scale: 6.5, steps: 24, scheduler: 'euler_a', strength: 0.6, model: { name: 'harbour_xl', base: 'sdxl', type: 'main' }, app_version: '5.6.0' }
  await read(page, png('invokeai_metadata', JSON.stringify(invoke)))
  await expect(reading(page).getByText('InvokeAI', { exact: true })).toBeVisible()
  await expect(row(page, 'Prompt')).toContainText('.blend() and .swap() of InvokeAI are left as written')
  await expect(row(page, 'From a picture')).toContainText('It was made from another picture')
  await expect(row(page, 'From a picture').getByRole('button', { name: 'Take' })).toHaveCount(0)
})

test('[GEN-214] a model found by its hash alone, of a file that names none, is offered with the rest', async ({ page, request }) => {
  const { models } = await (await request.get('/nyxdiffusion/options')).json()
  const found = models[models.length - 1] as string
  // The hashes of the checkpoints here are the server's own matter (GEN-211): its answer is given.
  await page.route('**/picture/read*', async (route) => {
    const answer = await route.fetch()
    const said = await answer.json()
    await route.fulfill({ response: answer, json: { ...said, host: { ...said.host, model: { here: true, name: found } }, take: { ...said.take, model: found } } })
  })
  await open(page)
  await goTo(page, 'Generate')
  await read(page, png('parameters', A1111.replace('Model: harbour_xl', 'Model hash: 0123456789')))
  await expect(row(page, 'Model')).toContainText(found.split(/[\\/]/).pop()!.replace(/\.\w+$/, ''))
})
