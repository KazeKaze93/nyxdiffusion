import { expect, test, type Page } from '@playwright/test'

import { open, ownSettings } from './helpers'

// Updates in Settings (app/src-tauri/src/update.rs): only in the desktop app's window, whose shell
// is stood in for here by a fake `window.__TAURI__` that answers as update.rs does and keeps the
// commands it was given.
test.describe.configure({ mode: 'serial' })

type Fake = { can?: boolean; found?: { version: string; notes: string; date: string; packages?: boolean } | null; downloading?: boolean; unfinished?: boolean; password?: boolean; checkFinds?: boolean; error?: string; trouble?: string }

async function withShell(page: Page, fake: Fake) {
  await ownSettings(page)
  await page.addInitScript((fake: Fake) => {
    const view = {
      current: '0.1.0', can: fake.can ?? true, auto: true, checking: false, checked: false,
      found: fake.found ?? null, error: '', trouble: '', installFailed: false, unfinished: fake.unfinished ?? false, password: fake.password ?? false, installing: false, downloading: fake.downloading ?? false, done: 0, total: null as number | null,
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
            if (fake.error) { view.error = fake.error; view.trouble = fake.trouble ?? 'other' }
            else if (fake.checkFinds) view.found = { version: '0.2.0', notes: 'Faster sheets.', date: '2026-12-20' }
            return { ...view }
          }
          if (command === 'update_install') {
            if (fake.error) { view.error = fake.error; view.trouble = fake.trouble ?? 'other'; view.installFailed = true; return { ...view } }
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
  await expect(page.getByText('Current version: 0.1.0')).toBeVisible()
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

for (const [trouble, said] of [
  ['offline', 'Could not reach GitHub. Check the connection and try again.'],
  // [SHELL-013] GitHub's own error is not "the newest version".
  ['refused', 'GitHub answered with an error. Try again later.'],
  ['unreadable', 'The new version’s description could not be read. Try again later.'],
  // [SHELL-021] An app from a .deb is not offered the AppImage.
  ['package', 'This release has no package for your system.'],
  ['other', 'Could not check for a new version.'],
] as const) {
  test(`a failed look (${trouble}) says why in plain words; the updater's own words under Details`, async ({ page }) => {
    await withShell(page, { error: 'error sending request for url', trouble })
    await openUpdates(page)
    await page.getByRole('button', { name: 'Look now' }).click()
    const alert = page.getByRole('alert')
    await expect(alert.locator('p')).toHaveText(said)
    await expect(alert.getByText('error sending request for url')).toBeHidden()
    await expect(page.getByRole('status')).toHaveText('')
    await alert.getByText('Details of the error').click()
    await expect(alert.getByText('error sending request for url')).toBeVisible()
    await alert.getByRole('button', { name: 'Try again' }).click()
    expect((await calls(page)).filter(([name]) => name === 'update_check')).toHaveLength(2)
  })
}

test('an installer not signed by the author: said so, and Try again installs again', async ({ page }) => {
  await withShell(page, { found: { version: '0.2.0', notes: '', date: '' }, error: 'the signature is not valid', trouble: 'signature' })
  await openUpdates(page)
  const found = page.getByRole('region', { name: 'The new version' })
  await found.getByRole('button', { name: 'Install NyxDiffusion 0.2.0…' }).click()
  await found.getByRole('button', { name: 'Install and restart' }).click()
  await expect(page.getByRole('alert').locator('p')).toHaveText('The download is not signed by the author, so nothing was installed.')
  await page.getByRole('alert').getByRole('button', { name: 'Try again' }).click()
  expect((await calls(page)).filter(([name]) => name === 'update_install')).toHaveLength(2)
})

test('[SHELL-010] a look that failed with a version found before: said as a look, and Try again looks, not installs', async ({ page }) => {
  await withShell(page, { found: { version: '0.2.0', notes: '', date: '' }, error: 'the disk is full' })
  await openUpdates(page)
  await page.getByRole('button', { name: 'Look now' }).click()
  await expect(page.getByRole('alert').locator('p')).toHaveText('Could not check for a new version.')
  await page.getByRole('alert').getByRole('button', { name: 'Try again' }).click()
  await expect.poll(async () => (await calls(page)).filter(([name]) => name === 'update_check').length).toBe(2)
  expect((await calls(page)).filter(([name]) => name === 'update_install')).toHaveLength(0)
})

test('[SHELL-018] asked first: the Python packages of the new version, and a file still downloading', async ({ page }) => {
  await withShell(page, { found: { version: '0.2.0', notes: '', date: '', packages: true }, downloading: true })
  await openUpdates(page)
  const found = page.getByRole('region', { name: 'The new version' })
  await found.getByRole('button', { name: 'Install NyxDiffusion 0.2.0…' }).click()
  await expect(found.getByText('Its first start may also download new Python packages, up to 3–4 GB.', { exact: false })).toBeVisible()
  await expect(found.locator('.text-destructive')).toHaveText('A file is still downloading. Installing stops it; started again later, it usually goes on from where it stopped.')
})

test('[SHELL-019] an install that stopped halfway is said, and nothing is called the newest', async ({ page }) => {
  await withShell(page, { unfinished: true })
  await openUpdates(page)
  await expect(page.getByText('The last installation stopped halfway, so files of two versions are mixed.', { exact: false })).toBeVisible()
  await page.getByRole('button', { name: 'Look now' }).click()
  await expect(page.getByRole('button', { name: 'Look now' })).toBeEnabled()
  await expect(page.getByText('This is the newest version.')).toHaveCount(0)
})

test('[SHELL-021] a .deb: the password is said before the install; without it nothing was installed', async ({ page }) => {
  await withShell(page, { found: { version: '0.2.0', notes: '', date: '' }, password: true, error: 'Failed to install package', trouble: 'denied' })
  await openUpdates(page)
  const found = page.getByRole('region', { name: 'The new version' })
  await found.getByRole('button', { name: 'Install NyxDiffusion 0.2.0…' }).click()
  await expect(found.getByText('Linux will ask for the administrator’s password.')).toBeVisible()
  await found.getByRole('button', { name: 'Install and restart' }).click()
  await expect(page.getByRole('alert').locator('p')).toHaveText('The package was not installed: Linux did not get the administrator’s password or refused the package.')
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
