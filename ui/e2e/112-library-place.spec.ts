import { expect, test, type Page } from '@playwright/test'

import { goTo, inApp, makeSheet, notice, open, sheets } from './helpers'

// The library moved to another folder (Settings, Storage, and the app's own page that shows the move),
// and what can be made again cleared.
const settings = async (page: Page) => {
  await goTo(page, 'Settings')
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Storage', exact: true }).click()
}
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

const NOW = 'D:\\Nyx\\Library'
const LOOK = { to: 'E:\\Мои картинки\\NyxDiffusion Library', files: 10_000, bytes: 3 * 1024 ** 3, free: 50 * 1024 ** 3 }
const OLD = { folder: NOW, files: 10_000, bytes: 3 * 1024 ** 3 }
const place = (more = {}) => ({ folder: NOW, old: null, fresh: false, ...more })
const row = (page: Page, which: 'now' | 'old' | 'earlier' | 'unfinished') => page.locator(`[data-library="${which}"]`)
const asked = (page: Page, command: string) =>
  page.evaluate((command) => (window as unknown as { nyxAsked: [string, unknown][] }).nyxAsked.filter(([name]) => name === command).map(([, args]) => args), command)
/** A command of the window that refuses with a sentence. */
const refuses = (page: Page, command: string, why: string) =>
  page.evaluate(([command, why]) => {
    const core = (window as unknown as { __TAURI__: { core: { invoke: (name: string, args?: unknown) => Promise<unknown> } } }).__TAURI__.core
    const usual = core.invoke
    core.invoke = (name, args) => (name === command ? Promise.reject(why) : usual(name, args))
  }, [command, why] as const)

test('[STORAGE-036] the library is moved after one question that says from, to, size and room', async ({ page }) => {
  await open(page)
  await inApp(page, 'E:\\Мои картинки', { library_place: place(), library_look: LOOK, library_move: null })
  await settings(page)
  await expect(row(page, 'now')).toContainText(NOW)
  await expect(row(page, 'old')).toHaveCount(0)
  await row(page, 'now').getByRole('button', { name: 'Move to another folder…' }).click()
  const asks = page.getByRole('alertdialog')
  for (const words of [NOW, LOOK.to, '10000 files · 3.0 GB', '50.0 GB', 'even if the copying is broken off']) await expect(asks).toContainText(words)
  // Enter changes nothing: the way back is the one that is chosen first.
  await expect(asks.getByRole('button', { name: 'Cancel' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(asks).toHaveCount(0)
  expect(await asked(page, 'library_move')).toEqual([])
  await row(page, 'now').getByRole('button', { name: 'Move to another folder…' }).click()
  await asks.getByRole('button', { name: 'Move and restart' }).click()
  await expect(asks).toHaveCount(0)
  expect(await asked(page, 'library_look')).toEqual([{ folder: 'E:\\Мои картинки' }, { folder: 'E:\\Мои картинки' }])
  expect(await asked(page, 'library_move')).toEqual([{ folder: LOOK.to }])
})

test('[STORAGE-036] a folder that cannot be is refused with the reason, and a window closed asks nothing', async ({ page }) => {
  await open(page)
  await inApp(page, 'Z:\\share', { library_place: place() })
  await refuses(page, 'library_look', 'The library cannot be kept on another computer or a network drive: its database may be damaged there.')
  await settings(page)
  const move = row(page, 'now').getByRole('button', { name: 'Move to another folder…' })
  await move.click()
  await expect(page.getByRole('alert').filter({ hasText: 'network drive' })).toBeVisible()
  await expect(page.getByRole('alertdialog')).toHaveCount(0)
  await expect(move).toBeEnabled()
  await inApp(page, null, { library_place: place(), library_look: LOOK })
  await move.click()
  await expect(move).toBeEnabled()
  expect(await asked(page, 'library_look')).toEqual([])
})

test('[STORAGE-036] a browser and an older window say why, and break nothing', async ({ page }) => {
  await open(page)
  await settings(page)
  const move = row(page, 'now').getByRole('button', { name: 'Move to another folder…' })
  await expect(move).toBeDisabled()
  await expect(move).toHaveAttribute('title', /NyxDiffusion window/)
  await goTo(page, 'Generate')
  await inApp(page)
  await settings(page)
  await expect(move).toBeDisabled()
  await expect(page.locator('[data-storage="pictures"]')).toBeVisible()
})

test('[STORAGE-036] nothing is moved while something is being made', async ({ page }) => {
  await page.route('**/nyxdiffusion/jobs', async (route) => {
    const answer = await route.fetch()
    const body = await answer.json()
    body.jobs.push({ id: 'a'.repeat(32), kind: 'sheet', state: 'running', title: 'boats', made: 0, count: 2, error: '', results: [] })
    await route.fulfill({ response: answer, json: body })
  })
  await open(page)
  await inApp(page, 'E:\\x', { library_place: place(), library_look: LOOK })
  await settings(page)
  const move = row(page, 'now').getByRole('button', { name: 'Move to another folder…' })
  await expect(move).toBeDisabled()
  await expect(move).toHaveAttribute('title', 'Wait until the work in progress ends.')
  await expect(page.getByRole('button', { name: 'Clear cache and temporary files…' })).toBeDisabled()
})

test('[STORAGE-037] the old copy goes only by its own yes, and what stayed of it is said', async ({ page }) => {
  await open(page)
  await inApp(page, null, { library_place: place({ folder: LOOK.to, old: OLD }), library_remove_old: { freed: OLD.bytes, left: 0, changed: 2 } })
  await settings(page)
  await expect(row(page, 'now')).toContainText(LOOK.to)
  await expect(row(page, 'now').getByRole('button', { name: 'Move to another folder…' })).toHaveAttribute('title', 'Remove the old copy first.')
  await expect(row(page, 'old')).toContainText(NOW)
  await expect(row(page, 'old')).toContainText('3.0 GB')
  await row(page, 'old').getByRole('button', { name: 'Remove the old copy…' }).click()
  const asks = page.getByRole('alertdialog')
  await expect(asks).toContainText(NOW)
  await expect(asks.getByRole('button', { name: 'Cancel' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(asks).toHaveCount(0)
  expect(await asked(page, 'library_remove_old')).toEqual([])
  await row(page, 'old').getByRole('button', { name: 'Remove the old copy…' }).click()
  await asks.getByRole('button', { name: 'Remove the old copy', exact: true }).click()
  await expect(notice(page)).toContainText('The old copy was removed, 3.0 GB. 2 files changed since the move and stayed.')
  expect(await asked(page, 'library_remove_old')).toEqual([{ files: 10_000 }])
})

test('[STORAGE-040] the library used before this one is offered, and any other can be used', async ({ page }) => {
  await open(page)
  const BEFORE = 'F:\\Мои картинки\\NyxDiffusion Library'
  await inApp(page, 'G:\\Backup', { library_place: place({ earlier: BEFORE }), library_open: BEFORE })
  await settings(page)
  await expect(row(page, 'earlier')).toContainText(BEFORE)
  await row(page, 'earlier').getByRole('button', { name: 'Use this library…' }).click()
  const asks = page.getByRole('alertdialog')
  for (const words of [NOW, BEFORE, 'you can go back to it here', 'Save it in its comic first']) await expect(asks).toContainText(words)
  await expect(asks.getByRole('button', { name: 'Cancel' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(asks).toHaveCount(0)
  expect(await asked(page, 'library_open')).toEqual([{ folder: BEFORE, sure: false }])
  await page.getByRole('button', { name: 'Use another library…' }).click()
  await asks.getByRole('button', { name: 'Use it and restart' }).click()
  await expect(asks).toHaveCount(0)
  expect((await asked(page, 'library_open')).slice(1)).toEqual([{ folder: 'G:\\Backup', sure: false }, { folder: BEFORE, sure: true }])
  await refuses(page, 'library_open', 'There is no library of NyxDiffusion in this folder.')
  await page.getByRole('button', { name: 'Use another library…' }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'There is no library of NyxDiffusion' })).toBeVisible()
  await expect(asks).toHaveCount(0)
})

test('[STORAGE-039] what a broken move left is named with its folder', async ({ page }) => {
  await open(page)
  await inApp(page, null, { library_place: place({ unfinished: LOOK.to }) })
  await settings(page)
  await expect(row(page, 'unfinished')).toContainText(LOOK.to)
  await expect(page.getByText('left by a move that was broken off')).toBeVisible()
  await row(page, 'unfinished').getByRole('button', { name: 'Open the folder of the unfinished copy' }).click()
  await expect.poll(async () => (await asked(page, 'open_folder')).length).toBe(1)
  await expect(row(page, 'earlier')).toHaveCount(0)
})

test('[STORAGE-042] a synced folder is warned of before the move, and not refused', async ({ page }) => {
  await open(page)
  await inApp(page, 'C:\\Users\\a\\OneDrive', { library_place: place(), library_look: { ...LOOK, synced: 'OneDrive' }, library_move: null })
  await settings(page)
  await row(page, 'now').getByRole('button', { name: 'Move to another folder…' }).click()
  const asks = page.getByRole('alertdialog')
  await expect(asks).toContainText('This folder is synced by OneDrive.')
  await asks.getByRole('button', { name: 'Move and restart' }).click()
  await expect(asks).toHaveCount(0)
  expect(await asked(page, 'library_move')).toHaveLength(1)
})

test('[STORAGE-037] the first page after a move says where the library is and opens Storage', async ({ page }) => {
  await page.addInitScript((answer) => {
    ;(window as unknown as Record<string, unknown>).__TAURI__ = { core: { invoke: async (command: string) => (command === 'library_place' ? answer : undefined) } }
  }, place({ folder: LOOK.to, old: OLD, fresh: true }))
  await page.route('**/nyxdiffusion/page-settings', (route) => route.fulfill({ status: 404 }))
  await open(page)
  await expect(notice(page)).toContainText(`The library is now in ${LOOK.to}.`)
  await page.getByRole('button', { name: 'Open Storage' }).click()
  await expect(row(page, 'old')).toContainText(NOW)
})

test('[STORAGE-038] what can be made again is cleared together, and the pictures show as before', async ({ page, request }) => {
  await makeSheet(request, 'small copies', 2)
  const parts = async () => Object.fromEntries((await (await request.get('/nyxdiffusion/storage')).json()).parts.map((part: { id: string }) => [part.id, part])) as Record<string, { files: number; bytes: number; again: boolean }>
  const before = await parts()
  expect(Object.keys(before).filter((id) => before[id].again).sort()).toEqual(['cache', 'small', 'temporary'])
  expect(before.small.files).toBeGreaterThan(0)
  const made = (await sheets(request)).length
  await open(page)
  await settings(page)
  const again = page.getByRole('list', { name: 'Can be made again' })
  await expect(again.locator('[data-storage]')).toHaveCount(3)
  await page.getByRole('button', { name: 'Clear cache and temporary files…' }).click()
  const asks = page.getByRole('alertdialog')
  await expect(asks).toContainText('Small copies of pictures')
  await expect(asks).toContainText('Your pictures, models, recipes, settings and backups are not touched.')
  await expect(asks.getByRole('button', { name: 'Cancel' })).toBeFocused()
  await asks.getByRole('button', { name: 'Clear', exact: true }).click()
  await expect(notice(page)).toContainText('Freed ')
  await expect(page.locator('[data-storage="small"]')).toContainText('0 files')
  await expect(page.getByRole('button', { name: 'Clear cache and temporary files…' })).toBeDisabled()
  const after = await parts()
  expect(after.pictures.files).toBe(before.pictures.files)
  expect(await sheets(request)).toHaveLength(made)
  const [sheet] = await sheets(request)
  const id = sheet.pictures[0].id
  const small = await request.get(`/nyxdiffusion/image/${id}/thumb`)
  expect([small.status(), small.headers()['content-type']]).toEqual([200, 'image/jpeg'])
  expect((await parts()).small.files).toBeGreaterThan(0)
})

test('[STORAGE-038] only what can be made again is cleared, and by the number that was shown', async ({ request }) => {
  const clear = (parts: object) => request.post('/nyxdiffusion/storage/clear', { data: { parts } })
  for (const parts of [{}, { pictures: 2 }, { small: 1, backups: 0 }, { loras: 1 }]) expect((await clear(parts)).status(), JSON.stringify(parts)).toBe(400)
  const said = await (await clear({ small: 100_000 })).json()
  expect(said).toMatchObject({ freed: 0, left: 0, changed: ['small'] })
})

// ---- the app's own page ------------------------------------------------------------------------

const SPLASH = new URL('../../app/splash/index.html', import.meta.url).href
type State = { run: string; from: string; to: string; at_work: boolean; broken: boolean; trouble: string; progress: { step: string; files: number; of: number; bytes: number; of_bytes: number } }
const state = (more: Partial<State> = {}): State => ({ run: 'move', from: NOW, to: LOOK.to, at_work: false, broken: false, trouble: '', progress: { step: '', files: 0, of: 0, bytes: 0, of_bytes: 0 }, ...more })

async function splash(page: Page, told: State, answers: Record<string, unknown> = {}, folder: string | null = null) {
  await page.addInitScript(([told, answers, folder]) => {
    const all = window as unknown as Record<string, unknown>
    all.told = told
    all.nyxAsked = []
    all.__TAURI__ = {
      event: { listen: async () => () => undefined },
      dialog: { open: async () => folder },
      core: {
        invoke: async (command: string, args?: unknown) => {
          ;(all.nyxAsked as unknown[]).push([command, args])
          if (command === 'library_state') return all.told
          if (command === 'words') return { code: 'en', strings: {} }
          const answer = (answers as Record<string, unknown>)[command]
          if (typeof answer === 'string') throw answer
          if (command === 'library_go') (all.told as State).at_work = true
          return answer
        },
      },
    }
  }, [told, answers, folder] as const)
  await page.goto(`${SPLASH}#library`)
}

test('[STORAGE-036] the move shows how far it is, and can be stopped', async ({ page }) => {
  await splash(page, state({ at_work: true, progress: { step: 'copy', files: 1200, of: 10_000, bytes: 1024 ** 3, of_bytes: 4 * 1024 ** 3 } }))
  await expect(page.getByRole('heading', { name: 'Moving the library' })).toBeVisible()
  const bar = page.getByRole('progressbar')
  await expect(bar).toContainText('Copying: 1200 of 10000 files, 1.0 of 4.0 GB')
  await expect(bar).toHaveAttribute('aria-valuenow', '13')
  await page.evaluate(() => void ((window as unknown as { told: State }).told.progress.step = 'compare'))
  await expect(bar).toContainText('Comparing the copy with the original')
  await expect(bar).toHaveAttribute('aria-valuenow', '63')
  await expect(page.getByRole('button', { name: 'Go on' })).toBeHidden()
  await page.getByRole('button', { name: 'Stop and stay in the old folder' }).click()
  expect(await asked(page, 'library_stay')).toHaveLength(1)
})

test('[STORAGE-036] a move broken off waits for a word, says why, and goes on', async ({ page }) => {
  await splash(page, state({ broken: true, trouble: 'The disk of the new folder is full.' }))
  await expect(page.getByRole('heading', { name: 'The library was not moved' })).toBeVisible()
  await expect(page.getByRole('alert')).toContainText('The disk of the new folder is full.')
  await expect(page.locator('#library')).toContainText(LOOK.to)
  expect(await asked(page, 'library_go')).toEqual([])
  await page.getByRole('button', { name: 'Go on' }).click()
  await expect(page.getByRole('heading', { name: 'Moving the library' })).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('[STORAGE-037] a library that is gone is looked for, and an empty one takes a second yes', async ({ page }) => {
  await splash(page, state({ run: 'gone' }), { library_again: false, library_choose: 'There is no library of NyxDiffusion in this folder.' }, 'E:\\empty')
  await expect(page.getByRole('heading', { name: 'The library is not in its place' })).toBeVisible()
  await expect(page.locator('#library-lead')).toContainText(NOW)
  await page.getByRole('button', { name: 'Look again' }).click()
  await expect(page.getByRole('alert')).toContainText('It is still not there.')
  await page.getByRole('button', { name: 'Choose its folder…' }).click()
  await expect(page.getByRole('alert')).toContainText('There is no library of NyxDiffusion in this folder.')
  expect(await asked(page, 'library_choose')).toEqual([{ folder: 'E:\\empty' }])
  await page.getByRole('button', { name: 'Begin an empty library…' }).click()
  await expect(page.getByRole('button', { name: 'Cancel' })).toBeFocused()
  await page.getByRole('button', { name: 'Cancel' }).click()
  expect(await asked(page, 'library_anew')).toEqual([])
  await page.getByRole('button', { name: 'Begin an empty library…' }).click()
  await page.getByRole('button', { name: 'Begin an empty library', exact: true }).click()
  expect(await asked(page, 'library_anew')).toHaveLength(1)
})
