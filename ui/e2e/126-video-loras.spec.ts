import fs from 'node:fs'
import { dirname, join, resolve } from 'node:path'

import { expect, test, type Page } from '@playwright/test'

import { goTo, newestFilm, notice, open, settled } from './helpers'

// The user's own LoRAs in the Video station: the shelf, the chips and the tags of Generate, over the prompt of the video.

const PORT = process.env.NYXD_E2E_PORT ?? '7871'
const RUN = process.env.NYXD_E2E_RUN ?? resolve('e2e', PORT === '7871' ? '.run' : `.run-${PORT}`)
const FOLDER = join(RUN, 'models', 'loras', 'film')
const WAN = 'diffusion_model.blocks.0.self_attn.q.lora_A.weight'
const FILES: [name: string, tensor: string, shape: number[], side?: object][] = [
  ['paper boats', 'diffusion_model.blocks.0.attn.qkv_proj.lora_A.weight', [16, 5376], { 'activation text': 'paper boat, folded paper', 'preferred weight': 0.7 }],
  ['mist_high_noise', WAN, [16, 5120]],
  ['mist_low_noise', WAN, [16, 5120]],
  ['alone_high_noise', WAN, [16, 5120]],
  ['rain for wan', WAN, [16, 5120]],
]
const PAIR = 'fake-wan2.2_i2v_14B (high + low noise)'

test.beforeAll(() => {
  for (const [name, tensor, shape, side] of FILES) {
    const header = Buffer.from(JSON.stringify({ [tensor]: { dtype: 'F16', shape, data_offsets: [0, 0] } }))
    const length = Buffer.alloc(8)
    length.writeBigUInt64LE(BigInt(header.length))
    const path = join(FOLDER, `${name}.safetensors`)
    fs.mkdirSync(dirname(path), { recursive: true })
    fs.writeFileSync(path, Buffer.concat([length, header]))
    if (side) fs.writeFileSync(join(FOLDER, `${name}.json`), JSON.stringify(side))
  }
})
test.afterAll(() => fs.rmSync(FOLDER, { recursive: true, force: true }))
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

const form = (page: Page) => page.getByRole('complementary', { name: 'Video to make' })
const prompt = (page: Page) => form(page).getByRole('textbox', { name: 'Prompt', exact: true })
const block = (page: Page) => form(page).getByRole('region', { name: 'LoRAs' })
const chip = (page: Page, name: string) => block(page).locator('li').filter({ hasText: name })
const tile = (page: Page, name: string) => page.getByRole('main', { name: 'Choose LoRAs' }).getByRole('button', { name, exact: true })
const chosen = (page: Page) => page.getByRole('complementary', { name: 'Chosen video' })

async function station(page: Page, words: string, model = 'fake-video.safetensors') {
  await page.addInitScript(([words, model]) => {
    if (sessionStorage.getItem('form-put')) return
    sessionStorage.setItem('form-put', '1')
    localStorage.setItem('nyxdiffusion.video.form', JSON.stringify({ model, prompt: words, seconds: 1, fast: true }))
  }, [words, model])
  await open(page)
  await goTo(page, 'Video')
}

test('[VIDEO-097] a LoRA is chosen as for pictures, sent, kept with the video and taken again', async ({ page, request }) => {
  await station(page, 'a calm lake')
  await expect(block(page).locator('li')).toHaveCount(0)
  await block(page).getByRole('button', { name: 'Choose LoRAs' }).click()
  // The ones for this model first, the rest folded and said why.
  await expect(tile(page, 'paper boats')).toBeVisible()
  await expect(page.getByRole('main', { name: 'Choose LoRAs' }).getByText(/^Do not fit this video model \(\d+\)/)).toBeVisible()
  await expect(tile(page, 'rain for wan')).toHaveCount(0)
  await tile(page, 'paper boats').click()
  const about = page.getByRole('complementary', { name: 'The chosen model' })
  await expect(about).toContainText('Made for the video model in use.')
  await expect(page.getByRole('button', { name: 'SDXL family' })).toHaveCount(0)
  await about.getByRole('button', { name: 'Use it' }).click()
  if (process.env.NYXD_SHOT) await page.screenshot({ path: `${process.env.NYXD_SHOT}/film-choose.png` })
  await expect(prompt(page)).toHaveValue(/^a calm lake, <lora:paper boats:0\.7>, paper boat/)
  await expect(chip(page, 'paper boats')).toHaveCount(1)
  await page.getByRole('button', { name: 'Back to videos' }).click()
  await expect(page.getByRole('main', { name: 'Videos' })).toBeVisible()

  // Its weight in the chip; no weights by block and none over the steps, which a video does not take.
  await chip(page, 'paper boats').getByRole('button').first().click()
  const settings = page.getByRole('dialog', { name: 'paper boats: its weight and trigger words' })
  await expect(settings).toBeVisible()
  await expect(settings.getByText(/by block|over the steps/i)).toHaveCount(0)
  await page.keyboard.press('Escape')
  await prompt(page).fill('a calm lake, <lora:paper boats:-0.5>, paper boat')
  // The answer, not the question: else settled() may look before the job is there.
  const asked = page.waitForResponse((one) => one.request().method() === 'POST' && one.url().endsWith('/nyxdiffusion/video'))
  await form(page).getByRole('button', { name: /^Generate 1 video/ }).click()
  expect((await asked).request().postDataJSON().prompt).toBe('a calm lake, <lora:paper boats:-0.5>, paper boat')
  await settled(request)
  const { sheets } = await (await request.get('/nyxdiffusion/videos')).json()
  expect(sheets[0].pictures[0].params.loras_on).toEqual([{ name: 'paper boats', weight: -0.5, files: ['paper boats'] }])
  await (await newestFilm(page, request)).click()
  await expect(chosen(page).locator('dl')).toContainText('LoRApaper boats -0.50')
  if (process.env.NYXD_SHOT) await page.screenshot({ path: `${process.env.NYXD_SHOT}/film-chosen.png` })

  // In full: the same LoRA.
  const finishing = page.waitForResponse((answer) => answer.url().endsWith('/video/finish'))
  await chosen(page).getByRole('button', { name: 'Regenerate with all steps', exact: true }).click()
  expect((await finishing).ok()).toBe(true)
  await settled(request)

  // And back into the form, from another prompt.
  await prompt(page).fill('something else')
  await expect(block(page).locator('li')).toHaveCount(0)
  await chosen(page).getByRole('button', { name: 'Use its prompt and settings' }).click()
  await expect(prompt(page)).toHaveValue('a calm lake, <lora:paper boats:-0.5>, paper boat')
  await expect(chip(page, 'paper boats')).toHaveCount(1)
  // Taken off: its tag and its own words go, those of the user stay.
  await chip(page, 'paper boats').getByRole('button', { name: /^Remove/ }).click()
  await expect(prompt(page)).toHaveValue(/^a calm lake/)
  await expect(prompt(page)).not.toHaveValue(/lora/)
  await page.reload()
  await goTo(page, 'Video')
  await expect(prompt(page)).toHaveValue(/^a calm lake/)
})

test('[VIDEO-098] a tag typed by hand is a chip, and Generate keeps LoRAs of its own', async ({ page }) => {
  await station(page, '')
  await prompt(page).fill('a pond <lora:paper boats:1>')
  await expect(chip(page, 'paper boats')).toHaveCount(1)
  await prompt(page).blur()
  await expect(prompt(page)).toHaveValue(/<lora:paper boats:1>, paper boat/) // its first trigger words, as in Generate
  await expect(form(page).getByText('does nothing in a video')).toHaveCount(0)
  await goTo(page, 'Generate')
  await expect(page.locator('aside').getByText('paper boats')).toHaveCount(0)
  await goTo(page, 'Video')
  await expect(chip(page, 'paper boats')).toHaveCount(1)
})

test('[VIDEO-099] on Wan 2.2 a LoRA of two files says which half gets what', async ({ page }) => {
  await station(page, 'a street <lora:mist_low_noise:1> <lora:alone_high_noise:1> <lora:rain for wan:1>', PAIR)
  const says = async (name: string, words: string) => {
    await chip(page, name).getByRole('button').first().click()
    await expect(page.getByRole('dialog', { name: `${name}: its weight and trigger words` })).toContainText(words)
    await page.keyboard.press('Escape')
  }
  await says('mist_low_noise', 'On the low noise half; mist_high_noise goes on the other one with the same weight.')
  await says('rain for wan', 'On both halves of the model: its name does not say high or low noise.')
  // One without its other file is said in sight, not only in the chip.
  await expect(block(page).getByRole('status')).toHaveText('alone_high_noise: On the high noise half alone. The file for the other half is not here: alone_low_noise')
  await prompt(page).fill('a street <lora:mist_low_noise:1> <lora:mist_high_noise:0.5>')
  await says('mist_low_noise', 'On the low noise half.')
  await expect(block(page).getByRole('status')).toHaveCount(0)
})

test('[VIDEO-100] what does not work is said: another model, a weight over the steps, a LoRA that is gone', async ({ page }) => {
  await station(page, 'a street <lora:rain for wan:1>')
  const says = async (name: string, words: string) => {
    await chip(page, name).getByRole('button').first().click()
    await expect(page.getByRole('dialog', { name: `${name}: its weight and trigger words` })).toContainText(words)
    await page.keyboard.press('Escape')
  }
  await says('rain for wan', 'not for the video model in use')
  await prompt(page).fill('a street <lora:paper boats:1@0.5,0@1>')
  await says('paper boats', 'A video takes one weight for the whole LoRA')
  await prompt(page).fill('a street <lora:paper boats:40>')
  await says('paper boats', 'Its weight is not a number from -10 to 10.')
  await prompt(page).fill('a street <lora:no such one:1>')
  await form(page).getByRole('button', { name: /^Generate 1 video/ }).click()
  await expect(form(page).getByRole('alert')).toHaveText('The LoRA no such one is not here: put it in the loras folder, or take it out of the prompt.')

  // Taken from a video whose LoRA is gone: named.
  await page.route('**/nyxdiffusion/videos', async (route) => {
    const answer = await (await route.fetch()).json()
    const film = answer.sheets.flatMap((sheet: { pictures: { params: { model?: string } }[] }) => sheet.pictures).find((one: { params: { model?: string } }) => one.params.model === 'fake-video.safetensors')
    answer.sheets = [{ ...answer.sheets[0], pictures: [{ ...film, params: { ...film.params, prompt: 'a pier <lora:lost one:1>', loras_on: [{ name: 'lost one', weight: 1, files: ['lost one'], half: 'low', missing: 'x', layers: [3, 8] }] } }] }]
    await route.fulfill({ json: answer })
  })
  await page.reload()
  await goTo(page, 'Video')
  await page.locator('[data-film]').first().click()
  await expect(chosen(page).locator('dl')).toContainText('low noise half only')
  await expect(chosen(page).locator('dl')).toContainText('3 of its 8 layers fit')
  await chosen(page).getByRole('button', { name: 'Use its prompt and settings' }).click()
  await expect(notice(page)).toContainText('No longer here: LoRA lost one.')
})

for (const [code, back, says] of [
  ['en', 'Back to videos', 'On the high noise half alone.'],
  ['ru', 'Назад к видео', 'Только на половину high noise.'],
  ['zh-CN', '返回视频', '仅应用于 high noise 半边。'],
] as const)
  test(`[VIDEO-101] in the smallest window nothing is cut off: ${code}`, async ({ page }) => {
    await page.setViewportSize({ width: 1000, height: 700 })
    await page.addInitScript(([code, model]) => {
      localStorage.setItem('nyxdiffusion.language', code)
      sessionStorage.setItem('nyxdiffusion.begun', '1'); localStorage.setItem('nyxdiffusion.station', JSON.stringify({ station: 'video' }))
      localStorage.setItem('nyxdiffusion.video.form', JSON.stringify({ model, prompt: 'a street <lora:alone_high_noise:1> <lora:rain for wan:0.6>' }))
    }, [code, PAIR])
    for (const scheme of ['dark', 'light'] as const) {
      await page.addInitScript((scheme) => localStorage.setItem('nyxdiffusion.theme', scheme), scheme)
      await page.goto('/nyxdiffusion/ui')
      await expect(page.locator('html')).toHaveClass(scheme === 'dark' ? /dark/ : /^(?!.*dark)/)
      const aside = page.locator('aside').filter({ has: page.locator('textarea') }).first()
      await expect(aside.getByRole('status')).toContainText(says)
      expect(await aside.evaluate((one) => one.scrollWidth - one.clientWidth)).toBeLessThanOrEqual(0)
      await aside.locator('button[aria-pressed]').filter({ hasText: 'LoRA' }).click()
      await expect(page.locator('[data-model-file="film/rain for wan.safetensors"]')).toBeVisible()
      if (process.env.NYXD_SHOT) await page.screenshot({ path: `${process.env.NYXD_SHOT}/film-loras-${code}-${scheme}.png` })
      const leave = page.getByRole('button', { name: back, exact: true })
      await expect(leave).toBeInViewport()
      await leave.click()
      if (process.env.NYXD_SHOT) await page.screenshot({ path: `${process.env.NYXD_SHOT}/film-form-${code}-${scheme}.png` })
    }
  })
