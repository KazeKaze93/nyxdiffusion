import { expect, test, type Page, type Route } from '@playwright/test'

import { goTo, open, ownSettings } from './helpers'
import { outOfReach, unreadable } from './look'

// Keys that are kept and cannot be read here, or lie as plain text (app/server/src/vault.rs).
// The answers are made up: no key is kept by these tests.

const SYSTEM = { address: '', from: '', script: false }
const OWN = { mode: 'own', address: 'http://proxy.example:8080', name: 'me', system: SYSTEM }

async function kept(page: Page, lost: string[], key: object, proxy: object = { ...OWN, password: false, lost: true }) {
  let now = key
  await page.route('**/nyxdiffusion/keys/lost', (route: Route) => route.fulfill({ json: { lost } }))
  await page.route('**/nyxdiffusion/proxy', (route: Route) => route.fulfill({ json: proxy }))
  for (const site of ['civitai', 'hf']) {
    await page.route(`**/nyxdiffusion/${site}/key`, (route: Route) => {
      if (route.request().method() === 'POST') now = { set: false, from: '', end: '' }
      return route.fulfill({ json: now })
    })
  }
  await page.route('**/nyxdiffusion/civitai/search?*', (route: Route) => route.fulfill({ json: { items: [], next: null } }))
  await page.route('**/nyxdiffusion/hf/search?*', (route: Route) => route.fulfill({ json: { models: [], next: null } }))
}

const LOST = { set: false, from: '', end: '', lost: true }

for (const scheme of ['dark', 'light'] as const) {
  test(`[SAFE-041] a key that cannot be read is named after the start and asked for again, ${scheme}`, async ({ page }, info) => {
    await ownSettings(page)
    await page.addInitScript((value) => localStorage.setItem('nyxdiffusion.theme', value), scheme)
    await page.setViewportSize({ width: 960, height: 520 })
    await kept(page, ['huggingface', 'proxy'], LOST)
    await open(page)
    const said = page.getByRole('status').filter({ hasText: 'Kept, but cannot be read here: Hugging Face token, Proxy password.' })
    await expect(said).toBeVisible()
    await page.screenshot({ path: info.outputPath(`notice-${scheme}.png`) })
    // It waits for the one who starts the program and looks away, and another station does not take it off.
    await goTo(page, 'Video')
    await page.waitForTimeout(6000)
    await expect(said).toBeVisible()
    await page.getByRole('button', { name: 'Type it in again' }).click()
    // On the tab of that very site, with its key open.
    const dialog = page.getByRole('dialog', { name: 'Hugging Face token' })
    await expect(dialog.getByRole('alert')).toHaveText('The kept token cannot be read by this user on this computer. Paste it again.')
    await expect(page.getByRole('button', { name: 'Give the token again' })).toBeVisible()
    // The other one is not forgotten.
    await expect(page.getByText('Kept, but cannot be read here: Proxy password.')).toBeVisible()
    await page.waitForTimeout(300) // the popover has faded in
    await page.screenshot({ path: info.outputPath(`token-${scheme}.png`) })
    expect(await outOfReach(page)).toEqual([])
    expect((await unreadable(page)).bad).toEqual([])
    // Whoever needs none any more ends it there.
    await dialog.getByRole('button', { name: 'Do without it' }).click()
    await expect(page.getByRole('button', { name: 'No token', exact: true })).toBeVisible()
  })

  test(`[SAFE-041] a proxy's password that cannot be read is said in Settings, ${scheme}`, async ({ page }, info) => {
    await ownSettings(page)
    await page.addInitScript((value) => localStorage.setItem('nyxdiffusion.theme', value), scheme)
    await page.setViewportSize({ width: 960, height: 520 })
    await kept(page, ['proxy'], { set: false, from: '', end: '' })
    await open(page)
    await page.getByRole('button', { name: 'Type it in again' }).click()
    const section = page.locator('[data-setting="proxy"]')
    await expect(section.getByRole('alert')).toHaveText('The kept password cannot be read by this user on this computer. Type it in again.')
    await expect(section.getByLabel('Address')).toHaveValue(OWN.address)
    await expect(section.getByText('It is kept in the protected store of the system.')).toBeVisible()
    await page.screenshot({ path: info.outputPath(`proxy-${scheme}.png`) })
    expect((await unreadable(page)).bad).toEqual([])
    expect(await outOfReach(page)).toEqual([])
  })
}

test('[SAFE-047] a lost proxy password that is not in use can be let go where it is told of', async ({ page }) => {
  for (const [kept_, sent, said] of [
    [{ ...OWN, mode: 'system', password: false, lost: true }, { mode: 'system', address: OWN.address, name: 'me', password: '' }, 'The kept password of your own proxy cannot be read by this user on this computer. Type it in again under “Own address”.'],
    // A damaged file: nothing of it is known.
    [{ mode: 'system', address: '', name: '', password: false, lost: true, system: SYSTEM }, { mode: 'system', address: '', name: '', password: '' }, 'What was set here cannot be read any more. Set it again.'],
  ] as const) {
    await page.unrouteAll({ behavior: 'ignoreErrors' })
    let now: object = kept_
    let asked: unknown
    await page.route('**/nyxdiffusion/proxy', (route: Route) => {
      if (route.request().method() === 'POST') {
        asked = route.request().postDataJSON()
        now = { ...kept_, lost: false }
      }
      return route.fulfill({ json: now })
    })
    await open(page)
    // A press while the page still opens is overtaken by the station it opens on.
    await expect(async () => {
      await page.getByRole('button', { name: 'Settings', exact: true }).click()
      await expect(page.getByRole('navigation', { name: 'Settings' })).toBeVisible({ timeout: 1000 })
    }).toPass()
    await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Connection', exact: true }).click()
    const section = page.locator('[data-setting="proxy"]')
    await expect(section.getByRole('alert')).toHaveText(said)
    await section.getByRole('button', { name: 'Do without it' }).click()
    await expect(section.getByRole('alert')).toHaveCount(0)
    expect(asked).toEqual(sent)
  }
})

test('[SAFE-040] a key and a password kept as plain text are said to be', async ({ page }, info) => {
  await kept(page, [], { set: true, from: 'file', end: '6789', plain: true }, { ...OWN, password: true, plain: true })
  await open(page)
  await goTo(page, 'Catalog')
  await page.getByRole('button', { name: 'Key is set' }).click()
  const plain = 'It is kept on this computer as plain text: the system has no protected place for it, or did not take it.'
  await expect(page.getByRole('dialog', { name: 'Civitai key' })).toContainText(plain)
  await page.screenshot({ path: info.outputPath('plain.png') })
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Connection', exact: true }).click()
  await expect(page.locator('[data-setting="proxy"]')).toContainText(plain)
})

test('[SAFE-041] nothing is said where every key can be read', async ({ page }) => {
  let asked = 0
  await kept(page, [], { set: true, from: 'file', end: '6789' })
  await page.route('**/nyxdiffusion/keys/lost', (route: Route) => (asked++, route.fulfill({ json: { lost: [] } })))
  await open(page)
  await expect.poll(() => asked).toBeGreaterThan(0)
  await expect(page.getByText('cannot be read here')).toHaveCount(0)
})
