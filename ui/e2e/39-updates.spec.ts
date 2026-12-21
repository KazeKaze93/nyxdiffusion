import { expect, test, type Page } from '@playwright/test'

import { open } from './helpers'

// Updates in Settings (app/src-tauri/src/update.rs): only in the desktop app's window, whose shell
// is stood in for here by a fake `window.__TAURI__` that answers as update.rs does and keeps the
// commands it was given.
test.describe.configure({ mode: 'serial' })

type Fake = { can?: boolean; found?: { version: string; notes: string; date: string } | null; checkFinds?: boolean; error?: string }

async function withShell(page: Page, fake: Fake) {
  await page.addInitScript((fake: Fake) => {
    const view = {
      current: '0.1.0', can: fake.can ?? true, auto: true, checking: false, checked: false,
      found: fake.found ?? null, error: '', installing: false, done: 0, total: null as number | null,
    }
    const calls: [string, unknown][] = []
    ;(globalThis as unknown as Record<string, unknown>).__calls = calls
    ;(globalThis as unknown as Record<string, unknown>).__TAURI__ = {
      core: {
        invoke: async (command: string, args: Record<string, unknown> = {}) => {
          calls.push([command, args])
          if (command === 'update_state') return { ...view }
          if (command === 'update_auto') { view.auto = !!args.on; return { ...view } }
          if (command === 'update_check') {
            view.checked = true
            if (fake.error) view.error = fake.error
            else if (fake.checkFinds) view.found = { version: '0.2.0', notes: 'Faster sheets.', date: '2026-12-20' }
            return { ...view }
          }
          if (command === 'update_install') {
            view.installing = true; view.done = 5 * 1048576; view.total = 20 * 1048576
            return { ...view }
          }
          return undefined
        },
      },
    }
  }, fake)
}

const calls = (page: Page) => page.evaluate(() => ((globalThis as unknown as { __calls: [string, unknown][] }).__calls).filter(([name]) => name.startsWith('update_')))

const openUpdates = async (page: Page) => {
  await open(page)
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Updates' }).click()
}

test('a browser tab has no Updates in Settings', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const nav = page.getByRole('navigation', { name: 'Settings' })
  await expect(nav.getByRole('button', { name: 'Fonts' })).toBeVisible()
  await expect(nav.getByRole('button', { name: 'Updates' })).toHaveCount(0)
})

test('looked for, nothing newer; the look at the start switched off', async ({ page }) => {
  await withShell(page, {})
  await openUpdates(page)
  await expect(page.getByText('This is NyxDiffusion 0.1.0.')).toBeVisible()
  await expect(page.getByRole('status')).toHaveText('')
  await page.getByRole('button', { name: 'Look now' }).click()
  await expect(page.getByRole('status')).toHaveText('This is the newest version.')
  await expect(page.getByRole('button', { name: /^Install NyxDiffusion/ })).toHaveCount(0)
  const look = page.getByRole('switch')
  await expect(look).toBeChecked()
  await look.click()
  await expect(look).not.toBeChecked()
  expect(await calls(page)).toEqual([['update_state', {}], ['update_check', {}], ['update_auto', { on: false }]])
})

test('a version found: its notes, asked first, Later changes nothing, then installed', async ({ page }) => {
  await withShell(page, { checkFinds: true })
  await openUpdates(page)
  await page.getByRole('button', { name: 'Look now' }).click()
  await expect(page.getByRole('status')).toHaveText('NyxDiffusion 0.2.0 is available.')
  const found = page.getByRole('region', { name: 'The new version' })
  await expect(found.getByRole('heading')).toHaveText('NyxDiffusion 0.2.0, 2026-12-20')
  await expect(found.getByText('Faster sheets.')).toBeVisible()
  await found.getByRole('button', { name: 'Install NyxDiffusion 0.2.0…' }).click()
  await expect(found.getByText('The app closes, the new version is installed, and the app restarts.')).toBeVisible()
  // No job runs and nothing is unkept: no warning.
  await expect(found.locator('.text-destructive')).toHaveCount(0)
  await found.getByRole('button', { name: 'Later' }).click()
  await expect(found.getByRole('button', { name: 'Install and restart' })).toHaveCount(0)
  expect((await calls(page)).map(([name]) => name)).not.toContain('update_install')
  await found.getByRole('button', { name: 'Install NyxDiffusion 0.2.0…' }).click()
  await found.getByRole('button', { name: 'Install and restart' }).click()
  await expect(page.getByRole('status')).toHaveText('Downloading: 5.0 of 20.0 MB')
  await expect(page.getByRole('button', { name: 'Look now' })).toBeDisabled()
  await expect(found.getByRole('button', { name: 'Install NyxDiffusion 0.2.0…' })).toBeDisabled()
  expect((await calls(page)).filter(([name]) => name === 'update_install')).toHaveLength(1)
})

test('a version found at the start shows without a look; a release with no notes or date', async ({ page }) => {
  await withShell(page, { found: { version: '0.3.0', notes: '', date: '' } })
  await openUpdates(page)
  const found = page.getByRole('region', { name: 'The new version' })
  await expect(found.getByRole('heading')).toHaveText('NyxDiffusion 0.3.0')
  await expect(found.locator('p')).toHaveCount(0)
})

test('a failed look says why', async ({ page }) => {
  await withShell(page, { error: 'the signature is not valid' })
  await openUpdates(page)
  await page.getByRole('button', { name: 'Look now' }).click()
  await expect(page.getByText('Could not update: the signature is not valid')).toBeVisible()
  await expect(page.getByRole('status')).toHaveText('')
})

test('a build without the key cannot update', async ({ page }) => {
  await withShell(page, { can: false })
  await openUpdates(page)
  await expect(page.getByText('This build cannot update itself', { exact: false })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Look now' })).toHaveCount(0)
  await expect(page.getByRole('switch')).toHaveCount(0)
})

test('asked while a job runs: its warning', async ({ page }) => {
  await withShell(page, { found: { version: '0.2.0', notes: '', date: '' } })
  const running = { id: 'j1', kind: 'sheet', state: 'running', total: 4, done: 1, progress: 0.3, error: '', pictures: [], sheet: '' }
  await page.route('**/nyxdiffusion/jobs', (route) => route.fulfill({ json: { jobs: [running] } }))
  await openUpdates(page)
  const found = page.getByRole('region', { name: 'The new version' })
  await found.getByRole('button', { name: 'Install NyxDiffusion 0.2.0…' }).click()
  await expect(found.getByText('A job is still running. Installing stops it, and what it has not made yet is lost.')).toBeVisible()
})
