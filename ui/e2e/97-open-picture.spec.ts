import { expect, test, type Page } from '@playwright/test'

import { current, notice, open, results, settled, station } from './helpers'

// A picture from the disk goes to work: by the button of the tray, Ctrl+O, Ctrl+V, dropped on the tray, or
// from the window that reads a dropped file.
const tray = (page: Page) => page.locator('footer')
const items = (page: Page) => tray(page).getByRole('button', { name: /^Seed / })
const button = (page: Page) => tray(page).getByRole('button', { name: 'Open a picture…' })
const picture = (page: Page, colour: string, width = 96, height = 64) =>
  page.evaluate(async ([colour, width, height]) => {
    const canvas = new OffscreenCanvas(width as number, height as number)
    const pen = canvas.getContext('2d')!
    pen.fillStyle = colour as string
    pen.fillRect(0, 0, width as number, height as number)
    return Array.from(new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer()))
  }, [colour, width, height] as const).then((bytes) => Buffer.from(bytes))
/** A paste as the browser makes one: files, words, and where it happens. */
const paste = (page: Page, bytes: Buffer | null, words = '', at = 'body') =>
  page.evaluate(([bytes, words, at]) => {
    const data = new DataTransfer()
    if (bytes) data.items.add(new File([new Uint8Array(bytes as number[])], 'copied.png', { type: 'image/png' }))
    if (words) data.setData('text/plain', words as string)
    const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data })
    document.querySelector(at as string)!.dispatchEvent(event)
    return event.defaultPrevented
  }, [bytes ? [...bytes] : null, words, at] as const)
const empty = async (page: Page) => {
  const { tray } = await (await page.request.get('/nyxdiffusion/library')).json()
  for (const { id } of tray) await page.request.post('/nyxdiffusion/mark', { data: { id, picked: false } })
}

test.beforeEach(async ({ page, request }) => {
  await settled(request)
  await empty(page)
  await open(page)
})

test('[UI-040] the button of the tray opens pictures from the disk: Fix opens on one, Undo takes them off', async ({ page }) => {
  await results(page)
  await expect(station(page, 'Fix')).toBeDisabled()
  await expect(station(page, 'Fix')).toHaveAttribute('title', /open one \(Ctrl\+O\)/)
  const [red, blue] = [await picture(page, 'red'), await picture(page, 'blue', 64, 96)]
  let chooser = page.waitForEvent('filechooser')
  await button(page).click()
  await (await chooser).setFiles([
    { name: 'red.png', mimeType: 'image/png', buffer: red },
    { name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from('no picture') },
    { name: 'blue.png', mimeType: 'image/png', buffer: blue },
  ])
  // The broken one is said, the others are here, to be looked through: none is in the tray yet.
  await expect(notice(page)).toContainText('Opened 2 pictures: they are one batch in Results. Pick the ones to work on.')
  await expect(items(page)).toHaveCount(0)
  await expect(page.getByRole('alert').filter({ hasText: 'broken.png' })).toBeVisible()
  await notice(page).getByRole('button', { name: 'Pick all' }).click()
  await expect(items(page)).toHaveCount(2)
  await page.getByRole('button', { name: 'Clear the tray' }).click()
  await page.getByRole('menuitem', { name: /^Take the drafts off/ }).click()
  await expect(items(page)).toHaveCount(0)

  // Ctrl+O by the place of the key; one picture is named.
  chooser = page.waitForEvent('filechooser')
  await page.keyboard.press('Control+KeyO')
  await (await chooser).setFiles({ name: 'red.png', mimeType: 'image/png', buffer: red })
  await expect(notice(page)).toContainText('Opened red.png: it is in the tray.')
  await expect(items(page)).toHaveCount(1)
  await station(page, 'Fix').click()
  await expect(current(page)).toHaveText('Fix')
  await expect(page.getByRole('button', { name: 'Close', exact: true })).toBeVisible()
  await expect(page.getByText('Pick a picture and send it here from the tray.')).toHaveCount(0)
})

test('[UI-041] Ctrl+V puts a copied picture into the tray; words stay with their field, another window keeps its own', async ({ page }) => {
  const red = await picture(page, 'red')
  expect(await paste(page, red)).toBe(true)
  await expect(items(page)).toHaveCount(1)
  // A picture alone is taken from a prompt field too: there is nothing else to do with it there.
  expect(await paste(page, red, '', 'aside textarea')).toBe(true)
  await expect(items(page)).toHaveCount(2)
  // Words copied together with a picture of them (Excel, Word) are pasted as words.
  expect(await paste(page, red, 'a knight', 'aside textarea')).toBe(false)
  expect(await paste(page, null, 'a knight')).toBe(false)
  // Under another window nothing is taken in.
  await page.keyboard.press('Control+KeyK')
  await expect(page.getByRole('dialog', { name: 'Quick find' })).toBeVisible()
  expect(await paste(page, red)).toBe(false)
  await page.keyboard.press('Escape')
  await expect(items(page)).toHaveCount(2)
})

test('[UI-042] dropped on the tray a picture goes to work; dropped elsewhere it is read, and can be put to work from there', async ({ page }) => {
  const red = await picture(page, 'red')
  const drop = (at: string) =>
    page.evaluate(([bytes, at]) => {
      const data = new DataTransfer()
      data.items.add(new File([new Uint8Array(bytes as number[])], 'dropped.png', { type: 'image/png' }))
      for (const type of ['dragover', 'drop']) document.querySelector(at as string)!.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data }))
    }, [[...red], at] as const)
  await drop('footer')
  await expect(items(page)).toHaveCount(1)
  const reading = page.getByRole('dialog', { name: 'What this file says' })
  await expect(reading).toHaveCount(0)
  await drop('main')
  await reading.getByRole('button', { name: 'Put it in the tray' }).click()
  await expect(reading).toHaveCount(0)
  await expect(items(page)).toHaveCount(2)
})

test('[UI-043] the button is seen in the smallest window, with an empty tray and with a full one', async ({ page }) => {
  await page.setViewportSize({ width: 960, height: 600 })
  for (const language of ['en', 'ru', 'zh-CN']) {
    await page.evaluate((language) => localStorage.setItem('nyxdiffusion.language', language), language)
    await page.reload()
    const one = tray(page).locator('button').filter({ has: page.locator('svg.lucide-image-plus') })
    await expect(one).toBeVisible()
    const box = (await one.boundingBox())!
    expect(box.x + box.width).toBeLessThan(960)
  }
  await paste(page, await picture(page, 'red'))
  const one = tray(page).locator('button').filter({ has: page.locator('svg.lucide-image-plus') })
  await expect(one).toBeVisible()
  await expect(tray(page).locator('[aria-haspopup=dialog] img').first()).toBeVisible()
  if (process.env.LOOK) {
    for (const [language, theme, width] of [['ru', 'light', 960], ['zh-CN', 'dark', 960], ['ru', 'dark', 1600], ['en', 'light', 1600]] as const) {
      await page.setViewportSize({ width, height: width === 960 ? 600 : 1000 })
      for (const full of [true, false]) {
        await page.evaluate(([l, s]) => { localStorage.setItem('nyxdiffusion.language', l); localStorage.setItem('nyxdiffusion.theme', s) }, [language, theme])
        if (!full) await empty(page)
        await page.reload()
        await page.waitForTimeout(500)
        await tray(page).screenshot({ path: `D:/NyxTest/look4/${language}-${theme}-${width}-${full ? 'full' : 'empty'}.png` })
        if (!full) { await paste(page, await picture(page, 'teal')); await expect(tray(page).locator('[aria-haspopup=dialog] img').first()).toBeVisible() }
      }
    }
  }
})
