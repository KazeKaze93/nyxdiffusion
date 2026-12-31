import { expect, test, type Page } from '@playwright/test'

import { goTo, open } from './helpers'
import { unclear } from './look'

/* Ideogram 4: its LoRAs stand for it and those of another model do not; its set says the memory it
 * needs; the prompt can be left as it is written, and the caption the model read is told. The fake engine has no such model: its family, two LoRAs and the set
 * are given here. */

test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

const GB = 1024 ** 3
const file = (name: string, size: number, here = false) => ({ name, folder: 'models', size, here, path: '', page: 'https://huggingface.co/a/b' })

async function play(page: Page, family = 'ideogram4') {
  await page.route('**/nyxdiffusion/options', async (route) => {
    const answer = await route.fetch()
    const options = await answer.json()
    options.modelDefaults = { ...options.modelDefaults, [options.model]: { ...options.modelDefaults?.[options.model], family, guidance: 3.5 } }
    options.sampledAs = { shifts: {}, prediction: true, guided: ['flux1'], captioned: ['ideogram4'], ownSchedule: ['flux2klein', 'ideogram4'], noNegative: ['ideogram4'], noWeights: ['ideogram4', 'zimage'] }
    await route.fulfill({ response: answer, json: options })
  })
  await page.route(/\/nyxdiffusion\/models(\?|$)/, async (route) => {
    const answer = await route.fetch()
    const text = JSON.stringify(await answer.json(), (_key, one) => {
      if (!one || typeof one !== 'object') return one
      if (/knight_girl/.test(String(one.file))) return { ...one, base: 'Ideogram 4', line: '' }
      return /pony_look/.test(String(one.file)) ? { ...one, base: 'FLUX.1', line: '' } : one
    })
    await route.fulfill({ response: answer, body: text })
  })
}

test('[MODEL-218] a LoRA of Ideogram 4 stands for it, one of FLUX.1 does not', async ({ page }) => {
  await play(page)
  await open(page)
  await goTo(page, 'Generate')
  await page.getByRole('navigation', { name: 'Style packs' }).getByRole('button', { name: /^LoRAs/ }).click()
  const tile = (name: string) => page.locator('main').getByRole('button', { name, exact: true })
  await expect(tile('knight_girl')).toBeVisible()
  await expect(tile('pony_look')).toHaveCount(0)
  await expect(page.getByRole('button', { name: /^Do not fit this checkpoint \(\d+\)/ })).toBeVisible()
})

test('[MODEL-254] what the model has no use for is said in the form: a negative prompt, weights, Schedule type', async ({ page }) => {
  const words = page.getByLabel('Prompt', { exact: true }).first()
  const [weights, negative] = [page.getByText('This model does not read weights'), page.getByText('This model does not read a negative prompt.')]
  for (const [family, reads] of [['ideogram4', false], ['anima', true]] as const) {
    await page.unrouteAll({ behavior: 'ignoreErrors' })
    await play(page, family)
    await open(page)
    await goTo(page, 'Generate')
    await words.fill('a lighthouse at (7:30), (small) boats')
    await expect(weights).toHaveCount(0)
    await words.fill('a (lighthouse:1.3)')
    await page.getByLabel('Negative prompt', { exact: true }).fill('rain')
    await expect(weights).toHaveCount(reads ? 0 : 1)
    await expect(negative).toHaveCount(reads ? 0 : 1)
    await page.getByRole('button', { name: /^Generation settings/ }).first().click()
    await expect(page.getByRole('combobox', { name: 'Sampler' })).toBeVisible()
    await expect(page.getByRole('combobox', { name: 'Schedule type' })).toHaveCount(reads ? 1 : 0)
    await expect(page.getByText('This model has a schedule of its own.')).toHaveCount(reads ? 0 : 1)
    // An axis of it would give equal pictures.
    await goTo(page, 'X/Y/Z plot')
    await page.getByRole('combobox', { name: 'X axis' }).click()
    await page.getByRole('option', { name: 'Schedule type' }).click()
    await expect(page.getByText('Schedule type changes nothing.')).toHaveCount(reads ? 0 : 1)
  }
})

test('[MODEL-221] the prompt can be left as it is written: with this model only, and it is sent', async ({ page }) => {
  await play(page)
  await open(page)
  await goTo(page, 'Generate')
  await page.getByLabel('Prompt', { exact: true }).first().fill('a lighthouse at dusk')
  await page.getByRole('button', { name: /^Generation settings/ }).first().click()
  const one = page.getByRole('switch', { name: 'Prompt as written' })
  await expect(one).not.toBeChecked()
  await one.click()
  await expect(one).toBeChecked()
  const sent = page.waitForRequest((request) => request.url().endsWith('/sheet') && request.method() === 'POST')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: /^Generate / }).click()
  expect((await sent).postDataJSON().request.asWritten).toBe(true)
})

test('[MODEL-221] another model has no such switch', async ({ page }) => {
  await play(page, 'flux1')
  await open(page)
  await goTo(page, 'Generate')
  await page.getByRole('button', { name: /^Generation settings/ }).first().click()
  await expect(page.getByLabel('Distilled CFG').first()).toBeVisible()
  await expect(page.getByRole('switch', { name: 'Prompt as written' })).toHaveCount(0)
})

const PLACES = {
  en: { settings: 'Settings', models: 'Optional models', says: ['Ideogram 4: pictures from words', 'refuses some prompts, harmless ones too', '26.6 GB', '16 GB', 'Ideogram Non-Commercial'] },
  ru: { settings: 'Настройки', models: 'Дополнительные модели', says: ['Ideogram 4: картинки по описанию', 'Не для коммерческого использования'] },
  'zh-CN': { settings: '设置', models: '可选模型', says: ['Ideogram 4：文字生成图片', '不可商用'] },
}
for (const colorScheme of ['dark', 'light'] as const)
  for (const [locale, place] of Object.entries(PLACES))
    test(`[MODEL-219] its set says what it is and the memory it needs (${colorScheme}, ${locale})`, async ({ page }, info) => {
      await page.addInitScript(([theme, language]) => {
        localStorage.setItem('nyxdiffusion.theme', theme)
        localStorage.setItem('nyxdiffusion.language', language)
      }, [colorScheme, locale])
      const files = [file('ideogram4_int8_convrot.safetensors', 8.9 * GB), file('ideogram4_unconditional_int8_convrot.safetensors', 8.9 * GB), file('qwen3vl_8b_int8_convrot.safetensors', 8.8 * GB), file('flux2-vae.safetensors', 0.3 * GB, true)]
      await page.route('**/nyxdiffusion/kits', (route) => route.fulfill({ json: { kits: [
        { id: 'ideogram', name: 'Ideogram 4', license: 'Ideogram Non-Commercial Model Agreement', size: 26.9 * GB, missing: 26.6 * GB, ready: false, memory: 16, ram: 32, files },
      ] } }))
      await page.route('**/nyxdiffusion/civitai/downloads', (route) => route.fulfill({ json: { jobs: [] } }))
      await page.setViewportSize({ width: 1000, height: 700 })
      await page.goto('/nyxdiffusion/ui')
      await page.locator('nav').first().getByRole('button', { name: place.settings, exact: true }).click()
      await page.getByRole('navigation', { name: place.settings, exact: true }).getByRole('button', { name: place.models }).click()
      const card = page.locator('[data-kit="ideogram"]')
      for (const words of place.says) await expect(card).toContainText(words)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
      await card.scrollIntoViewIfNeeded()
      await expect.poll(() => unclear(page)).toEqual([]) // the page fades in
      await page.screenshot({ path: info.outputPath(`${colorScheme}-${locale}.png`) })
    })

const PLACES_46 = {
  en: { settings: 'Settings', models: 'Optional models', says: ['Ideogram 4.6: pictures from words, and changes to them', 'less than a million US dollars', '17.7 GB', '16 GB', 'accepted the licence'] },
  ru: { settings: 'Настройки', models: 'Дополнительные модели', says: ['Ideogram 4.6: картинки по описанию и их правка', 'меньше миллиона долларов'] },
  'zh-CN': { settings: '设置', models: '可选模型', says: ['Ideogram 4.6：文字生成图片并编辑图片', '低于一百万美元'] },
}
for (const colorScheme of ['dark', 'light'] as const)
  for (const [locale, place] of Object.entries(PLACES_46))
    test(`[MODEL-230] the set of 4.6 says its terms and that it edits (${colorScheme}, ${locale})`, async ({ page }, info) => {
      await page.addInitScript(([theme, language]) => {
        localStorage.setItem('nyxdiffusion.theme', theme)
        localStorage.setItem('nyxdiffusion.language', language)
      }, [colorScheme, locale])
      const files = [file('ideogram_4.6_int8_convrot.safetensors', 8.9 * GB), file('qwen3vl_8b_int8_convrot.safetensors', 8.8 * GB), file('flux2-vae.safetensors', 0.3 * GB, true)]
      await page.route('**/nyxdiffusion/kits', (route) => route.fulfill({ json: { kits: [
        { id: 'ideogram46', name: 'Ideogram 4.6', license: 'Ideogram 4.6 Non-Commercial', gated: true, size: 18 * GB, missing: 17.7 * GB, ready: false, memory: 16, files },
      ] } }))
      await page.route('**/nyxdiffusion/civitai/downloads', (route) => route.fulfill({ json: { jobs: [] } }))
      await page.setViewportSize({ width: 1000, height: 700 })
      await page.goto('/nyxdiffusion/ui')
      await page.locator('nav').first().getByRole('button', { name: place.settings, exact: true }).click()
      await page.getByRole('navigation', { name: place.settings, exact: true }).getByRole('button', { name: place.models }).click()
      const card = page.locator('[data-kit="ideogram46"]')
      for (const words of place.says) await expect(card).toContainText(words)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
      await card.scrollIntoViewIfNeeded()
      await expect.poll(() => unclear(page)).toEqual([]) // the page fades in
      await page.screenshot({ path: info.outputPath(`46-${colorScheme}-${locale}.png`) })
    })
