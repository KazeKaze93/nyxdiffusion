import fs from 'node:fs'

import { expect, test, type Page } from '@playwright/test'

import { open } from './helpers'

// The app's own page (app/splash): setup, the engine starting, a failure. It is opened from disk
// with a fake `window.__TAURI__` that answers as the shell (app/src-tauri/src/main.rs) does and
// keeps the commands it was given. And the engine's page telling the shell its look (set_look).

const SPLASH = new URL('../../app/splash/index.html', import.meta.url).href

/** A computed style of an element (the e2e build has no DOM types). */
const styleOf = (locator: import('@playwright/test').Locator, name: string) =>
  locator.evaluate((element, name) => (globalThis as unknown as { getComputedStyle: (of: unknown) => Record<string, string> }).getComputedStyle(element)[name], name)

type Fake = { look?: string[]; failed?: string; waits?: string; configured?: boolean; lines?: string[]; setup?: Record<string, unknown>; words?: Record<string, string>; proxy?: Record<string, unknown> }

async function withShell(page: Page, fake: Fake) {
  await page.addInitScript((fake: Fake) => {
    const calls: [string, unknown][] = []
    const lines = fake.lines ?? ['Loading the core', 'RuntimeError: CUDA out of memory.']
    const global = globalThis as unknown as Record<string, unknown>
    global.__calls = calls
    global.__TAURI__ = {
      event: { listen: async (name: string, hear: (event: unknown) => void) => ((((global.__heard ??= {}) as Record<string, unknown>)[name] = hear), () => undefined) },
      core: {
        invoke: async (command: string, args: Record<string, unknown> = {}) => {
          calls.push([command, args])
          if (command === 'look') {
            if (!fake.look) throw new Error('an older shell')
            return fake.look
          }
          if (command === 'words') return { code: fake.words ? 'ru' : 'en', strings: fake.words ?? {} }
          if (command === 'engine_lines') return lines
          if (command === 'engine_status') return fake.failed ? { phase: 'failed', message: fake.failed, lines } : fake.waits ? { phase: 'stopped', message: fake.waits, lines: [] } : { phase: 'starting', message: '', lines }
          if (command === 'setup_info') {
            return { root: 'D:/Nyx', settings: { models: { root: 'D:/Models' } }, nvidia: true, cards: 'a card', small: 0, models: ['D:/Models'], comfyui: [], old_data: [], library_has_data: true, configured: !!fake.configured, ...fake.setup }
          }
          if (command === 'proxy_state') return fake.proxy
          if (command === 'proxy_set' && (args.proxy as { address?: string }).address === 'nonsense') throw 'That does not look like the address of a proxy: write it as http://host:8080 or socks5://host:1080.'
          return undefined
        },
      },
    }
  }, fake)
}

const calls = (page: Page, name: string) =>
  page.evaluate((name) => ((globalThis as unknown as { __calls: [string, unknown][] }).__calls).filter(([command]) => command === name), name)

test('the start page takes the look of the engine page: light, and still with less motion', async ({ page }) => {
  await withShell(page, { look: ['light', 'less'], configured: true })
  await page.goto(SPLASH + '#start')
  const root = page.locator('html')
  await expect(root).toHaveAttribute('data-theme', 'light')
  await expect(root).toHaveAttribute('data-motion', 'less')
  await expect(page.getByRole('heading', { name: 'Starting the engine' })).toBeVisible()
  // Dark text on the orange: the page's primary-foreground, not white.
  const card = await styleOf(page.locator('#start'), 'backgroundColor')
  expect(card).toBe('rgb(255, 255, 255)')
  // With less motion a step's card only fades in, shorter, and the figure stands still.
  expect(await styleOf(page.locator('#start'), 'animationName')).toBe('fade')
  expect(await styleOf(page.locator('#start'), 'animationDuration')).toBe('0.12s')
  await expect(page.locator('#figure')).toHaveClass(/roam/)
  expect(await styleOf(page.locator('#figure'), 'animationName')).toBe('none')
  expect(await styleOf(page.locator('#figure .spark-figure'), 'animationName')).toBe('none')
  expect(await styleOf(page.locator('#stages li.now .sign'), 'animationName')).toBe('none')
})

test('[SPLASH-001] an error of the engine is shown as it is, not translated by a piece of it', async ({ page }) => {
  const words = { '{0} of {1}': '{0} из {1}', 'The engine did not start: {0}': 'Движок не запустился: {0}' }
  await withShell(page, { failed: 'RuntimeError: CUDA out of memory.', configured: true, words })
  await page.goto(SPLASH + '#failed')
  await expect(page.locator('#failed')).toContainText('RuntimeError: CUDA out of memory.')
  await expect(page.locator('#failed')).not.toContainText('из')
})

/** What the shell does from the tray: the same page at another step (main.rs show_splash). */
const go = (page: Page, step: string) =>
  page.evaluate((step) => { (globalThis as unknown as { location: { hash: string } }).location.hash = step }, step)

test('[SHELL-011] the tray opens the settings and starts the engine again while the start page is shown', async ({ page }) => {
  await withShell(page, { configured: true })
  await page.goto(SPLASH + '#start')
  await expect(page.locator('#start')).toBeVisible()
  await go(page, 'setup')
  await expect(page.locator('#setup')).toBeVisible()
  await expect(page.locator('#start')).toBeHidden()
  // "Restart the engine", twice: each asks the shell to start it.
  await go(page, 'start')
  await expect(page.locator('#start')).toBeVisible()
  await go(page, 'start')
  await expect.poll(async () => (await calls(page, 'start_engine')).length).toBe(3)
})

test('[SHELL-012] Set up and start can be pressed again when the setup is opened after a failed start', async ({ page }) => {
  await withShell(page, { configured: false, failed: 'No folder of models to run with. Choose it in Settings.' })
  await page.goto(SPLASH)
  await page.locator('#save').click()
  await expect(page.locator('#failed')).toBeVisible()
  await page.locator('#to-setup').click()
  await expect(page.locator('#setup')).toBeVisible()
  await expect(page.locator('#save')).toBeEnabled()
  // The failure's watch is over: it does not take the setup away.
  await page.waitForTimeout(1300)
  await expect(page.locator('#setup')).toBeVisible()
})

// Lines as the engine and uv write them (app/splash/splash.js reads its steps from them).
const ENGINE = ['[INFO] Detail log: D:/Nyx/Engine/comfyui_detail.log', '[INFO] Total VRAM 16275 MB', '[INFO] Adding extra search path checkpoints D:/Models/StableDiffusion']
const INSTALL = ['uv python install 3.12', 'uv venv', 'uv pip sync', 'Resolved 37 packages']
for (let i = 0; i < 37; i++) INSTALL.push(`   Downloading package-${i}`)
for (let i = 0; i < 14; i++) INSTALL.push(`   Downloaded package-${i}`)

const steps = (page: Page) => page.locator('#stages li:not([hidden])')

test('a start without an install shows the steps of the engine itself, read from its lines', async ({ page }) => {
  await withShell(page, { look: ['dark', 'system', 'list', 'spark'], configured: true, lines: ENGINE })
  await page.goto(SPLASH + '#start')
  await expect(steps(page)).toHaveText(["Loading ComfyUI's core", 'Finding your models', 'Loading the tools', 'Opening the page'])
  await expect(page.locator('#stages li.done:not([hidden])')).toHaveText(["Loading ComfyUI's core"])
  await expect(page.locator('#stages li.now')).toHaveText('Finding your models')
  // The step at work has its line, and its share is not known: the spark runs to and fro on it.
  const line = page.locator('#stages li.now .step-line')
  await expect(line).toBeVisible()
  await expect(line).toHaveClass(/roam/)
  await expect(line.locator('#figure')).toHaveClass(/roam/)
  await expect(page.locator('#figure .spark-figure')).toBeVisible()
  // With a figure the running segment is hidden: the figure is what runs.
  await expect(line.locator('i')).toBeHidden()
  // Step 2 of 4, half done: 37.5% of the whole start.
  await expect(page.locator('#progress')).toHaveAttribute('aria-valuenow', '38')
  await expect(page.locator('#progress')).toHaveAttribute('aria-valuetext', 'Finding your models')
  // The list has no ring and no big name; those are the other looks'.
  await expect(page.locator('.ring-box')).toBeHidden()
  await expect(page.locator('#now-name')).toBeHidden()
})

test('an install shows its steps first, with the packages counted and the figure at their share', async ({ page }) => {
  await withShell(page, { look: ['light', 'system', 'list', 'spark'], configured: true, lines: INSTALL })
  await page.goto(SPLASH + '#start')
  await expect(steps(page)).toHaveCount(9)
  await expect(page.locator('#stages li.done:not([hidden])')).toHaveCount(3)
  await expect(page.locator('#stages li.now .name')).toHaveText('Downloading the packages')
  await expect(page.locator('#download-count')).toHaveText('14 of 37')
  const line = page.locator('#stages li.now .step-line')
  await expect(line).not.toHaveClass(/roam/)
  await expect(line.locator('i')).toHaveAttribute('style', /width: 37\.8%/)
  await expect(page.locator('#figure')).not.toHaveClass(/roam/)
  await expect(page.locator('#figure')).toHaveAttribute('style', /left: 37\.8%/)
  await expect(page.locator('#figure .spark-figure')).toBeVisible()
  // Only the step at work has a line; the waiting ones are plain rows.
  await expect(page.locator('#stages .step-line:visible')).toHaveCount(1)
})

test('[SHELL-029] the first download is told in megabytes, and goes on while the largest package comes', async ({ page }) => {
  await withShell(page, { look: ['light', 'system', 'list', 'spark'], configured: true, lines: INSTALL })
  await page.goto(SPLASH + '#start')
  const came = (came: number, all: number) =>
    page.evaluate((payload) => (globalThis as unknown as { __heard: Record<string, (event: unknown) => void> }).__heard['install-came']({ payload }), { came: came * 1048576, all: all * 1048576 })
  const count = page.locator('#download-count')
  const share = page.locator('#stages li.now .step-line i')
  await expect(count).toHaveText('14 of 37')
  // Nothing is known of it yet: the packages stay counted.
  await came(0, 0)
  await expect(count).toHaveText('14 of 37')
  await came(641, 2564)
  await expect(count).toHaveText('about 641 of 2,564 MB')
  await expect(share).toHaveAttribute('style', /width: 25%/)
  // No package has ended meanwhile, and the line went on.
  await came(1282, 2564)
  await expect(count).toHaveText('about 1,282 of 2,564 MB')
  await expect(share).toHaveAttribute('style', /width: 50%/)
})

test('the path shows the steps as parts, the done ones full, and the figure where the whole start is', async ({ page }) => {
  await withShell(page, { look: ['dark', 'system', 'path', 'spark'], configured: true, lines: ENGINE })
  await page.goto(SPLASH + '#start')
  await expect(page.locator('#step-of')).toHaveText('Step 2 of 4')
  await expect(page.locator('#now-name')).toHaveText('Finding your models')
  await expect(page.locator('#stages')).toHaveAttribute('style', /--parts: 4/)
  await expect(page.locator('#stages .step-line:visible')).toHaveCount(4)
  await expect(page.locator('#stages li.done:not([hidden]) .step-line i')).toHaveAttribute('style', /width: 100%/)
  await expect(page.locator('#stages > #figure')).toHaveAttribute('style', /left: 37\.5%/)
  await expect(page.locator('#figure')).not.toHaveClass(/roam/)
  await expect(page.locator('#figure .spark-figure')).toBeVisible()
  // Four parts have room for their names.
  await expect(page.locator('#stages li.now .name')).toBeVisible()
})

test('the path of an install hides the names of its nine parts and counts the packages in the big name', async ({ page }) => {
  await withShell(page, { look: ['light', 'system', 'path', 'spark'], configured: true, lines: INSTALL })
  await page.goto(SPLASH + '#start')
  await expect(page.locator('#step-of')).toHaveText('Step 4 of 9')
  await expect(page.locator('#now-name')).toHaveText(/^Downloading the packages\s+14 of 37$/)
  await expect(page.locator('#stages')).toHaveClass(/many/)
  await expect(page.locator('#stages li.now .name')).toBeHidden()
  // No part but the one at work runs: a step that was at work before the lines came is reset.
  await expect(page.locator('#stages .step-line.roam')).toHaveCount(0)
})

test('the ring fills with the whole start and carries the figure on its rim', async ({ page }) => {
  await withShell(page, { look: ['dark', 'system', 'ring', 'spark'], configured: true, lines: ENGINE })
  await page.goto(SPLASH + '#start')
  await expect(page.locator('.ring-box')).toBeVisible()
  await expect(page.locator('#stages')).toBeHidden()
  await expect(page.locator('#now-name')).toHaveText('Finding your models')
  await expect(page.locator('#ring-fill')).toHaveAttribute('style', /stroke-dashoffset: 62\.5/)
  await expect(page.locator('#orbit > #figure')).toBeVisible()
  await expect(page.locator('#orbit')).toHaveAttribute('style', /rotate\(135deg\)/)
})

test('no figure leaves the running segment on the step at work', async ({ page }) => {
  await withShell(page, { look: ['dark', 'system', 'list', 'none'], configured: true, lines: ENGINE })
  await page.goto(SPLASH + '#start')
  await expect(page.locator('#stages li.now')).toHaveText('Finding your models')
  await expect(page.locator('#figure')).toBeHidden()
  await expect(page.locator('#stages li.now .step-line i')).toBeVisible()
  expect(await styleOf(page.locator('#stages li.now .step-line i'), 'animationName')).toBe('run')
})

test('an older shell that says only the theme and motion gets the list with the spark', async ({ page }) => {
  await withShell(page, { look: ['dark', 'system'], configured: true, lines: ENGINE })
  await page.goto(SPLASH + '#start')
  const root = page.locator('html')
  await expect(root).toHaveAttribute('data-splash', 'list')
  await expect(root).toHaveAttribute('data-figure', 'spark')
  await expect(page.locator('#figure .spark-figure')).toBeVisible()
})

test('an install about to begin shows its steps before its first line', async ({ page }) => {
  await withShell(page, { look: ['dark', 'system'], configured: true, lines: [] })
  await page.addInitScript(() => {
    const shell = (globalThis as unknown as { __TAURI__: { core: { invoke: (c: string, a?: unknown) => Promise<unknown> } } }).__TAURI__
    const own = shell.core.invoke
    shell.core.invoke = async (command: string, args?: unknown) =>
      command === 'engine_status' ? { phase: 'starting', message: "Installing NyxDiffusion's own Python: once, 3 GB", lines: [] } : own(command, args)
  })
  await page.goto(SPLASH + '#start')
  await expect(steps(page)).toHaveCount(4)
  await expect(steps(page)).toHaveCount(9, { timeout: 4000 })
  await expect(page.locator('#stages li.now .name')).toHaveText("NyxDiffusion's own Python")
})

test('[SHELL-019] while the app is installed again the page says how far, whole in its language, and shows no steps of a start', async ({ page }) => {
  const words = { 'Downloading {0}': 'Скачивание {0}', '{0} of {1} MB downloaded': 'Скачано {0} из {1} МБ', 'Downloading the installer: {0} of {1} MB.': 'Скачивается установщик: {0} из {1} МБ.' }
  await withShell(page, { waits: 'Downloading the installer: 32 of 83 MB.', configured: true, words })
  await page.goto(SPLASH + '#start')
  await expect(page.locator('#start-title')).toHaveText('Скачивается установщик: 32 из 83 МБ.')
  await expect(page.locator('#stages')).toBeHidden()
})

test('a shell that cannot say the look leaves the start page dark', async ({ page }) => {
  await withShell(page, { configured: false })
  await page.goto(SPLASH + '#setup')
  await expect(page.getByRole('heading', { name: 'Welcome to NyxDiffusion' })).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  const start = page.getByRole('button', { name: 'Set up and start' })
  expect(await styleOf(start, 'color')).not.toBe('rgb(255, 255, 255)')
})

test('the first start: a picture beside the form, the own list for folders, the installs with what each brings, and the plain facts', async ({ page }) => {
  await withShell(page, {
    look: ['dark', 'system'],
    setup: {
      models: ['D:/Models', 'D:/ComfyUI/models', 'E:/More'],
      comfyui: ['D:/ComfyUI'],
      webui: ['D:/reForge'],
    },
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(SPLASH + '#setup')
  await expect(page.getByRole('heading', { name: 'Welcome to NyxDiffusion' })).toBeVisible()
  // Two columns filling the window: the picture takes 45% of it, the page header is gone.
  const art = await page.locator('.art').boundingBox()
  expect(art?.x).toBe(0)
  expect(Math.round(((art?.width ?? 0) / 1440) * 100)).toBe(45)
  expect(Math.round(art?.height ?? 0)).toBe(900)
  await expect(page.locator('header')).toBeHidden()
  // The models' folder: the native select stays hidden, the app's list shows the value and opens on a click.
  await expect(page.locator('#models-root')).toBeHidden()
  const picker = page.locator('.picker[data-for="models-root"]')
  const button = picker.getByRole('button')
  await expect(button).toHaveText('D:/Models')
  await button.click()
  const options = picker.getByRole('option')
  await expect(options).toHaveText(['D:/Models', 'D:/ComfyUI/models', 'E:/More'])
  await expect(button).toHaveAttribute('aria-expanded', 'true')
  await options.nth(2).click()
  await expect(picker.getByRole('listbox')).toBeHidden()
  await expect(button).toHaveText('E:/More')
  expect(await page.locator('#models-root').inputValue()).toBe('E:/More')
  // The keys: down opens it, down and up move, wrapping around, Enter picks, Escape closes with nothing picked.
  await button.focus()
  await page.keyboard.press('ArrowDown')
  await expect(picker.getByRole('listbox')).toBeVisible()
  await expect(picker.locator('li.active')).toHaveText('E:/More')
  await page.keyboard.press('ArrowDown')
  await expect(picker.locator('li.active')).toHaveText('D:/Models')
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('ArrowUp')
  await expect(picker.locator('li.active')).toHaveText('D:/ComfyUI/models')
  await page.keyboard.press('Escape')
  await expect(picker.getByRole('listbox')).toBeHidden()
  await expect(button).toHaveText('E:/More')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('Enter')
  await expect(button).toHaveText('D:/ComfyUI/models')
  // Each install found says what it brings; a chosen one has a lighter surface, an unchosen one not.
  const rows = page.locator('#sources li')
  await expect(rows).toHaveCount(2)
  await expect(rows.nth(0).locator('.gives')).toHaveText("Style Grid's packs and pictures, the tools' models")
  await expect(rows.nth(1).locator('.gives')).toHaveText("Style Grid's packs and pictures")
  const chosen = await styleOf(rows.nth(0).locator('label'), 'backgroundColor')
  await rows.nth(0).locator('label').click()
  expect(await styleOf(rows.nth(0).locator('label'), 'backgroundColor')).not.toBe(chosen)
  expect(await styleOf(rows.nth(1).locator('label'), 'backgroundColor')).toBe(chosen)
  // The technical words wait behind a closed block.
  const more = page.locator('details.more')
  await expect(more.locator('p').first()).toBeHidden()
  await more.locator('summary').click()
  await expect(more.locator('p').first()).toBeVisible()
  // The facts: the download and where it goes; no warning without one to give.
  await expect(page.locator('#download-size')).toHaveText('about 3 GB, once')
  await expect(page.locator('#root')).toHaveText('D:/Nyx')
  await expect(page.locator('#python-hint')).toBeHidden()
  // One wide button, 44 px high, that saves what was chosen.
  const start = page.getByRole('button', { name: 'Set up and start' })
  expect((await start.boundingBox())?.height).toBe(44)
  await start.click()
  await expect.poll(async () => (await calls(page, 'save_setup')).length).toBe(1)
  const [[, saved]] = await calls(page, 'save_setup')
  expect(saved).toEqual({ setup: { models_root: 'D:/ComfyUI/models', processor: false, copy_tools_from: ['D:/reForge'], copy_from: '' } })
})

for (const [code, name] of [['ru', 'A1111, Forge или reForge'], ['zh-CN', 'A1111、Forge 或 reForge']] as const)
  test(`[I18N-006] the kinds of installs to copy from are named in the language of the page, ${code}`, async ({ page }) => {
    const { strings } = JSON.parse(fs.readFileSync(new URL(`../../nyxdiffusion/locales/${code}.json`, import.meta.url), 'utf8')) as { strings: Record<string, string> }
    await withShell(page, { look: ['dark', 'system'], words: strings, setup: { comfyui: ['D:/ComfyUI'], webui: ['D:/reForge'] } })
    await page.goto(SPLASH + '#setup')
    await expect(page.locator('#sources .kind')).toHaveText(['ComfyUI', name])
  })

// The first start shows one scene at two times of day: the night with the dark look, the morning with the light one.
for (const [theme, shown, hidden] of [['dark', 'night', 'day'], ['light', 'day', 'night']]) {
  test(`the first start in the ${theme} look shows the ${shown} picture`, async ({ page }) => {
    await withShell(page, { look: [theme, 'system'] })
    await page.goto(SPLASH + '#setup')
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    await expect(page.locator('.art img.' + shown)).toBeVisible()
    await expect(page.locator('.art img.' + hidden)).toBeHidden()
    expect(await page.locator('.art img.' + shown).evaluate((img) => (img as unknown as { naturalWidth: number }).naturalWidth)).toBe(1024)
  })
}

test('[SHELL-024] with no models found a folder for them is chosen already, and what it is for is said', async ({ page }) => {
  const dialog = 'E:/Empty'
  await withShell(page, { look: ['dark', 'system'], setup: { models: [], new_models: 'D:/Nyx/Models', settings: { models: { root: '' } } } })
  await page.addInitScript((dialog) => {
    const { core } = (globalThis as unknown as { __TAURI__: { core: { invoke: (command: string, args?: unknown) => Promise<unknown> } } }).__TAURI__
    const before = core.invoke
    core.invoke = (command, args) => (command === 'plugin:dialog|open' ? Promise.resolve(dialog) : before(command, args))
  }, dialog)
  await page.goto(SPLASH + '#setup')
  const picker = page.locator('.picker[data-for="models-root"]')
  await expect(picker.getByRole('button')).toHaveText('D:/Nyx/Models')
  await expect(page.locator('#models-hint')).toContainText('NyxDiffusion makes this folder for them')
  // Another one: the sentence is of any folder again; and back.
  await page.locator('#pick-models').click()
  await expect(picker.getByRole('button')).toHaveText(dialog)
  await expect(page.locator('#models-hint')).toContainText('or an empty folder')
  await picker.getByRole('button').click()
  await picker.getByRole('option', { name: 'D:/Nyx/Models' }).click()
  await expect(page.locator('#models-hint')).toContainText('NyxDiffusion makes this folder for them')
  expect(await setUp(page)).toMatchObject({ models_root: 'D:/Nyx/Models' })
})

test('[SHELL-026] opened later, the setup ticks no install by itself: what was left out once is not copied', async ({ page }) => {
  await withShell(page, { configured: true, setup: { comfyui: ['D:/ComfyUI'], webui: ['D:/reForge'] } })
  await page.goto(SPLASH + '#setup')
  await expect(page.locator('#sources input')).toHaveCount(2)
  await expect(page.locator('#sources input:checked')).toHaveCount(0)
  expect(await setUp(page)).toMatchObject({ copy_tools_from: [] })
})

test('the first start with nothing found and no folder to offer: the list says so and does not open, and a warning stands when there is one', async ({ page }) => {
  await withShell(page, { look: ['dark', 'system'], setup: { models: [], settings: { models: { root: '' } }, nvidia: false, cards: '' } })
  await page.goto(SPLASH + '#setup')
  const button = page.locator('.picker[data-for="models-root"]').getByRole('button')
  await expect(button).toHaveText('Nothing found: choose a folder')
  await button.click()
  await expect(page.locator('.picker[data-for="models-root"]').getByRole('listbox')).toBeHidden()
  await expect(page.locator('#no-sources')).toBeVisible()
  await expect(page.locator('#python-hint')).toBeVisible()
  await expect(page.locator('#python-hint')).not.toHaveText('')
})

const setUp = async (page: Page) => {
  await page.locator('#save').click()
  return ((await calls(page, 'save_setup'))[0][1] as { setup: { processor: boolean; models_root: string } }).setup
}

test('[LINUX-003] a second press while the folder dialog is open does not open another; closed, it opens again', async ({ page }) => {
  await withShell(page, { configured: false })
  // The dialog stays open until it is closed here, as the system's does.
  await page.addInitScript(() => {
    const global = globalThis as unknown as { __TAURI__: { core: { invoke: (command: string, args?: unknown) => Promise<unknown> } }; __close: () => void }
    const before = global.__TAURI__.core.invoke
    global.__TAURI__.core.invoke = (command, args) => {
      const answer = before(command, args)
      return command === 'plugin:dialog|open' ? new Promise((resolve) => (global.__close = () => resolve(null))) : answer
    }
  })
  await page.goto(SPLASH + '#setup')
  const choose = page.locator('#pick-models')
  await choose.click()
  await choose.click()
  await page.locator('#pick-source').click()
  expect(await calls(page, 'plugin:dialog|open')).toHaveLength(1)
  await page.evaluate(() => (globalThis as unknown as { __close: () => void }).__close())
  await choose.click()
  expect(await calls(page, 'plugin:dialog|open')).toHaveLength(2)
})

test('without an NVIDIA card the setup says the processor does the work, and goes on', async ({ page }) => {
  await withShell(page, { look: ['dark', 'system'], setup: { nvidia: false, cards: 'AMD Radeon RX 7800 XT, 16 GB', small: null } })
  await page.goto(SPLASH + '#setup')
  await expect(page.locator('#python-hint')).toContainText('this computer has AMD Radeon RX 7800 XT, 16 GB. Generating on the CPU can take several minutes')
  await expect(page.locator('#download-size')).toHaveText('about 500 MB, once')
  // Nothing to choose; the choice stays automatic, so a card put in later is used.
  await expect(page.locator('#processor-field')).toBeHidden()
  expect(await setUp(page)).toMatchObject({ processor: false, models_root: 'D:/Models' })
})

test('with a card the processor can be chosen: the size and the warning follow the choice', async ({ page }) => {
  await withShell(page, { look: ['dark', 'system'], setup: { cards: 'GeForce GTX 1050', small: 4 } })
  await page.goto(SPLASH + '#setup')
  const box = page.getByRole('checkbox', { name: 'Use the CPU only, without the graphics card' })
  await expect(box).not.toBeChecked()
  await expect(page.locator('#download-size')).toHaveText('about 3 GB, once')
  await expect(page.locator('#python-hint')).toContainText('The GeForce GTX 1050 has 4 GB')
  await box.check()
  await expect(page.locator('#download-size')).toHaveText('about 500 MB, once')
  await expect(page.locator('#python-hint')).toHaveText(/^Generating on the CPU can take several minutes/)
  await box.uncheck()
  await expect(page.locator('#python-hint')).not.toContainText('processor')
  await box.check()
  expect(await setUp(page)).toMatchObject({ processor: true })
})

test('the processor chosen before is still chosen when the setup is opened again', async ({ page }) => {
  await withShell(page, { look: ['dark', 'system'], setup: { settings: { models: { root: 'D:/Models' }, engine: { device: 'processor' } } } })
  await page.goto(SPLASH + '#setup')
  await expect(page.locator('#processor')).toBeChecked()
  expect(await setUp(page)).toMatchObject({ processor: true })
})

test('a failure is one card: its title, the cause in words, start again, and the details open until hidden', async ({ page }) => {
  const cause = 'The engine ran out of graphics memory while loading. Close other programs that use the graphics card, then start again.'
  await withShell(page, { look: ['dark', 'system'], failed: cause })
  await page.goto(SPLASH + '#failed')
  const card = page.getByRole('alert')
  await expect(card.getByRole('heading', { name: 'The engine stopped' })).toBeVisible()
  await expect(card).toContainText(cause)
  const log = page.locator('#console-box')
  await expect(log).toBeVisible()
  await expect(log).toContainText('CUDA out of memory')
  const details = card.getByRole('button', { name: 'Hide the details' })
  await expect(details).toHaveAttribute('aria-expanded', 'true')
  await details.click()
  await expect(log).toBeHidden()
  await expect(card.getByRole('button', { name: 'Show the details' })).toHaveAttribute('aria-expanded', 'false')
  await card.getByRole('button', { name: 'Show the details' }).click()
  await expect(log).toBeVisible()
  // Start again starts the engine and leaves the failure.
  await card.getByRole('button', { name: 'Start again' }).click()
  await expect.poll(async () => (await calls(page, 'start_engine')).length).toBe(1)
  await expect(page.getByRole('heading', { name: 'Starting the engine' })).toBeVisible()
  await expect(card).toBeHidden()
})

// What uv said behind a proxy that asks for a password.
const STOPPED = "Installing NyxDiffusion's Python stopped at uv python install (exit code: 1). See the lines above for the reason, then start again to resume."
const NO_WAY = ['uv python install 3.12', '  Caused by: error sending request for url (https://github.com/x.tar.gz)', '  Caused by: client error (Connect)', '  Caused by: tunnel error: proxy authorization required']
const PROXY = { mode: 'system', address: '', name: '', password: false, system: { address: 'http://proxy.example:8080', from: 'windows', script: false } }

test('[NET-009] a first install that cannot reach the web asks for the proxy there and goes on with it', async ({ page }) => {
  await withShell(page, { failed: STOPPED, lines: NO_WAY, proxy: PROXY })
  await page.goto(SPLASH + '#failed')
  const card = page.locator('#failed')
  await expect(card.getByRole('radio', { name: 'From the system' })).toBeChecked()
  await expect(card).toContainText('Set in Windows: http://proxy.example:8080')
  await expect(card.getByLabel('Address', { exact: true })).toBeHidden()
  await card.getByRole('radio', { name: 'Own address' }).check()
  // What is no address is refused in place, and nothing starts.
  await card.getByLabel('Address', { exact: true }).fill('nonsense')
  await card.getByRole('button', { name: 'Start again' }).click()
  await expect(card.getByText('That does not look like the address of a proxy')).toBeVisible()
  expect(await calls(page, 'start_engine')).toHaveLength(0)
  await card.getByLabel('Address', { exact: true }).fill(' socks5://127.0.0.1:1080 ')
  await card.getByLabel('Name, if it asks for one').fill('me')
  await card.getByLabel('Password').fill('pa ss')
  await card.getByLabel('Password').press('Enter')
  await expect.poll(async () => (await calls(page, 'start_engine')).length).toBe(1)
  expect((await calls(page, 'proxy_set')).at(-1)?.[1]).toEqual({ proxy: { mode: 'own', address: 'socks5://127.0.0.1:1080', name: 'me', password: 'pa ss' } })
  // The same failure again, a password kept: it is not shown, and stays when nothing is typed.
  await expect(card).toBeVisible()
})

test('[SAFE-041] the start asks for a proxy password that can no longer be read', async ({ page }) => {
  await withShell(page, { failed: STOPPED, lines: NO_WAY, proxy: { ...PROXY, mode: 'own', address: 'http://proxy.example:1', name: 'me', lost: true } })
  await page.goto(SPLASH + '#failed')
  await expect(page.getByLabel('Password')).toHaveAttribute('placeholder', 'Type the password in again')
})

test('[NET-009] a password kept is not shown, stays unless typed over, and one can go without a proxy', async ({ page }) => {
  await withShell(page, { failed: STOPPED, lines: NO_WAY, proxy: { ...PROXY, mode: 'own', address: 'http://dead.example:1', name: 'me', password: true } })
  await page.goto(SPLASH + '#failed')
  const card = page.locator('#failed')
  await expect(card.getByLabel('Address', { exact: true })).toHaveValue('http://dead.example:1')
  await expect(card.getByLabel('Password')).toHaveValue('')
  await expect(card.getByLabel('Password')).toHaveAttribute('placeholder', 'Password saved')
  await card.getByRole('button', { name: 'Start again' }).click()
  await expect.poll(async () => (await calls(page, 'proxy_set')).at(-1)?.[1]).toEqual({ proxy: { mode: 'own', address: 'http://dead.example:1', name: 'me' } })
  await expect(card).toBeVisible()
  await card.getByRole('radio', { name: 'No proxy' }).check()
  await card.getByRole('button', { name: 'Start again' }).click()
  await expect.poll(async () => (await calls(page, 'proxy_set')).at(-1)?.[1]).toEqual({ proxy: { mode: 'off' } })
})

for (const [why, fake] of Object.entries({
  'the disk is full': { failed: STOPPED, lines: ['uv pip sync', 'error: failed to write: No space left on device'] },
  'the engine itself stopped': { failed: 'The engine stopped while starting (exit code: 1).', lines: NO_WAY },
})) {
  test(`[NET-009] the proxy is not asked for when ${why}`, async ({ page }) => {
    await withShell(page, { ...fake, proxy: PROXY })
    await page.goto(SPLASH + '#failed')
    await expect(page.locator('#console-box')).toContainText(fake.lines[0])
    await expect(page.locator('#proxy')).toBeHidden()
    expect(await calls(page, 'proxy_state')).toHaveLength(0)
    await page.locator('#again').click()
    await expect.poll(async () => (await calls(page, 'start_engine')).length).toBe(1)
    expect(await calls(page, 'proxy_set')).toHaveLength(0)
  })
}

test('the engine page tells the shell its theme, motion and the look of the start, once and on each change', async ({ page }) => {
  await withShell(page, {})
  await open(page)
  const look = (theme: string, motion: string, splash = 'list', figure = 'spark') => ({ theme, motion, splash, figure })
  await expect.poll(async () => (await calls(page, 'set_look')).at(-1)?.[1]).toEqual(look('dark', 'system'))
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('radio', { name: 'Light' }).click()
  await expect.poll(async () => (await calls(page, 'set_look')).at(-1)?.[1]).toEqual(look('light', 'system'))
  await page.getByRole('radio', { name: 'Off' }).click()
  await expect.poll(async () => (await calls(page, 'set_look')).at(-1)?.[1]).toEqual(look('light', 'none'))
  // The start: the list with a spark by default, then a ring with no light.
  const start = page.getByRole('radiogroup', { name: 'Start screen' })
  await expect(start.getByRole('radio', { name: 'Steps in a list' })).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByRole('radiogroup', { name: 'Progress effect' }).getByRole('radio', { name: 'Spark' })).toHaveAttribute('aria-checked', 'true')
  await start.getByRole('radio', { name: 'A ring round the logo' }).click()
  await expect.poll(async () => (await calls(page, 'set_look')).at(-1)?.[1]).toEqual(look('light', 'none', 'ring'))
  await page.getByRole('radiogroup', { name: 'Progress effect' }).getByRole('radio', { name: 'No effect' }).click()
  await expect.poll(async () => (await calls(page, 'set_look')).at(-1)?.[1]).toEqual(look('light', 'none', 'ring', 'none'))
  await expect(page.locator('html')).toHaveAttribute('data-splash', 'ring')
  await expect(page.locator('html')).toHaveAttribute('data-figure', 'none')
  // Kept for the next load of the page, which puts them on <html> again (lib/splash.ts).
  expect(await page.evaluate("[localStorage.getItem('nyxdiffusion.splash'), localStorage.getItem('nyxdiffusion.figure')]")).toEqual(['ring', 'none'])
  const told = (await calls(page, 'set_look')).length
  // The same look again tells nothing.
  await page.getByRole('radio', { name: 'Off' }).click()
  await page.waitForTimeout(200)
  expect((await calls(page, 'set_look')).length).toBe(told)
  // Back to dark and the defaults for the tests after this one, which share the browser's storage.
  await page.getByRole('radio', { name: 'Steps in a list' }).click()
  await page.getByRole('radio', { name: 'Spark' }).click()
  await page.getByRole('radio', { name: 'Dark' }).click()
  await page.getByRole('radio', { name: 'Like the system' }).last().click()
})
