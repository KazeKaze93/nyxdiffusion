import { expect, test, type Page } from '@playwright/test'

import { current, makeSheet, open, sheets } from './helpers'

// Quick find by the names other programs have for our stations, tools and windows.

const box = (page: Page) => page.getByRole('dialog').filter({ has: page.locator('#quick-find') })
const first = (page: Page) => box(page).getByRole('option').first()
async function find(page: Page, words: string) {
  if (!(await box(page).isVisible())) await page.keyboard.press('Control+KeyK')
  await box(page).getByRole('combobox').fill(words)
}

test.beforeEach(async ({ request }) => {
  // With a picture at work, the tools of Fix can be opened.
  await makeSheet(request, 'a mill', 1)
  const [sheet] = await sheets(request)
  await request.post('/nyxdiffusion/mark', { data: { id: sheet.pictures[0].id, picked: true } })
})

test('[UI-125] the names of A1111, Forge and ComfyUI find our tools, and the line says whose name it is', async ({ page }) => {
  // The engine of the tests merges nothing: the station is there all the same.
  await page.route('**/nyxdiffusion/options', async (route) => {
    const options = await (await route.fetch()).json()
    await route.fulfill({ json: { ...options, merge: { ...options.merge, can: true } } })
  })
  await open(page)
  for (const [words, name, whose] of [
    ['preset', 'Recipes', 'A1111, Forge'],
    ['PNG Info', 'Read a picture file', 'A1111, Forge'],
    ['extras', 'Hires fix settings', 'A1111, Forge'],
    ['checkpoint merger', 'Merge', 'A1111, Forge'],
    ['ksampler', 'Generation settings', 'ComfyUI'],
    ['workflow', 'Recipes', 'ComfyUI'],
    ['txt2img', 'Generate', 'A1111, Forge'],
    ['custom nodes', 'Add-ons', 'ComfyUI'],
    ['outpainting mk2', 'Outpaint', 'A1111, Forge'],
    ['extra_model_paths', 'Model folders', 'ComfyUI'],
  ]) {
    await find(page, words)
    await expect(first(page), words).toContainText(name)
    await expect(first(page), words).toContainText(`in ${whose}`)
  }
  // Our own names come first and say nothing of others.
  await find(page, 'img2img')
  await expect(first(page)).toContainText('img2img')
  await expect(first(page)).not.toContainText('A1111')
  await find(page, 'recipes')
  await expect(first(page)).toContainText('Recipes')
  await expect(first(page)).not.toContainText('A1111')
  // Two letters are in the names of everything: they are looked for in ours alone.
  await find(page, 'pn')
  await expect(box(page)).not.toContainText('PNG Info')
})

test('[UI-148] the words of the work itself find where it is done, in the three languages; the reference images open from there', async ({ page }) => {
  await open(page)
  for (const [language, asked] of [
    ['en', [['remove background', 'Remove the background'], ['same character', 'Reference images'], ['face swap', 'Reference images'], ['censor', 'Letter'], ['mosaic', 'Letter'], ['voice', 'Audio'], ['join videos', 'Video'], ['subtitles', 'Video'], ['keep drafts', 'Storage'], ['batch img2img', 'Watched folder'], ['hands', 'Anatomy'], ['manga', 'Letter'], ['webtoon', 'Make a comic page'], ['kontext', 'Change'], ['reactor', 'Reference images']]],
    ['ru', [['убрать фон', 'Удаление фона'], ['персонаж', 'Референсы'], ['цензура', 'Надписи'], ['мозаика', 'Надписи'], ['озвучка', 'Аудио'], ['голос', 'Аудио'], ['склеить видео', 'Видео'], ['черновики', 'Хранилище'], ['вырезать', 'Удаление фона'], ['руки', 'Анатомия']]],
    ['zh-CN', [['去背景', '移除背景'], ['同一角色', '参考图'], ['马赛克', '文字'], ['配音', '音频'], ['换脸', '参考图']]],
  ] as [string, [string, string][]][]) {
    await page.evaluate((value) => localStorage.setItem('nyxdiffusion.language', value), language)
    await page.reload()
    await expect(page.locator('nav [aria-current=page]').first()).toBeVisible()
    for (const [words, name] of asked) {
      await find(page, words)
      await expect.soft(first(page), words).toContainText(name)
    }
  }
  await page.evaluate(() => localStorage.setItem('nyxdiffusion.language', 'en'))
  await page.reload()
  await page.getByRole('navigation', { name: 'Stations' }).getByRole('button', { name: 'Video' }).click()
  await find(page, 'same face')
  await page.keyboard.press('Enter')
  await expect(current(page)).toHaveText('Generate')
  await expect(page.getByRole('radio', { name: 'Reference images' })).toHaveAttribute('aria-checked', 'true')
  // Without the model the background is removed by, its place in Settings.
  await find(page, 'remove background')
  await page.keyboard.press('Enter')
  await expect(current(page)).toHaveText('Settings')
  await expect(page.locator('section[data-kit="cutout"]')).toBeInViewport()
})

test('[UI-126] what is found so is opened: the settings, Hires fix, and a file to read', async ({ page, request }) => {
  const [sheet] = await sheets(request)
  const png = await (await request.get(`/nyxdiffusion/image/${sheet.pictures[0].id}/full`)).body()
  await open(page)
  await page.getByRole('navigation', { name: 'Stations' }).getByRole('button', { name: 'Video' }).click()
  await find(page, 'ksampler')
  await page.keyboard.press('Enter')
  await expect(current(page)).toHaveText('Generate')
  await expect(page.getByRole('region', { name: 'Generation settings' })).toBeVisible()
  await page.getByRole('navigation', { name: 'Stations' }).getByRole('button', { name: 'Video' }).click()
  await find(page, 'upscaler')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog', { name: 'Hires fix' })).toBeVisible()
  await page.keyboard.press('Escape')
  const chooser = page.waitForEvent('filechooser')
  await find(page, 'png info')
  await page.keyboard.press('Enter')
  await (await chooser).setFiles({ name: 'mill.png', mimeType: 'image/png', buffer: png })
  await expect(page.getByRole('dialog', { name: 'File details' })).toContainText('a mill')
})

test('[UI-127] without a picture at work Hires fix says what it needs; in Russian and Chinese the usual words find too', async ({ page }) => {
  await page.route('**/nyxdiffusion/library', (route) => route.fulfill({ json: { sheets: [], tray: [] } }))
  await open(page)
  await find(page, 'upscale')
  await expect(box(page).getByRole('option').filter({ hasText: 'Hires fix settings' })).toHaveAttribute('aria-disabled', 'true')
  for (const [language, asked] of [
    ['ru', [['пресет', 'Рецепты'], ['апскейл', 'Настройки Hires fix'], ['метаданные', 'Прочитать файл'], ['сэмплер', 'Сэмплер'], ['KSampler', 'Параметры генерации'], ['зтп штащ', 'Прочитать файл']]],
    ['zh-CN', [['预设', '配方'], ['文生图', '生成'], ['放大', '高清修复设置'], ['工作流', '配方'], ['PNG Info', '读取图片文件']]],
  ] as [string, [string, string][]][]) {
    await page.evaluate((value) => localStorage.setItem('nyxdiffusion.language', value), language)
    await page.reload()
    await expect(page.locator('nav [aria-current=page]').first()).toBeVisible()
    for (const [words, name] of asked) {
      await find(page, words)
      await expect(first(page).locator('span').filter({ hasText: new RegExp(`^${name}`) }).first(), words).toBeVisible()
    }
  }
})
