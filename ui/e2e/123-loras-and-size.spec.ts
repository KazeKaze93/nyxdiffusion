import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

import { notice, open, settled, sheets } from './helpers'

// What a tool of Fix takes from the picture: its LoRAs in Inpaint and Outpaint, the size its model draws in img2img.

test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

async function made(request: APIRequestContext, prompt: string, size: { width: number; height: number } = { width: 512, height: 512 }) {
  const { settings } = await (await request.get('/nyxdiffusion/options')).json()
  expect((await request.post('/nyxdiffusion/sheet', { data: { request: { ...settings, ...size, prompt, count: 1, cards: [], refs: [], controls: [], regions: null } } })).ok()).toBe(true)
  await settled(request)
  const { id } = (await sheets(request))[0].pictures[0]
  expect((await request.post('/nyxdiffusion/mark', { data: { id, picked: true } })).ok()).toBe(true)
  return id
}

async function tool(page: Page, id: string, name: string) {
  await page.addInitScript(`sessionStorage.setItem('nyxdiffusion.begun', '1'); window.localStorage.setItem('nyxdiffusion.station', JSON.stringify({ station: 'fix', fixing: '${id}' }))`)
  await open(page)
  await page.getByRole('group', { name: 'Tool of the Fix station' }).getByRole('button', { name, exact: true }).click()
}

/** What the page asks for at that address. */
async function asked(page: Page, address: string) {
  const bodies: Record<string, unknown>[] = []
  page.on('request', (one) => one.url().endsWith(address) && one.method() === 'POST' && bodies.push(one.postDataJSON()))
  return bodies
}

test('[FIX-047] Inpaint takes the LoRAs of the picture by a switch with their names; Remove goes without', async ({ page, request }) => {
  const { loras } = await (await request.get('/nyxdiffusion/options')).json()
  const id = await made(request, `a cat <lora:${loras[0]}:0.7>`)
  const bodies = await asked(page, '/fix/repaint')
  await tool(page, id, 'Inpaint')
  const own = page.locator('label').filter({ hasText: 'LoRAs of the picture' })
  await expect(own).toContainText(`${loras[0]} 0.70`)
  await expect(own.getByRole('switch')).toBeChecked()
  const picture = page.locator('svg[preserveAspectRatio="xMidYMid meet"]')
  const stroke = async () => {
    const box = (await picture.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2 + 40, box.y + box.height / 2)
    await page.mouse.up()
  }
  await expect(picture).toBeVisible()
  await stroke()
  await page.getByRole('textbox', { name: /What should be here/ }).fill('a red ball')
  const run = page.getByRole('button', { name: /^Inpaint · / })
  await run.click()
  await settled(request)
  await expect.poll(() => bodies.length).toBe(1)
  await settled(request)
  expect(bodies[0].loras).toBe(true)
  await expect(page.getByRole('button', { name: 'Keep', exact: true })).toBeEnabled() // the page has it too
  // Off, and remembered so.
  await own.getByRole('switch').click()
  await run.click()
  await settled(request)
  await expect.poll(() => bodies.length).toBe(2)
  await settled(request)
  expect(bodies[1].loras).toBeUndefined()
  await page.reload()
  await page.getByRole('group', { name: 'Tool of the Fix station' }).getByRole('button', { name: 'Inpaint', exact: true }).click()
  await expect(own.getByRole('switch')).not.toBeChecked()
  await own.getByRole('switch').click()
  await page.getByRole('radio', { name: /Remove/ }).or(page.getByRole('button', { name: /^Remove/ })).first().click()
  await expect(own).toHaveCount(0)
})

test('[FIX-048] a LoRA that is gone is named before and after, and what is there goes on', async ({ page, request }) => {
  const { loras } = await (await request.get('/nyxdiffusion/options')).json()
  const id = await made(request, `a cat <lora:lost one:1> <lora:${loras[0]}:1>`)
  const bodies = await asked(page, '/fix/extend')
  await tool(page, id, 'Outpaint')
  const own = page.locator('label').filter({ hasText: 'LoRAs of the picture' })
  // Its own prompt has them: no switch until words are typed.
  await expect(page.locator('[data-outpaint-size]')).toBeVisible()
  await expect(own).toHaveCount(0)
  await page.getByRole('textbox', { name: /What the whole frame should show/ }).fill('a wide field')
  await expect(own).toContainText(`${loras[0]} 1.00`)
  await expect(own).toContainText('Not here any more, left out: lost one')
  await page.getByRole('spinbutton', { name: 'Right' }).fill('64')
  await page.keyboard.press('Tab')
  await page.getByRole('button', { name: /^Outpaint to / }).click()
  await settled(request)
  await expect.poll(() => bodies.length).toBe(1)
  await settled(request)
  expect(bodies[0].loras).toBe(true)
  await expect(notice(page)).toContainText('LoRA not here any more: lost one. It was drawn without it.')
})

test('[FIX-049] a picture with no LoRAs has no switch', async ({ page, request }) => {
  const id = await made(request, 'a cat on a wall')
  await tool(page, id, 'Inpaint')
  await expect(page.getByRole('textbox', { name: /What should be here/ })).toBeVisible()
  await expect(page.getByText('LoRAs of the picture')).toHaveCount(0)
})

test('[FIX-050] img2img of a picture much larger than its model works at the size of the model, unless told not to', async ({ page, request }) => {
  const id = await made(request, 'a lighthouse', { width: 2048, height: 2048 })
  const { defaults } = await (await request.get('/nyxdiffusion/options')).json()
  // The usual size of the fake checkpoints made half of it: the picture is much larger then.
  await page.route('**/nyxdiffusion/options', async (route) => {
    const answer = await route.fetch()
    const json = await answer.json()
    await route.fulfill({ response: answer, json: { ...json, defaults: { ...json.defaults, width: 512, height: 512 }, usualSizes: {}, modelDefaults: {} } })
  })
  const bodies = await asked(page, '/fix/redraw')
  await tool(page, id, 'img2img')
  const choice = page.locator('[data-working-size]')
  await expect(choice.getByRole('radio', { name: 'The model’s' })).toBeChecked()
  await expect(choice).toContainText('Drawn at 512 × 512, then brought back to 2048 × 2048')
  const run = page.getByRole('button', { name: /^img2img · / })
  await run.click()
  await settled(request)
  await expect.poll(() => bodies.length).toBe(1)
  await settled(request)
  expect(bodies[0].size).toBe('model')
  await expect(page.getByRole('button', { name: 'Keep', exact: true })).toBeEnabled()
  const { jobs } = await (await request.get('/nyxdiffusion/jobs')).json()
  expect(jobs.at(-1).state).toBe('done')
  await choice.getByRole('radio', { name: 'Full' }).click()
  await expect(choice).toContainText('much larger than the model draws whole')
  await run.click()
  await settled(request)
  await expect.poll(() => bodies.length).toBe(2)
  await settled(request)
  expect(bodies[1].size).toBeUndefined()
  expect(defaults.width).toBeGreaterThan(0)
})

test('[FIX-051] img2img of an ordinary picture has no choice of size', async ({ page, request }) => {
  const { defaults } = await (await request.get('/nyxdiffusion/options')).json()
  const id = await made(request, 'a small boat', { width: defaults.width, height: defaults.height })
  const bodies = await asked(page, '/fix/redraw')
  await tool(page, id, 'img2img')
  const run = page.getByRole('button', { name: /^img2img · / })
  await expect(run).toBeEnabled()
  await expect(page.locator('[data-working-size]')).toHaveCount(0)
  await run.click()
  await settled(request)
  await expect.poll(() => bodies.length).toBe(1)
  expect('size' in bodies[0]).toBe(false)
})

test('[MODEL-246] a LoRA whose file gives a strength that cannot be read is named when the pictures are done', async ({ page }) => {
  await page.route('**/nyxdiffusion/jobs', async (route) => {
    const answer = await (await route.fetch()).json()
    for (const job of answer.jobs ?? []) job.notes = { ...job.notes, loras_unscaled: ['odd style'] }
    await route.fulfill({ json: answer })
  })
  await open(page)
  await page.getByRole('textbox', { name: 'Prompt', exact: true }).fill('a mill')
  await page.keyboard.press('Control+Enter')
  await expect(notice(page)).toContainText('The strength given in the file of odd style could not be read')
})
