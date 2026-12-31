import { expect, test, type Page } from '@playwright/test'

import { readFileSync } from 'node:fs'

import { goTo, notice, open, ownSettings } from './helpers'

// Updates in Settings (app/src-tauri/src/update.rs): only in the desktop app's window, whose shell
// is stood in for here by a fake `window.__TAURI__` that answers as update.rs does and keeps the
// commands it was given.
test.describe.configure({ mode: 'serial' })

type Fake = { auto?: boolean; current?: string; notes?: string; can?: boolean; found?: { version: string; notes: string; date: string; packages?: boolean } | null; downloading?: boolean; exporting?: boolean; unfinished?: boolean; password?: boolean; checkFinds?: boolean; going?: boolean; slow?: boolean; error?: string; trouble?: string }

async function withShell(page: Page, fake: Fake) {
  await ownSettings(page)
  await page.addInitScript((fake: Fake) => {
    const view = {
      current: fake.current ?? '0.1.0', notes: fake.notes ?? '', can: fake.can ?? true, auto: fake.auto ?? true, checking: false, checked: false,
      found: fake.found ?? null, error: '', trouble: '', installFailed: false, unfinished: fake.unfinished ?? false, password: fake.password ?? false, installing: fake.going ?? false, downloading: fake.downloading ?? false, exporting: fake.exporting ?? false, done: fake.going ? 5 * 1048576 : 0, total: fake.going ? 20 * 1048576 : (null as number | null),
    }
    const calls: [string, unknown][] = []
    ;(globalThis as unknown as Record<string, unknown>).__calls = calls
    ;(globalThis as unknown as Record<string, unknown>).__TAURI__ = {
      core: {
        invoke: async (command: string, args: Record<string, unknown> = {}) => {
          calls.push([command, args])
          if (command === 'update_state') return { ...view }
          if (command === 'update_auto') { view.auto = !!args.on; return { ...view } }
          // As the shell: a look and an install are answered at their end, their state meanwhile.
          const ended = () => new Promise<void>((resolve) => ((globalThis as unknown as Record<string, unknown>).__end = resolve))
          if (command === 'update_check') {
            if (fake.slow) { view.checking = true; await ended(); view.checking = false }
            view.checked = true
            if (fake.error) { view.error = fake.error; view.trouble = fake.trouble ?? 'other' }
            else if (fake.checkFinds) view.found = { version: '0.2.0', notes: 'Faster sheets.', date: '2026-12-20' }
            return { ...view }
          }
          if (command === 'update_install') {
            if (fake.error) { view.error = fake.error; view.trouble = fake.trouble ?? 'other'; view.installFailed = true; return { ...view } }
            view.installing = true; view.done = 5 * 1048576; view.total = 20 * 1048576
            if (fake.slow) {
              ;(globalThis as unknown as Record<string, unknown>).__came = (mb: number) => { view.done = mb * 1048576 }
              await ended()
              view.installing = false; view.installFailed = true; view.error = 'the connection was closed'; view.trouble = 'offline'
            }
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
  await page.getByRole('navigation', { name: 'Stations' }).getByRole('button', { name: /^Settings/ }).click()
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
  await page.getByRole('button', { name: 'Check now' }).click()
  await expect(page.getByRole('status')).toHaveText('This is the newest version.')
  await expect(page.getByRole('button', { name: /^Install NyxDiffusion/ })).toHaveCount(0)
  const look = page.getByRole('switch')
  await expect(look).toBeChecked()
  await look.click()
  await expect(look).not.toBeChecked()
  // Asked at the start too, for what is new.
  expect((await calls(page)).filter(([name]) => name !== 'update_state')).toEqual([['update_check', {}], ['update_auto', { on: false }]])
})

test('a version found: its notes, asked first, Later changes nothing, then installed', async ({ page }) => {
  await withShell(page, { checkFinds: true })
  await openUpdates(page)
  await page.getByRole('button', { name: 'Check now' }).click()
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
  await expect(page.getByRole('button', { name: 'Check now' })).toBeDisabled()
  await expect(found.getByRole('button', { name: 'Install NyxDiffusion 0.2.0…' })).toBeDisabled()
  expect((await calls(page)).filter(([name]) => name === 'update_install')).toHaveLength(1)
})

test('[SHELL-034] the look and the download are seen while they go, though the shell answers at their end', async ({ page }) => {
  await withShell(page, { checkFinds: true, slow: true })
  await openUpdates(page)
  const status = page.getByRole('status')
  const end = () => page.evaluate(() => (globalThis as unknown as { __end: () => void }).__end())
  await page.getByRole('button', { name: 'Check now' }).click()
  await expect(status).toHaveText('Checking…')
  await expect(page.getByRole('button', { name: 'Check now' })).toBeDisabled()
  await end()
  await expect(status).toHaveText('NyxDiffusion 0.2.0 is available.')
  const found = page.getByRole('region', { name: 'The new version' })
  const install = found.getByRole('button', { name: 'Install NyxDiffusion 0.2.0…' })
  await install.click()
  await found.getByRole('button', { name: 'Install and restart' }).click()
  await expect(status).toHaveText('Downloading: 5.0 of 20.0 MB')
  await expect(install).toBeDisabled()
  await page.evaluate(() => (globalThis as unknown as { __came: (mb: number) => void }).__came(12.5))
  await expect(status).toHaveText('Downloading: 12.5 of 20.0 MB')
  // Another part of Settings and back: it is there still.
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Fonts' }).click()
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Updates' }).click()
  await expect(status).toHaveText('Downloading: 12.5 of 20.0 MB')
  await end()
  await expect(page.getByRole('alert').locator('p')).toHaveText('Could not reach GitHub. Check the connection and try again.')
  await expect(install).toBeEnabled()
})

test('[SHELL-036] an update is seen from every station: begun in the tray, at its end and when it fails', async ({ page }) => {
  await withShell(page, { found: { version: '0.2.0', notes: '', date: '' }, slow: true })
  await open(page)
  const mark = page.locator('header').getByRole('button', { name: /^Downloads/ })
  await expect(mark).toHaveCount(0)
  // The tray asks the shell, not the page: the page only hears that something began.
  const tray = (command: string) => page.evaluate((command) => {
    void (globalThis as unknown as { __TAURI__: { core: { invoke: (command: string) => Promise<unknown> } } }).__TAURI__.core.invoke(command)
    window.dispatchEvent(new Event('nyx-update'))
  }, command)
  const came = (mb: number) => page.evaluate((mb) => (globalThis as unknown as { __came: (mb: number) => void }).__came(mb), mb)
  const end = () => page.evaluate(() => (globalThis as unknown as { __end: () => void }).__end())
  await tray('update_check')
  await mark.click()
  const own = page.getByRole('dialog', { name: 'Downloads' }).getByRole('group', { name: 'Update of the program' })
  await expect(own).toContainText('Looking for a new version…')
  await end()
  await expect(mark).toHaveCount(0)

  await tray('update_install')
  await expect(notice(page)).toContainText('NyxDiffusion 0.2.0 is downloading. Then the program closes and opens again by itself.')
  await expect(mark).toHaveText('25%')
  await goTo(page, 'Library')
  await came(12.5)
  await expect(mark).toHaveText('63%')
  await mark.click()
  await expect(own).toContainText('12.5 of 20.0 MB, then the program closes and opens again by itself.')
  await expect(own.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '63')
  await page.keyboard.press('Escape')
  // Here whole: said before the window goes.
  await came(20)
  await expect(notice(page)).toContainText('NyxDiffusion 0.2.0 is downloaded. The program closes to install it and opens again by itself.')

  await expect(page.getByText('NyxDiffusion 0.2.0 is downloading.')).toHaveCount(0)

  await end()
  await expect(mark).toHaveClass(/text-destructive/)
  await expect(page.getByText('The program closes to install it')).toHaveCount(0)
  await mark.click()
  await expect(own).toContainText('Could not reach GitHub. Check the connection and try again.')
  await own.getByRole('button', { name: 'Show in Settings' }).click()
  await expect(page.getByRole('alert').getByRole('button', { name: 'Try again' })).toBeVisible()
  await mark.click()
  await page.getByRole('dialog', { name: 'Downloads' }).getByRole('button', { name: 'Clear finished' }).click()
  await expect(mark).toHaveCount(0)
})

test('[SHELL-036] a page loaded while an update goes shows it at once', async ({ page }) => {
  await withShell(page, { found: { version: '0.2.0', notes: '', date: '' }, going: true })
  await open(page)
  await expect(page.locator('header').getByRole('button', { name: 'Downloads: 25%' })).toBeVisible()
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
    await page.getByRole('button', { name: 'Check now' }).click()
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
  await page.getByRole('button', { name: 'Check now' }).click()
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
  await expect(found.getByText('Its first start may also download new Python packages, about 3 GB.', { exact: false })).toBeVisible()
  await expect(found.locator('.text-destructive')).toHaveText('A file is still downloading. Installing stops it; started again later, it usually goes on from where it stopped.')
})

test('[SAFE-018] asked first: an export that is still running', async ({ page }) => {
  await withShell(page, { found: { version: '0.2.0', notes: '', date: '', packages: false }, exporting: true })
  await openUpdates(page)
  const found = page.getByRole('region', { name: 'The new version' })
  await found.getByRole('button', { name: 'Install NyxDiffusion 0.2.0…' }).click()
  await expect(found.locator('.text-destructive')).toHaveText('An export is still running. Installing stops it: the files it has saved stay, the others are not made.')
})

test('[SHELL-019] an install that stopped halfway is said, and nothing is called the newest', async ({ page }) => {
  await withShell(page, { unfinished: true })
  await openUpdates(page)
  await expect(page.getByText('The last installation stopped halfway, so files of two versions are mixed.', { exact: false })).toBeVisible()
  await page.getByRole('button', { name: 'Check now' }).click()
  await expect(page.getByRole('button', { name: 'Check now' })).toBeEnabled()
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
  await expect(page.getByRole('button', { name: 'Check now' })).toHaveCount(0)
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

const VERSION = (JSON.parse(readFileSync(new URL('../../app/src-tauri/tauri.conf.json', import.meta.url), 'utf8')) as { version: string }).version
const news = (page: Page, version = VERSION) => page.getByRole('region', { name: `What is new in ${version}` })

const NOTES = `# What is new in ${VERSION}\n\nThe first release.\n\n### Pictures\n- Drafts\n- **Hires fix**\n${'\n### More\n- A thing\n'.repeat(12)}`

test('what is new in this version, without a net: in English, the words around it in the language of the page', async ({ page }) => {
  await withShell(page, { current: VERSION, notes: NOTES })
  await openUpdates(page)
  await expect(news(page).getByText('The first release.')).toBeVisible()
  await expect(news(page).getByRole('listitem').first()).toHaveText('Drafts')
  // The first line is the name of the section already.
  await expect(news(page).getByText('# What')).toHaveCount(0)
  await expect(news(page).getByText(/made without the notes/)).toHaveCount(0)
  await expect(news(page).getByRole('link', { name: 'All versions on GitHub' })).toHaveAttribute('href', 'https://github.com/KazeKaze93/nyxdiffusion/releases')
  for (const [code, title] of [['ru', `Что нового в ${VERSION}`], ['zh-CN', `${VERSION}`]] as const) {
    await page.evaluate((code) => window.localStorage.setItem('nyxdiffusion.language', code), code)
    await page.reload()
    // Loaded anew, the page is on Settings still.
    await page.locator('nav[aria-label="Настройки"] button, nav[aria-label="设置"] button').filter({ hasText: /^(Обновления|更新)$/ }).click()
    const own = page.locator('[data-setting="news"]')
    await expect(own.getByRole('heading').first()).toContainText(title)
    await expect(own.getByRole('listitem').first()).toHaveText('Drafts')
    await expect(own.locator('[lang="en"]')).toHaveCount(1)
  }
})

test('a build without the notes of its version says so and leads to them, with no error', async ({ page }) => {
  await withShell(page, { current: VERSION })
  await openUpdates(page)
  await expect(news(page).getByText('This copy was made without the notes of its version. The notes of every release are on GitHub.')).toBeVisible()
  await expect(news(page).getByRole('link', { name: 'All versions on GitHub' })).toBeVisible()
  await expect(news(page).getByRole('listitem')).toHaveCount(0)
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('the notes of the version on offer: marks drawn, HTML and other links as plain text, the button above them', async ({ page }) => {
  const notes = [
    '# What is new in 0.2.0', '', '### Faster', '- **Hires fix** takes `half` the time,', '  on every card', '* [Read more](https://example.com/a?b=1)',
    '', '<img src=x onerror="window.hurt=1"> <b>bold</b>', '[press](javascript:window.hurt=1) [plain](http://example.com)', '- **open',
  ].join('\r\n')
  await withShell(page, { found: { version: '0.2.0', notes, date: '' } })
  await openUpdates(page)
  const found = page.getByRole('region', { name: 'The new version' })
  await expect(found.getByRole('heading', { name: 'Faster' })).toBeVisible()
  await expect(found.getByRole('listitem')).toHaveText(['Hires fix takes half the time, on every card', 'Read more', '**open'])
  await expect(found.locator('strong')).toHaveText('Hires fix')
  await expect(found.locator('code')).toHaveText('half')
  await expect(found.getByRole('link')).toHaveCount(1)
  await expect(found.getByRole('link')).toHaveAttribute('href', 'https://example.com/a?b=1')
  await expect(found.getByText('<img src=x onerror="window.hurt=1"> <b>bold</b>')).toBeVisible()
  await expect(found.locator('img, b')).toHaveCount(0)
  expect(await page.evaluate(() => 'hurt' in window)).toBe(false)
  const button = (await found.getByRole('button', { name: 'Install NyxDiffusion 0.2.0…' }).boundingBox())!
  expect(button.y).toBeLessThan((await found.getByRole('heading', { name: 'Faster' }).boundingBox())!.y)
})

test('[SHELL-035] a numbered list of the notes stands as a list with its numbers, a broken line goes on', async ({ page }) => {
  const notes = ['# What is new in 0.2.0', '', 'To begin:', '1. Choose a model,', '   any of them', '2. Write a **prompt**', '', '3) Generate', '- a point', '', 'The first was out in', '2026. Many followed.'].join('\n')
  await withShell(page, { found: { version: '0.2.0', notes, date: '' } })
  await openUpdates(page)
  const found = page.getByRole('region', { name: 'The new version' })
  await expect(found.locator('ol > li')).toHaveText(['Choose a model, any of them', 'Write a prompt', 'Generate'])
  await expect(found.locator('ul > li')).toHaveText(['a point'])
  await expect(found.getByText('To begin:', { exact: true })).toBeVisible()
  await expect(found.getByText('The first was out in 2026. Many followed.', { exact: true })).toBeVisible()
})

test('once after an update a notice leads to what is new; not at the first start, nor after going back', async ({ page }) => {
  await withShell(page, { current: VERSION, notes: NOTES })
  const kept = () => page.evaluate(() => window.localStorage.getItem('nyxdiffusion.version'))
  const said = page.getByText(`NyxDiffusion is updated to ${VERSION}.`)
  await open(page)
  await expect.poll(kept).toBe(VERSION)
  await expect(said).toHaveCount(0)

  await page.evaluate(() => window.localStorage.setItem('nyxdiffusion.version', '0.0.9'))
  await page.reload()
  await page.setViewportSize({ width: 960, height: 520 })
  await expect(notice(page)).toContainText(`NyxDiffusion is updated to ${VERSION}.`)
  expect(await kept()).toBe(VERSION)
  await page.getByRole('button', { name: 'What is new', exact: true }).click()
  // Read from its beginning, in a small window too.
  await expect(news(page).getByRole('heading').first()).toBeInViewport()
  await expect.poll(async () => (await news(page).boundingBox())!.y).toBeLessThan(120)
  await page.reload()
  await expect(page.getByRole('navigation', { name: 'Stations' })).toBeVisible()
  await page.waitForTimeout(700)
  await expect(said).toHaveCount(0)

  await page.evaluate(() => window.localStorage.setItem('nyxdiffusion.version', '10.0.0'))
  await page.reload()
  await expect.poll(kept).toBe(VERSION)
  await expect(said).toHaveCount(0)
})

test('an update while nobody looks at the window is said once it is looked at', async ({ page }) => {
  await withShell(page, { current: VERSION, notes: NOTES })
  await page.addInitScript(() => {
    window.localStorage.setItem('nyxdiffusion.version', '0.0.9')
    document.hasFocus = () => !!(window as unknown as { looked?: boolean }).looked
  })
  await open(page)
  await page.waitForTimeout(500)
  const said = page.getByText(`NyxDiffusion is updated to ${VERSION}.`)
  await expect(said).toHaveCount(0)
  await page.evaluate(() => {
    ;(window as unknown as { looked: boolean }).looked = true
    window.dispatchEvent(new Event('focus'))
  })
  await expect(said).toBeVisible()
})

const out = (page: Page) => page.getByRole('status').filter({ hasText: 'NyxDiffusion 0.2.0 is out.' })
const dot = (page: Page) => page.getByRole('navigation', { name: 'Stations' }).getByRole('img', { name: 'NyxDiffusion 0.2.0 is out.' })
/** The shell looks by itself, as it does after the start and once a day. */
const looks = (page: Page) =>
  page.evaluate(async () => {
    await (globalThis as unknown as { __TAURI__: { core: { invoke: (command: string) => Promise<unknown> } } }).__TAURI__.core.invoke('update_check')
    window.dispatchEvent(new Event('nyx-update'))
  })

test('[SHELL-038] a new version is told of once on the open station and leads to what is new; the mark at Settings stays until it is installed', async ({ page }) => {
  await withShell(page, { checkFinds: true })
  await open(page)
  await goTo(page, 'Library')
  await expect(dot(page)).toHaveCount(0)
  await page.locator('input:visible').first().focus()
  const focused = () => page.evaluate(() => document.activeElement?.tagName)
  const was = await focused()
  await looks(page)
  await expect(out(page)).toBeVisible()
  await expect(dot(page)).toHaveCount(1)
  expect(await focused()).toBe(was)
  // Nothing is installed by itself.
  expect((await calls(page)).map(([name]) => name)).not.toContain('update_install')
  await out(page).getByRole('button', { name: 'What is new' }).click()
  const found = page.getByRole('region', { name: 'The new version' })
  await expect(found.getByRole('heading')).toBeInViewport()
  await expect(found.getByText('Faster sheets.')).toBeVisible()
  // Found again the next day: not said a second time.
  await goTo(page, 'Library')
  await looks(page)
  await expect(dot(page)).toHaveCount(1)
  await page.waitForTimeout(500)
  await expect(out(page)).toHaveCount(0)
  // After a start, before any look: the mark is there, the words are not.
  await page.reload()
  await expect(dot(page)).toHaveCount(1)
  await looks(page)
  await page.waitForTimeout(500)
  await expect(out(page)).toHaveCount(0)
})

test('[SHELL-038] installed, the mark is gone; the version after it is told of again', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('nyxdiffusion.update-told', '0.1.9'))
  await withShell(page, { current: '0.1.9', checkFinds: true })
  await open(page)
  await expect(page.getByRole('navigation', { name: 'Stations' })).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'Stations' }).getByRole('img', { name: / is out\.$/ })).toHaveCount(0)
  await looks(page)
  await expect(out(page)).toBeVisible()
  await expect(dot(page)).toHaveCount(1)
})

test('[SHELL-039] with the option off there is no notice and no mark; a failed look says nothing outside Settings', async ({ page }) => {
  await withShell(page, { auto: false, checkFinds: true })
  await openUpdates(page)
  await page.getByRole('button', { name: 'Check now' }).click()
  await expect(page.getByRole('region', { name: 'The new version' })).toBeVisible()
  await goTo(page, 'Library')
  await page.waitForTimeout(500)
  await expect(out(page)).toHaveCount(0)
  await expect(dot(page)).toHaveCount(0)
})

test('[SHELL-039] a look by itself without a net is silent', async ({ page }) => {
  await withShell(page, { error: 'error sending request for url', trouble: 'offline' })
  await open(page)
  await goTo(page, 'Library')
  await looks(page)
  await page.waitForTimeout(500)
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(page.getByText('Could not reach GitHub')).toHaveCount(0)
  await expect(page.getByRole('navigation', { name: 'Stations' }).getByRole('img', { name: / is out\.$/ })).toHaveCount(0)
})
