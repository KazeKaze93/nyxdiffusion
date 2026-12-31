import { expect, test, type Page } from '@playwright/test'

import { goTo, open } from './helpers'
import { unclear } from './look'

/* FLUX.3 klein: the LoRAs of its family stand for the usual file and for the base, those of FLUX.2 do not,
 * and its set says the terms and the memory. The fake engine has no such model: its family, two LoRAs and
 * the set are given here. */

test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

const GB = 1024 ** 3
const file = (name: string, size: number, here = false) => ({ name, folder: 'models', size, here, path: '', page: 'https://huggingface.co/a/b' })

async function play(page: Page, family = 'flux3klein') {
  await page.route('**/nyxdiffusion/options', async (route) => {
    const answer = await route.fetch()
    const options = await answer.json()
    // Whichever checkpoint an earlier test left chosen is of this family.
    options.modelDefaults = Object.fromEntries(options.models.map((name: string) => [name, { ...options.modelDefaults?.[name], family }]))
    await route.fulfill({ response: answer, json: options })
  })
  await page.route(/\/nyxdiffusion\/models(\?|$)/, async (route) => {
    const answer = await route.fetch()
    const text = JSON.stringify(await answer.json(), (_key, one) => {
      if (!one || typeof one !== 'object') return one
      if (/knight_girl/.test(String(one.file))) return { ...one, base: 'FLUX.3', line: '' }
      return /pony_look/.test(String(one.file)) ? { ...one, base: 'FLUX.2', line: '' } : one
    })
    await route.fulfill({ response: answer, body: text })
  })
}

for (const family of ['flux3klein', 'flux3kleinbase'])
  test(`[MODEL-185] a LoRA of FLUX.3 klein stands for ${family}, one of FLUX.2 does not`, async ({ page }) => {
    await play(page, family)
    await open(page)
    await goTo(page, 'Generate')
    await page.getByRole('navigation', { name: 'Style packs' }).getByRole('button', { name: /^LoRAs/ }).click()
    const tile = (name: string) => page.locator('main').getByRole('button', { name, exact: true })
    await expect(tile('knight_girl')).toBeVisible()
    await expect(tile('pony_look')).toHaveCount(0)
    await expect(page.getByRole('button', { name: /^Do not fit this checkpoint \(\d+\)/ })).toBeVisible()
    await expect(page.getByText(/flux3klein/)).toHaveCount(0)
  })

const PLACES = {
  en: { settings: 'Settings', models: 'Optional models', says: ['FLUX.3 klein: pictures from words, and changes to them', 'The licence limits commercial use', '9.9 GB', '12 GB', 'accepted the licence'] },
  ru: { settings: 'Настройки', models: 'Дополнительные модели', says: ['FLUX.3 klein: картинки по описанию и их правка', 'Лицензия ограничивает'] },
  'zh-CN': { settings: '设置', models: '可选模型', says: ['FLUX.3 klein：文字生成图片并编辑图片', '许可证限制商业用途'] },
}
for (const colorScheme of ['dark', 'light'] as const)
  for (const [locale, place] of Object.entries(PLACES))
    test(`[MODEL-186] its set says its terms and the memory it needs (${colorScheme}, ${locale})`, async ({ page }, info) => {
      await page.addInitScript(([theme, language]) => {
        localStorage.setItem('nyxdiffusion.theme', theme)
        localStorage.setItem('nyxdiffusion.language', language)
      }, [colorScheme, locale])
      const files = [file('qwen3vl_4b_int8_convrot.safetensors', 4.5 * GB), file('flux2-vae.safetensors', 0.3 * GB, true), file('flux3-image-klein-int8-convrot.safetensors', 5.4 * GB)]
      await page.route('**/nyxdiffusion/kits', (route) => route.fulfill({ json: { kits: [
        { id: 'flux3-klein', name: 'FLUX.3 klein', license: 'FLUX Kommunity License', gated: true, size: 10.2 * GB, missing: 9.9 * GB, ready: false, memory: 12, files },
      ] } }))
      await page.route('**/nyxdiffusion/civitai/downloads', (route) => route.fulfill({ json: { jobs: [] } }))
      await page.setViewportSize({ width: 1000, height: 700 })
      await page.goto('/nyxdiffusion/ui')
      await page.locator('nav').first().getByRole('button', { name: place.settings, exact: true }).click()
      await page.getByRole('navigation', { name: place.settings, exact: true }).getByRole('button', { name: place.models }).click()
      const card = page.locator('[data-kit="flux3-klein"]')
      for (const words of place.says) await expect(card).toContainText(words)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
      await card.scrollIntoViewIfNeeded()
      await expect.poll(() => unclear(page)).toEqual([]) // the page fades in
      await page.screenshot({ path: info.outputPath(`${colorScheme}-${locale}.png`) })
    })
