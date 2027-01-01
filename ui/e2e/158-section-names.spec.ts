import { expect, test, type Locator, type Page } from '@playwright/test'

import { current, goTo, makeSheet, open, settled, sheets } from './helpers'

// The name of a part of a panel stands out from the names of the settings under it: larger than
// they are, and with more room above it than there is inside the part. At every station with a
// panel, in every tool of Fix, and where a part shows only after something is done.
const SHOTS = process.env.NYXD_SHOTS

/** Names of parts no larger than the name of a setting, and parts set no further apart than what is in them. */
const wrong = (page: Page) =>
  page.evaluate(() => {
    const probe = document.body.appendChild(document.createElement('span'))
    probe.className = 'text-xs'
    const small = parseFloat(getComputedStyle(probe).fontSize)
    probe.remove()
    const out: string[] = []
    let seen = 0
    for (const panel of document.querySelectorAll('aside, [role=dialog], [role=main][aria-label], main[aria-label]')) {
      for (const one of panel.querySelectorAll<HTMLElement>('h2, h3, h4, [role=heading], button[aria-expanded][aria-controls], span, p')) {
        if (!one.getClientRects().length || one.closest('.sr-only')) continue
        const named = one.matches('h2, h3, h4, [role=heading], button')
        const own = [...one.childNodes].some((node) => node.nodeType === 3 && node.textContent!.trim())
        const style = getComputedStyle(one)
        // A name written by hand: bold words that are no heading, outside of what is pressed, listed or read.
        if (!named && (!own || Number(style.fontWeight) < 500 || one.closest('h2, h3, h4, button, a, li, label:has(input), dd, dt, td, th, [role=radio], [role=option], [role=switch]'))) continue
        seen += 1
        if (parseFloat(style.fontSize) <= small) out.push(`small: ${one.textContent!.trim().slice(0, 40)}`)
      }
      for (const part of panel.querySelectorAll<HTMLElement>('[data-part]')) {
        const before = part.previousElementSibling
        if (!before || !part.getClientRects().length || !before.getClientRects().length) continue
        const [first, ...rest] = [...part.children].filter((one) => one.getClientRects().length)
        const inside = Math.max(0, ...rest.map((one, at) => one.getBoundingClientRect().top - (at ? rest[at - 1] : first).getBoundingClientRect().bottom))
        const above = first.getBoundingClientRect().top - before.getBoundingClientRect().bottom
        if (above <= inside + 4) out.push(`close: ${part.textContent!.trim().slice(0, 30)} ${above.toFixed(0)} above, ${inside.toFixed(0)} inside`)
      }
    }
    return { out, seen }
  })

for (const theme of SHOTS ? (['dark', 'light'] as const) : (['dark'] as const))
  test(`[STYLE-044] the name of a part is larger than the settings under it, in every panel${SHOTS ? `, ${theme}` : ''}`, async ({ page, request }) => {
    test.setTimeout(300_000)
    const found: string[] = []
    let seen = 0
    const look = async (name: string, panel?: Locator) => {
      await page.waitForTimeout(250)
      const told = await wrong(page)
      seen += told.seen
      found.push(...told.out.map((one) => `${name}: ${one}`))
      if (SHOTS) await (panel ?? page).screenshot({ path: `${SHOTS}/${theme}-${name.replace(/\W+/g, '_')}.png` })
    }

    await makeSheet(request, 'a stone bridge', 2)
    const [{ pictures }] = await sheets(request)
    expect((await request.post('/nyxdiffusion/mark', { data: { id: pictures[0].id, picked: true } })).ok()).toBe(true)
    const rate = 8000
    const wav = Buffer.alloc(44 + rate * 2)
    wav.write('RIFF', 0); wav.writeUInt32LE(36 + rate * 2, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22)
    wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(rate * 2, 40)
    expect((await request.post('/nyxdiffusion/sounds/import?name=tone.wav', { data: wav })).ok()).toBe(true)

    await page.addInitScript(({ theme, id }) => {
      localStorage.setItem('nyxdiffusion.theme', theme)
      if (sessionStorage.getItem('begun')) return
      sessionStorage.setItem('begun', '1')
      sessionStorage.setItem('nyxdiffusion.begun', '1')
      localStorage.setItem('nyxdiffusion.station', JSON.stringify({ station: 'fix', fixing: id }))
      for (const key of ['motion', 'warp.film', 'warp.brush', 'toolPanel', 'export', 'video.edit', 'video.form']) localStorage.removeItem(`nyxdiffusion.${key}`)
    }, { theme, id: pictures[0].id })
    await page.setViewportSize({ width: 1440, height: 1500 })
    await open(page)
    await expect(current(page)).toHaveText('Fix')
    page.setDefaultTimeout(15_000)

    const side = page.locator('[data-tool-panel] aside')
    const tools = page.getByRole('group', { name: 'Tool of the Fix station' }).getByRole('button', { pressed: undefined })
    const names = await tools.evaluateAll((all) => all.filter((one) => !(one as HTMLButtonElement).disabled).map((one) => one.getAttribute('aria-label') ?? one.textContent!.trim()))
    for (const name of ['Motion', 'Puppet warp', 'Crop', 'Pixel art', 'Colorize', 'Inpaint', 'Adjust', 'Text', 'Anatomy']) expect(names).toContain(name)
    for (const name of names) {
      const button = page.getByRole('group', { name: 'Tool of the Fix station' }).getByRole('button', { name, exact: true })
      if (!(await button.count()) || (await button.getAttribute('aria-pressed')) === null) continue
      await button.click()
      await expect(side).toBeVisible()
      await look(`Fix, ${name}`, side)
      if (name === 'Motion') {
        for (const [part, choice] of [['Particles', 1], ['Light and water', 1], ['A part that moves', 1]] as const)
          await side.getByRole('region', { name: part, exact: true }).getByRole('radio').nth(choice).click()
        await side.getByRole('switch', { name: 'Blink' }).click()
        await look('Fix, Motion, all of it', side)
      }
      if (name === 'Puppet warp') {
        const step = (one: string) => side.getByRole('radio', { name: one, exact: true }).first()
        await side.getByRole('radio', { name: 'Lasso' }).click()
        const box = (await page.getByRole('application', { name: 'Paint the part that moves' }).boundingBox())!
        const at = (x: number, y: number) => [box.x + box.width * x, box.y + box.height * y] as const
        await page.mouse.move(...at(0.25, 0.3))
        await page.mouse.down()
        for (const [x, y] of [[0.75, 0.3], [0.75, 0.7], [0.25, 0.7], [0.25, 0.3]]) await page.mouse.move(...at(x, y), { steps: 4 })
        await page.mouse.up()
        await step('Pins').click()
        await page.mouse.click(...at(0.5, 0.5))
        await step('Pose').click()
        const keeps = side.getByRole('button', { name: 'Add this pose' })
        await keeps.click()
        await keeps.click()
        await look('Fix, Puppet warp, poses', side)
      }
    }

    // Letter: an effect picked, with the look of all of them under it.
    await goTo(page, 'Letter')
    await look('Letter', page.locator('aside').last())
    await page.locator('aside').last().getByRole('button', { name: '+ Effect' }).click()
    await page.keyboard.type('BOOM')
    await page.keyboard.press('Enter')
    await expect(page.getByRole('heading', { name: 'Look of all effects' })).toBeVisible()
    await look('Letter, an effect', page.locator('aside').last())

    for (const name of ['Generate', 'X/Y/Z plot', 'Audio', '3D', 'Recipes', 'Statistics', 'Catalog']) {
      await goTo(page, name)
      const panels = page.locator('aside:visible')
      await look(name, (await panels.count()) ? panels.last() : undefined)
    }

    await goTo(page, 'Generate')
    await page.getByRole('navigation', { name: 'Style packs' }).getByRole('button', { name: /^Checkpoints/ }).click()
    await page.locator('[data-model-file="fake-b.safetensors"]').click()
    const model = page.getByRole('complementary', { name: 'The chosen model' })
    await expect(model).toBeVisible()
    await look('Generate, a model', model)

    await goTo(page, 'Video')
    if (!(await (await request.get('/nyxdiffusion/videos')).json()).sheets.length) {
      const form = page.getByRole('complementary', { name: 'Video to make' })
      await form.getByLabel('Prompt', { exact: true }).fill('circles drift')
      const making = page.waitForResponse((answer) => answer.url().endsWith('/nyxdiffusion/video') && answer.request().method() === 'POST')
      await form.getByRole('button', { name: /^Generate \d+ videos?$/ }).click()
      await making
      await settled(request)
    }
    await page.locator('[data-film]').first().click()
    const film = page.getByRole('complementary', { name: 'Chosen video' })
    await expect(film.getByRole('button', { name: 'Use this sound' })).toBeVisible()
    await expect(film.getByRole('region', { name: 'Make a loop' })).toBeVisible()
    await look('Video, a chosen one', film)
    await page.getByRole('button', { name: 'Edit video' }).first().click()
    const editor = page.getByRole('main', { name: 'Video editor' })
    await editor.getByRole('region', { name: 'Shape' }).scrollIntoViewIfNeeded()
    await look('Video editor', editor)

    await goTo(page, 'Library')
    await look('Library')
    await page.getByRole('button', { name: /^Export (all|the first)/ }).click()
    await page.getByRole('dialog').getByRole('radio', { name: 'JPEG' }).click()
    await page.getByRole('dialog').getByRole('radio', { name: 'Text', exact: true }).click()
    await look('Export', page.getByRole('dialog'))

    expect([...new Set(found)]).toEqual([])
    expect(seen).toBeGreaterThan(40)
  })
