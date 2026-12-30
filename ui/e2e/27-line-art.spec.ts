import { expect, test, type Page } from '@playwright/test'

import { current, open, settled, sheets } from './helpers'

// line art and tones in Adjust's Texture, drawn by the app's server only.
test.describe.configure({ mode: 'serial' })

const panel = (page: Page) => page.locator('aside')
const SECTIONS = ['Tone', 'Colour', 'Detail', 'Lighting', 'Texture']

/** Only one of Adjust's sections open, so its sliders' names are its own. */
async function only(page: Page, name: string) {
  for (const section of SECTIONS) {
    const button = panel(page).getByRole('button', { name: section, exact: true })
    const open = (await button.getAttribute('aria-expanded')) === 'true'
    if (open !== (section === name)) await button.click()
    await expect(button).toHaveAttribute('aria-expanded', String(section === name))
  }
}


test('Line art: lines alone, then with tones, every setting sent, and kept', async ({ page, request }) => {
  const { settings } = await (await request.get('/nyxdiffusion/options')).json()
  const answer = await request.post('/nyxdiffusion/sheet', {
    data: { request: { ...settings, prompt: 'a lighthouse on a rock', count: 1, width: 512, height: 768, cards: [], refs: [] } },
  })
  expect(answer.ok()).toBe(true)
  await settled(request)
  const picture = (await sheets(request))[0].pictures[0]
  expect((await request.post('/nyxdiffusion/mark', { data: { id: picture.id, picked: true } })).ok()).toBe(true)
  await page.addInitScript(`sessionStorage.setItem('nyxdiffusion.begun', '1'); window.localStorage.setItem('nyxdiffusion.station', JSON.stringify({ station: 'fix', fixing: '${picture.id}' }))`)
  await open(page)
  await expect(current(page)).toHaveText('Fix')
  await page.getByRole('group', { name: 'Tool of the Fix station' }).getByRole('button', { name: 'Adjust', exact: true }).click()
  const undo = page.locator('header').getByRole('button', { name: 'Undo', exact: true })
  const previews: number[] = []
  page.on('response', (got) => {
    if (got.url().includes('/nyxdiffusion/adjust/preview')) previews.push(got.status())
  })

  // First in Texture, every setting at its start.
  await only(page, 'Texture')
  const slider = (name: string) => panel(page).getByRole('slider', { name, exact: true })
  const amount = slider('Amount').first()
  for (const [name, start] of [['Detail', '50'], ['Line width', '1'], ['Clean-up', '10'], ['Tones', '0'], ['Tone cell size', '6']]) {
    await expect(slider(name)).toHaveAttribute('aria-valuenow', start)
  }
  await expect(amount).toHaveAttribute('aria-valuenow', '0')
  await expect(panel(page).getByRole('button', { name: 'Reset', exact: true })).toHaveCount(0)

  // Lines alone at full.
  await amount.focus()
  await page.keyboard.press('End')
  await expect(amount).toHaveAttribute('aria-valuenow', '100')
  await expect(panel(page).getByRole('button', { name: 'Reset', exact: true })).toHaveCount(1)
  // Ends of each range.
  for (const [name, end] of [['Line width', '5'], ['Tones', '3'], ['Tone cell size', '40'], ['Detail', '100'], ['Clean-up', '100']]) {
    await slider(name).focus()
    await page.keyboard.press('End')
    await expect(slider(name)).toHaveAttribute('aria-valuenow', end)
  }
  await slider('Tones').focus()
  await page.keyboard.press('Home')
  await expect(slider('Tones')).toHaveAttribute('aria-valuenow', '0')
  await undo.click()
  await expect(slider('Tones')).toHaveAttribute('aria-valuenow', '3')
  await slider('Line width').focus()
  await page.keyboard.press('Home')
  await page.keyboard.press('ArrowRight')
  await expect(slider('Line width')).toHaveAttribute('aria-valuenow', '2')

  await expect.poll(() => previews.length).toBeGreaterThan(0)
  expect(previews.every((status) => status === 200)).toBe(true)

  const kept = page.waitForRequest((sent) => sent.url().endsWith('/nyxdiffusion/adjust/keep'))
  const keptAnswer = page.waitForResponse((sent) => sent.url().endsWith('/nyxdiffusion/adjust/keep'))
  await page.locator('header').getByRole('button', { name: 'Keep', exact: true }).click()
  const sent = (await kept).postDataJSON()
  expect(sent.stack.steps.find((entry: { op: string }) => entry.op === 'line_art')).toEqual({
    op: 'line_art',
    amount: 100,
    detail: 100,
    width: 2,
    clean: 100,
    tones: 3,
    size: 40,
  })
  expect((await keptAnswer).status()).toBe(200)
  await expect(page.getByText('Kept.', { exact: true })).toBeVisible()
})
