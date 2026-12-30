import { expect, test, type Page } from '@playwright/test'

import { goTo, open } from './helpers'
import { unclear } from './look'

/* Chroma: its LoRAs stand for it and those of FLUX.1, whose blocks they have, do not; the form keeps its own
 * numbers and its set says the memory. The fake engine has no such model: its family, two LoRAs and the set
 * are given here. */

test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

const GB = 1024 ** 3
const file = (name: string, size: number, here = false) => ({ name, folder: 'models', size, here, path: '', page: 'https://huggingface.co/a/b' })

async function play(page: Page, family = 'chroma') {
  await page.route('**/nyxdiffusion/options', async (route) => {
    const answer = await route.fetch()
    const options = await answer.json()
    options.modelDefaults = { ...options.modelDefaults, [options.model]: { ...options.modelDefaults?.[options.model], family } }
    await route.fulfill({ response: answer, json: options })
  })
  await page.route(/\/nyxdiffusion\/models(\?|$)/, async (route) => {
    const answer = await route.fetch()
    const text = JSON.stringify(await answer.json(), (_key, one) => {
      if (!one || typeof one !== 'object') return one
      if (/knight_girl/.test(String(one.file))) return { ...one, base: 'Chroma', line: '' }
      return /pony_look/.test(String(one.file)) ? { ...one, base: 'FLUX.1', line: '' } : one
    })
    await route.fulfill({ response: answer, body: text })
  })
}

test('[MODEL-194] a LoRA of Chroma stands for it, one of FLUX.1 does not', async ({ page }) => {
  await play(page)
  await open(page)
  await goTo(page, 'Generate')
  await page.getByRole('navigation', { name: 'Style packs' }).getByRole('button', { name: /^LoRAs/ }).click()
  const tile = (name: string) => page.locator('main').getByRole('button', { name, exact: true })
  await expect(tile('knight_girl')).toBeVisible()
  await expect(tile('pony_look')).toHaveCount(0)
  await expect(page.getByRole('button', { name: /^Do not fit this checkpoint \(\d+\)/ })).toBeVisible()
})

const PLACES = {
  en: { settings: 'Settings', models: 'Optional models', says: ['Chroma: pictures from words', 'by a model with a free licence', '13.4 GB', '12 GB', 'Apache-2.0'] },
  ru: { settings: 'Настройки', models: 'Дополнительные модели', says: ['Chroma: картинки по описанию', 'лицензия свободная'] },
  'zh-CN': { settings: '设置', models: '可选模型', says: ['Chroma：文字生成图片', '许可证自由'] },
}
for (const colorScheme of ['dark', 'light'] as const)
  for (const [locale, place] of Object.entries(PLACES))
    test(`[MODEL-195] its set says what it is and the memory it needs (${colorScheme}, ${locale})`, async ({ page }, info) => {
      await page.addInitScript(([theme, language]) => {
        localStorage.setItem('nyxdiffusion.theme', theme)
        localStorage.setItem('nyxdiffusion.language', language)
      }, [colorScheme, locale])
      const files = [file('t5xxl_fp8_e4m3fn_scaled.safetensors', 4.8 * GB), file('ae.safetensors', 0.3 * GB, true), file('Chroma1-HD-fp8mixed.safetensors', 8.6 * GB)]
      await page.route('**/nyxdiffusion/kits', (route) => route.fulfill({ json: { kits: [
        { id: 'chroma', name: 'Chroma1-HD', license: 'Apache-2.0', size: 13.7 * GB, missing: 13.4 * GB, ready: false, memory: 12, files },
      ] } }))
      await page.route('**/nyxdiffusion/civitai/downloads', (route) => route.fulfill({ json: { jobs: [] } }))
      await page.setViewportSize({ width: 1000, height: 700 })
      await page.goto('/nyxdiffusion/ui')
      await page.locator('nav').first().getByRole('button', { name: place.settings, exact: true }).click()
      await page.getByRole('navigation', { name: place.settings, exact: true }).getByRole('button', { name: place.models }).click()
      const card = page.locator('[data-kit="chroma"]')
      for (const words of place.says) await expect(card).toContainText(words)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
      await card.scrollIntoViewIfNeeded()
      await expect.poll(() => unclear(page)).toEqual([]) // the page fades in
      await page.screenshot({ path: info.outputPath(`${colorScheme}-${locale}.png`) })
    })
