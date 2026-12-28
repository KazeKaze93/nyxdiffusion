import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { expect, test, type Page } from '@playwright/test'

import { open, ownSettings } from './helpers'
import { faults, outOfReach, unreadable } from './look'

// The proxy of the downloads (Settings, Connection), and Report a problem in the main window.
// The proxy asked here is one of this test's own, on this computer: it lets nothing through.

let proxy: Server
let place = ''
let asked: { site: string; auth: string }[] = []
test.beforeAll(async () => {
  proxy = createServer()
  proxy.on('connect', (request, socket) => {
    socket.on('error', () => undefined)
    asked.push({ site: request.url ?? '', auth: String(request.headers['proxy-authorization'] ?? '') })
    const known = request.headers['proxy-authorization'] === `Basic ${Buffer.from('me:right-one').toString('base64')}`
    socket.end(known ? 'HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n' : 'HTTP/1.1 407 Proxy Authentication Required\r\nContent-Length: 0\r\n\r\n')
  })
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve))
  place = `127.0.0.1:${(proxy.address() as AddressInfo).port}`
})
test.afterAll(() => void proxy.close())
test.beforeEach(() => void (asked = []))
test.afterEach(async ({ page, request }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' })
  await request.post('/nyxdiffusion/proxy', { data: { mode: 'system', address: '' } })
})

const section = (page: Page) => page.locator('[data-setting="proxy"]')
const go = async (page: Page, name: string) => {
  // A press while the page still opens is overtaken by the station it opens on.
  await expect(async () => {
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    await expect(page.getByRole('navigation', { name: 'Settings' })).toBeVisible({ timeout: 1000 })
  }).toPass()
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name, exact: true }).click()
}
const connection = (page: Page) => go(page, 'Connection')
const mode = (page: Page, name: string) => section(page).getByRole('radio', { name, exact: true })

test('[NET-007] a proxy is set by hand, checked, and its password is never shown again', async ({ page, request }) => {
  const heard: string[] = []
  page.on('response', async (response) => void (response.url().includes('/nyxdiffusion/proxy') && heard.push(await response.text().catch(() => ''))))
  await open(page)
  await connection(page)
  await expect(mode(page, 'From the system')).toHaveAttribute('aria-checked', 'true')
  const save = section(page).getByRole('button', { name: 'Save', exact: true })
  const check = section(page).getByRole('button', { name: 'Check the connection' })

  // Choosing one's own changes nothing until an address is saved.
  await mode(page, 'Own address').click()
  await expect(save).toBeDisabled()
  await expect(check).toBeDisabled()
  expect((await (await request.get('/nyxdiffusion/proxy')).json()).mode).toBe('system')

  await section(page).getByLabel('Address').fill('nonsense')
  await save.click()
  await expect(section(page).getByRole('alert')).toContainText('does not look like the address of a proxy')
  await expect(section(page).getByLabel('Address')).toHaveValue('nonsense')

  await section(page).getByLabel('Address').fill(place)
  await save.click()
  await expect(section(page).getByLabel('Address')).toHaveValue(`http://${place}`)
  await check.click()
  await expect(section(page).getByRole('alert')).toHaveText(`The proxy ${place} asks for a name and a password, so Hugging Face cannot be reached.`)

  await section(page).getByLabel('Name, if it asks for one').fill('me')
  await section(page).getByLabel('Password').fill('wrong-one')
  await save.click()
  await expect(section(page).getByLabel('Password')).toHaveAttribute('placeholder', 'A password is kept')
  await expect(section(page).getByLabel('Password')).toHaveValue('')
  await check.click()
  await expect(section(page).getByRole('alert')).toHaveText(`The proxy ${place} did not take the name and the password, so Hugging Face cannot be reached.`)

  await section(page).getByLabel('Password').fill('right-one')
  await save.click()
  await expect(save).toBeDisabled()
  await check.click()
  await expect(section(page).getByRole('alert')).toHaveText(`The proxy ${place} refused the connection, so Hugging Face cannot be reached.`)
  expect(asked.at(-1)).toEqual({ site: 'huggingface.co:443', auth: `Basic ${Buffer.from('me:right-one').toString('base64')}` })
  expect(heard.join('')).not.toMatch(/wrong-one|right-one/)

  // Kept over a reload; switched off, the address waits.
  await page.reload()
  await connection(page)
  await expect(section(page).getByLabel('Address')).toHaveValue(`http://${place}`)
  await mode(page, 'No proxy').click()
  await expect.poll(async () => (await request.get('/nyxdiffusion/proxy')).json()).toMatchObject({ mode: 'off', address: `http://${place}`, password: true })
})

test('[NET-007] what the system says is told, and a check that went well says so', async ({ page }) => {
  let system = { address: 'http://10.0.0.1:3128', from: 'windows', script: false }
  await page.route('**/nyxdiffusion/proxy', (route) => route.fulfill({ json: { mode: 'system', address: '', name: '', password: false, system } }))
  await page.route('**/nyxdiffusion/proxy/check', (route) => route.fulfill({ json: { ok: true } }))
  await open(page)
  await connection(page)
  await expect(section(page)).toContainText('Set in Windows: http://10.0.0.1:3128')
  await section(page).getByRole('button', { name: 'Check the connection' }).click()
  await expect(section(page).getByRole('status')).toHaveText('Hugging Face answers.')
  for (const [next, words] of [
    [{ address: 'socks5://a.example:1', from: 'environment', script: false }, 'Set in the environment variables: socks5://a.example:1'],
    [{ address: '', from: '', script: true }, 'Windows finds its proxy by a setup script'],
    [{ address: '', from: '', script: false }, 'The system has no proxy set'],
  ] as const) {
    system = next as typeof system
    await page.reload()
    await connection(page)
    await expect(section(page)).toContainText(words)
  }
})

const FAILED = { id: 'j1', kind: 'sheet', state: 'failed', error: 'The engine ran out of memory. Make fewer pictures at once.', done: 0, total: 1, images: [] }

test('[SHELL-031] Report a problem is in the main window: Diagnostics, Ctrl+K and beside a failed job', async ({ page }) => {
  await page.addInitScript(() => {
    const told: unknown[] = []
    Object.assign(globalThis, { __told: told, __TAURI__: { core: { invoke: async (command: string, args: unknown) => void (command === 'open_log_window' && told.push(args)) } } })
  })
  await ownSettings(page)
  const told = () => page.evaluate(() => (globalThis as unknown as { __told: unknown[] }).__told.length)
  await page.route('**/nyxdiffusion/jobs', (route) => route.fulfill({ json: { jobs: [FAILED] } }))
  await open(page)
  const wrong = page.getByRole('alert').filter({ hasText: 'The last job failed.' })
  await wrong.getByRole('button', { name: 'Report a problem…' }).click()
  expect(await told()).toBe(1)
  await page.keyboard.press('Control+k')
  await page.keyboard.type('report a prob')
  await page.getByRole('option', { name: /^Report a problem…/ }).first().click()
  await expect.poll(told).toBe(2)
  await go(page, 'Diagnostics')
  await page.locator('main').getByRole('button', { name: 'Report a problem…' }).last().click()
  await expect.poll(told).toBe(3)
  expect(await page.evaluate(() => (globalThis as unknown as { __told: unknown[] }).__told)).toEqual([{ report: true }, { report: true }, { report: true }])
})

test('[SHELL-031] outside the app, in a browser, there is no such window and no such button', async ({ page }) => {
  await page.route('**/nyxdiffusion/jobs', (route) => route.fulfill({ json: { jobs: [FAILED] } }))
  await open(page)
  await expect(page.getByRole('alert').filter({ hasText: 'The last job failed.' })).toBeVisible()
  await go(page, 'Diagnostics')
  await expect(page.getByRole('button', { name: 'Report a problem…' })).toHaveCount(0)
})

for (const code of ['en', 'ru', 'zh-CN'])
  test(`[NET-007] the section is whole and readable in the smallest window, ${code}`, async ({ page }) => {
    await ownSettings(page)
    await page.setViewportSize({ width: 1000, height: 700 })
    await page.addInitScript(() => Object.assign(globalThis, { __TAURI__: { core: { invoke: async () => undefined } } }))
    await page.route('**/nyxdiffusion/jobs', (route) => route.fulfill({ json: { jobs: [FAILED] } }))
    await page.request.post('/nyxdiffusion/proxy', { data: { mode: 'own', address: `http://a-long-name-of-a-proxy.department.corporation.example:8080`, name: 'me', password: 'x' } })
    for (const theme of ['dark', 'light'] as const) {
      await page.addInitScript(([code, theme]) => {
        localStorage.setItem('nyxdiffusion.language', code)
        localStorage.setItem('nyxdiffusion.theme', theme)
      }, [code, theme] as const)
      await page.goto('/nyxdiffusion/ui')
      await expect(page.locator('nav [aria-current]').first()).toBeVisible()
      await page.keyboard.press('Control+k')
      await page.keyboard.type({ en: 'Proxy', ru: 'Прокси', 'zh-CN': '代理' }[code]!)
      await page.getByRole('option').first().click()
      await expect(section(page).locator('form')).toBeVisible()
      if (process.env.NYXD_SHOTS) await page.screenshot({ path: `${process.env.NYXD_SHOTS}/proxy-${code}-${theme}.png` })
      expect(await faults(page), `${code} ${theme}`).toEqual([])
      // The message floats over the page until it is closed: what lies under it is looked at then.
      await page.getByRole('alert').getByRole('button').last().click()
      expect(await outOfReach(page), `${code} ${theme}`).toEqual([])
      expect((await unreadable(page)).bad, `${code} ${theme}`).toEqual([])
    }
  })
