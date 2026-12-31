import { expect, test, type Page } from '@playwright/test'

import { goTo, open } from './helpers'
import { unclear } from './look'

/* Qwen-Image: what a model of this family cannot do is said by its name, the LoRAs of Qwen-Image-Edit are
 * offered as ones that may work, and its set says what it needs. The fake engine has no such model: its
 * family, two LoRAs and the set are given here. */

test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

const GB = 1024 ** 3
const file = (name: string, size: number, here = false) => ({ name, folder: 'models', size, here, path: '', page: 'https://huggingface.co/a/b' })

async function play(page: Page) {
  await page.route('**/nyxdiffusion/options', async (route) => {
    const answer = await route.fetch()
    const options = await answer.json()
    // Whichever checkpoint an earlier test left chosen is of this family.
    options.modelDefaults = Object.fromEntries(options.models.map((name: string) => [name, { ...options.modelDefaults?.[name], family: 'qwenimage' }]))
    await route.fulfill({ response: answer, json: options })
  })
  await page.route(/\/nyxdiffusion\/references(\?|$)/, async (route) => {
    const answer = await route.fetch()
    await route.fulfill({ response: answer, json: { ...(await answer.json()), ways: [] } })
  })
  await page.route(/\/nyxdiffusion\/models(\?|$)/, async (route) => {
    const answer = await route.fetch()
    const text = JSON.stringify(await answer.json(), (_key, one) => {
      if (!one || typeof one !== 'object') return one
      if (/knight_girl/.test(String(one.file))) return { ...one, base: 'Qwen-Image', line: '' }
      return /pony_look/.test(String(one.file)) ? { ...one, base: 'Qwen-Image-Edit', line: '' } : one
    })
    await route.fulfill({ response: answer, body: text })
  })
}

test('[MODEL-169] Qwen-Image is called by its name where it cannot follow a reference', async ({ page }) => {
  await play(page)
  await open(page)
  await goTo(page, 'Generate')
  await page.getByRole('navigation', { name: 'Style packs' }).getByRole('button', { name: /^Reference images/ }).click()
  await expect(page.getByText('This model cannot follow reference images.')).toBeVisible()
  await expect(page.getByTitle(/^No ControlNet model for Qwen-Image is installed\./).first()).toBeVisible()
  await expect(page.getByText(/qwenimage/)).toHaveCount(0)
})

test('[MODEL-170] a LoRA of Qwen-Image-Edit stands under what may work, one of another architecture apart', async ({ page }) => {
  await play(page)
  await open(page)
  await goTo(page, 'Generate')
  await page.getByRole('navigation', { name: 'Style packs' }).getByRole('button', { name: /^LoRAs/ }).click()
  const tile = (name: string) => page.locator('main').getByRole('button', { name, exact: true })
  await expect(tile('knight_girl')).toBeVisible()
  await expect(tile('pony_look')).toHaveCount(0)
  await page.getByRole('button', { name: /^Of another family, .*\(1\)/ }).click()
  await expect(tile('pony_look')).toBeVisible()
  await expect(page.getByRole('button', { name: /^Do not fit this checkpoint \(\d+\)/ })).toBeVisible()
})

const PLACES = {
  en: { settings: 'Settings', models: 'Optional models', says: ['Qwen-Image 2512: pictures from words', '50 steps', 'Apache-2.0', '19.0 GB', '16 GB', '32 GB'] },
  ru: { settings: 'Настройки', models: 'Дополнительные модели', says: ['Qwen-Image 2512: картинки по описанию', '50 шагов'] },
  'zh-CN': { settings: '设置', models: '可选模型', says: ['Qwen-Image 2512：文字生成图片', '50 步'] },
}
for (const colorScheme of ['dark', 'light'] as const)
  for (const [locale, place] of Object.entries(PLACES))
    test(`[MODEL-171] its set says the memory it needs and that it is slow (${colorScheme}, ${locale})`, async ({ page }, info) => {
      await page.addInitScript(([theme, language]) => {
        localStorage.setItem('nyxdiffusion.theme', theme)
        localStorage.setItem('nyxdiffusion.language', language)
      }, [colorScheme, locale])
      const files = [file('qwen_2.5_vl_7b_fp8_scaled.safetensors', 9 * GB, true), file('qwen_image_vae.safetensors', GB / 4, true), file('qwen_image_2512_fp8_e4m3fn.safetensors', 19 * GB)]
      await page.route('**/nyxdiffusion/kits', (route) => route.fulfill({ json: { kits: [
        { id: 'qwen-image', name: 'Qwen-Image 2512', license: 'Apache-2.0', size: 28.25 * GB, missing: 19 * GB, ready: false, memory: 16, ram: 32, files },
      ] } }))
      await page.route('**/nyxdiffusion/civitai/downloads', (route) => route.fulfill({ json: { jobs: [] } }))
      await page.setViewportSize({ width: 1000, height: 700 })
      await page.goto('/nyxdiffusion/ui')
      await page.locator('nav').first().getByRole('button', { name: place.settings, exact: true }).click()
      await page.getByRole('navigation', { name: place.settings, exact: true }).getByRole('button', { name: place.models }).click()
      const card = page.locator('[data-kit="qwen-image"]')
      for (const words of place.says) await expect(card).toContainText(words)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
      await card.scrollIntoViewIfNeeded()
      await expect.poll(() => unclear(page)).toEqual([]) // the page fades in
      await page.screenshot({ path: info.outputPath(`${colorScheme}-${locale}.png`) })
    })
