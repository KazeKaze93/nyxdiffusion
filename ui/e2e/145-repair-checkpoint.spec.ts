import { expect, test } from '@playwright/test'

import { goTo, makeSheet, open, settled, sheets } from './helpers'

/* Another checkpoint than the picture's own for one repair in Inpaint. */

test('[FIX-064] a spot is repaired with another checkpoint, which is kept and leaves the one in use alone', async ({ page, request }) => {
  await makeSheet(request, 'a lighthouse at noon', 1)
  const picture = (await sheets(request))[0].pictures[0]
  expect((await request.post('/nyxdiffusion/mark', { data: { id: picture.id, picked: true } })).ok()).toBe(true)
  const inUse = async () => (await (await request.get('/nyxdiffusion/options')).json()).model
  const before = await inUse()
  await page.setViewportSize({ width: 1000, height: 700 })
  await open(page)
  await goTo(page, 'Fix')
  await page.getByRole('button', { name: 'Inpaint', exact: true }).click()
  const field = page.getByRole('combobox', { name: 'Checkpoint for this repair' })
  await field.scrollIntoViewIfNeeded()
  await expect(field).toContainText('The picture’s own: fake-a')

  const asked: Record<string, unknown>[] = []
  page.on('request', (one) => one.url().endsWith('/fix/repaint') && asked.push(one.postDataJSON()))
  const repair = async () => {
    const box = (await page.locator('[data-canvas] svg').first().boundingBox())!
    await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.5)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.5, { steps: 4 })
    await page.mouse.up()
    await page.getByRole('textbox', { name: 'What should be here' }).fill('a red door')
    await page.getByRole('button', { name: /^Inpaint · \d+ variants?$/ }).click()
    await expect.poll(() => asked.length).toBeGreaterThan(0)
    await settled(request)
    return asked.pop()!
  }
  expect('model' in (await repair())).toBe(false) // the picture's own: as ever

  await page.reload()
  await page.getByRole('button', { name: 'Inpaint', exact: true }).click()
  await field.click()
  await page.getByRole('option', { name: 'fake-b' }).click()
  await expect(page.getByText(/the settings are those fake-b is made for/)).toHaveCount(0) // said once there are words
  expect((await repair()).model).toBe('fake-b.safetensors')
  const jobs = (await (await request.get('/nyxdiffusion/jobs')).json()).jobs
  const last = jobs[jobs.length - 1]
  expect([last.kind, last.state, last.error]).toEqual(['repaint', 'done', ''])
  expect(await inUse()).toBe(before)

  // The choice outlives the page, and the picture's own is one press away.
  await page.reload()
  await page.getByRole('button', { name: 'Inpaint', exact: true }).click()
  await expect(field).toContainText('fake-b')
  await field.click()
  await page.getByRole('option', { name: /^The picture’s own/ }).click()
  await expect(field).toContainText('The picture’s own: fake-a')
})
