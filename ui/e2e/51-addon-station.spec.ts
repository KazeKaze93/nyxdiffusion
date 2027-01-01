import { createSocket } from 'node:dgram'
import { createServer, type AddressInfo } from 'node:net'

import { expect, test, type Page } from '@playwright/test'

import { current, goTo, notice, open, settled, sheets, zipOf } from './helpers'

// Add-ons, stage 5: a station an add-on brings. Added with its trust, it is in the folder of the
// stations of add-ons, and pinned it stands in the rail with a piece of a puzzle on its sign; its page runs in a sandboxed frame, loads its own script,
// cannot reach the server or the app's storage, and asks the app by messages: the picked
// pictures, one read, a copy added to the library, a note. A call it did not list is refused.
// With the add-on off it is gone from the rail and its page is no longer served.
test.describe.configure({ mode: 'serial' })

const APP = `
const out = document.getElementById('out')
const say = (line) => { out.textContent += line + '\\n' }
let next = 0
const waiting = new Map()
window.addEventListener('message', (event) => {
  const data = event.data
  if (!data || data.nyxd !== 1) return
  if (data.event === 'theme') { say('theme ' + (data.value.dark ? 'dark' : 'light')); return }
  const done = waiting.get(data.id)
  if (done) { waiting.delete(data.id); done(data) }
})
const ask = (call, args, transfer) => new Promise((resolve) => {
  const id = ++next
  waiting.set(id, resolve)
  parent.postMessage({ nyxd: 1, id, call, args }, '*', transfer || [])
})
;(async () => {
  try { fetch('/nyxdiffusion/options').then(() => say('fetch reached'), () => say('fetch blocked')) } catch (e) { say('fetch blocked') }
  try { window.localStorage.getItem('x'); say('storage reached') } catch (e) { say('storage blocked') }
  const hello = await ask('hello')
  say('hello ' + hello.value.station.label + ' api ' + hello.value.api + ' asks ' + hello.value.asks.join(','))
  const picked = await ask('pictures.picked')
  say('picked ' + picked.value.length + ' ' + picked.value[0].width + 'x' + picked.value[0].height)
  const read = await ask('picture.read', { id: picked.value[0].id })
  say('read ' + read.value.type + ' ' + (read.value.data.byteLength > 100 ? 'bytes' : 'empty'))
  const stranger = await ask('picture.read', { id: 'not-a-picture' })
  say('stranger ' + stranger.error)
  const added = await ask('picture.add', { data: read.value.data, name: 'copy of the picked.png' }, [read.value.data])
  say('added ' + (added.ok ? added.value.width + 'x' + added.value.height : added.error))
  const back = await ask('picture.read', { id: added.value.id })
  say('read back ' + (back.ok ? 'yes' : back.error))
  const unknown = await ask('files.read', {})
  say('unknown ' + unknown.error)
  const noted = await ask('notify', { text: 'all  done' })
  say('noted ' + noted.ok)
})()
`
const QUIET = `
window.addEventListener('message', (event) => {
  if (event.data && event.data.nyxd === 1 && event.data.id === 1) document.getElementById('out').textContent = 'quiet ' + event.data.error
})
parent.postMessage({ nyxd: 1, id: 1, call: 'notify', args: { text: 'hi' } }, '*')
`
const ADDON = {
  'nyxdiffusion-addon.json': JSON.stringify({ id: 'board-kit', name: 'Board kit', version: '1.0', api: 1, permissions: ['code'] }),
  'stations/board.json': JSON.stringify({ name: 'board', label: 'Board', description: 'Copies a picked picture.', icon: 'grid', asks: ['notify', 'picture.add', 'picture.read', 'pictures.picked'] }),
  'stations/board/index.html': '<!doctype html><meta charset="utf-8"><pre id="out"></pre><script src="js/app.js"></script>',
  'stations/board/js/app.js': APP,
  'stations/quiet.json': JSON.stringify({ name: 'quiet', label: 'Quiet', page: 'main.html' }),
  'stations/quiet/main.html': `<!doctype html><pre id="out"></pre><script>${QUIET}</script>`,
}

const rail = (page: Page) => page.getByRole('navigation', { name: 'Stations' })
const panel = (page: Page) => page.locator('aside')
const frame = (page: Page, name: string) => page.frameLocator(`iframe[title="${name}"]`)

test('a station from an add-on: in the rail, its page sandboxed, it asks by messages, gone when off', async ({ page, request }) => {
  test.setTimeout(180_000)
  // Jobs left by the tests before this one finish first.
  await settled(request)
  const { settings } = await (await request.get('/nyxdiffusion/options')).json()
  const made = await request.post('/nyxdiffusion/sheet', {
    data: { request: { ...settings, prompt: 'a lighthouse on a rock', count: 1, width: 512, height: 512, cards: [], refs: [] } },
  })
  expect(made.ok()).toBe(true)
  await settled(request)
  const picture = (await sheets(request))[0].pictures[0]
  const newest = (await sheets(request))[0].id
  const tray = (await (await request.get('/nyxdiffusion/library')).json()).tray.length + 1
  expect((await request.post('/nyxdiffusion/mark', { data: { id: picture.id, picked: true } })).ok()).toBe(true)

  // The add-on is given the pictures in work in their order: the first may be of an earlier test.
  const [first] = (await (await request.get('/nyxdiffusion/library')).json()).tray as { width: number; height: number }[]
  const size = `${first.width}x${first.height}`

  await open(page)
  await expect(rail(page).getByRole('button', { name: 'Board' })).toHaveCount(0)
  await goTo(page, 'Add-ons')
  await page.locator('input[type=file][accept^=".zip"]').setInputFiles({ name: 'board.zip', mimeType: 'application/zip', buffer: zipOf(ADDON) })
  await expect(page.getByRole('region', { name: 'Check before installing' })).toContainText('2 stations')
  await page.getByRole('button', { name: 'Trust and install' }).click()
  await expect(notice(page)).toContainText('Added “Board kit”')

  // In the folder of the stations of add-ons; pinned, it stands in the rail after the folder.
  await expect(rail(page).getByRole('button', { name: 'Board' })).toHaveCount(0)
  await rail(page).getByRole('button', { name: 'Add-on stations' }).click()
  const list = page.getByRole('dialog', { name: 'Add-on stations' })
  await expect(list).toContainText('2 available')
  await list.getByRole('button', { name: 'Pin Board to the rail' }).click()
  await expect(list.getByRole('button', { name: 'Unpin Board from the rail' })).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('Escape')
  const board = rail(page).getByRole('button', { name: 'Board' })
  await expect(board).toBeVisible()
  await expect(board).toHaveAttribute('title', 'Copies a picked picture. (from the add-on “Board kit”)')
  await board.click()
  await expect(current(page)).toHaveText('Board')
  await expect(page.locator('header h1')).toHaveAttribute('title', 'Copies a picked picture.')
  await expect(page.locator('header')).toContainText('Board kit')
  await expect(page.locator('iframe[title="Board"]')).toHaveAttribute('sandbox', 'allow-scripts')

  const out = frame(page, 'Board').locator('#out')
  await expect(out).toContainText('noted true', { timeout: 20_000 })
  const said = await out.textContent()
  expect(said).toContain('fetch blocked')
  expect(said).toContain('storage blocked')
  expect(said).toContain('hello Board api 1 asks pictures.picked,picture.read,picture.add,notify')
  expect(said).toContain(`picked ${tray} ${size}`)
  expect(said).toContain('read image/png bytes')
  expect(said).toContain('stranger That picture is not picked.')
  expect(said).toContain(`added ${size}`)
  expect(said).toContain('read back yes')
  expect(said).toContain('unknown There is no “files.read” to ask for.')
  await expect(notice(page)).toContainText('Board: all done')
  // The copy is in the library: a new sheet of one, newer than the sheet it was read from
  // (the library shows only the last sheets, so their count may not grow).
  await expect.poll(async () => {
    const [first] = await sheets(request)
    return first.id !== newest && first.pictures.length === 1
  }).toBe(true)

  // The theme changed: the page is told.
  await page.evaluate("document.documentElement.classList.toggle('dark')")
  await expect(out).toContainText(/theme (dark|light)/)

  // What it may do, in its menu; the page loaded again.
  await page.locator('header').getByRole('button', { name: 'More' }).click()
  await expect(page.getByText('Read the picked pictures')).toBeVisible()
  await expect(page.getByText('It cannot reach your files, the network or the rest of the app.')).toBeVisible()
  await page.getByRole('button', { name: 'Load the page again' }).click()
  await expect(out).toContainText('noted true', { timeout: 20_000 })

  // [ADDON-008] It cannot leave for the internet with what it was given: not by itself, not by a link.
  const away: string[] = []
  await page.route('https://outside.example/**', (route) => {
    away.push(route.request().url())
    return route.fulfill({ contentType: 'text/html', body: '<pre id="out">outside</pre>' })
  })
  await page.frames().find((one) => one.url().includes('/station/board/'))!.evaluate(`window.setTimeout(() => { window.location.href = 'https://outside.example/?picked=1' }, 0)`)
  await page.waitForTimeout(1500)
  expect(away).toEqual([])
  await page.unroute('https://outside.example/**')

  // A station that listed nothing is refused what it asks.
  await rail(page).getByRole('button', { name: 'Add-on stations' }).click()
  await page.getByRole('dialog', { name: 'Add-on stations' }).getByRole('button', { name: 'Open Quiet' }).click()
  await expect(frame(page, 'Quiet').locator('#out')).toHaveText('quiet This station did not say it would ask for “notify”.')

  // The station on the page is kept across a reload.
  // Not pinned: the folder is marked as where one is.
  await page.reload()
  await expect(current(page)).toHaveText('Add-on stations')
  await expect(page.locator('header')).toContainText('Quiet')

  // [ADDON-004] The list of stations read anew meanwhile (a loader installed): what the page added is still its own to read.
  let install = 'running'
  await page.route('**/nyxdiffusion/jobs', async (route) => {
    const answer = await (await route.fetch()).json()
    answer.jobs = [...answer.jobs, { id: 'loader', kind: 'gguf_install', state: install, done: 0, total: 1, sheet: '', error: '', notes: {} }]
    await route.fulfill({ json: answer })
  })
  await page.reload()
  await rail(page).getByRole('button', { name: 'Board' }).click()
  await expect(out).toContainText('noted true', { timeout: 20_000 })
  const inside = page.frames().find((one) => one.url().includes('/station/board/'))!
  const own = (await inside.evaluate(`(async () => {
    const [one] = (await ask('pictures.picked')).value
    const read = await ask('picture.read', { id: one.id })
    return (await ask('picture.add', { data: read.value.data, name: 'mine.png' })).value.id
  })()`)) as string
  install = 'done'
  await expect(notice(page)).toContainText('The GGUF loader is installed')
  await page.waitForTimeout(500)
  expect(await inside.evaluate(`ask('picture.read', { id: '${own}' }).then((answer) => answer.ok || answer.error)`)).toBe(true)

  // Off: gone from the rail; the page on it says so; its files are not served.
  await goTo(page, 'Add-ons')
  await page.getByRole('switch', { name: /Board kit/ }).click()
  await expect(rail(page).getByRole('button', { name: 'Board' })).toHaveCount(0)
  expect((await request.get('/nyxdiffusion/addons/board-kit/station/board/index.html')).status()).toBe(404)
  await page.evaluate(`sessionStorage.setItem('nyxdiffusion.begun', '1'); window.localStorage.setItem('nyxdiffusion.station', JSON.stringify({ station: 'station:board-kit:board' }))`)
  await page.reload()
  await expect(page.getByText('This station’s add-on is switched off.')).toBeVisible()
  await expect(page.getByText('Switch on Board kit in Add-ons to open this station again.')).toBeVisible()
  // The pin is the setup's: taken away again, for the tests after this one.
  const { setup } = await (await request.get('/nyxdiffusion/setup')).json()
  expect(setup.addonPins).toEqual([{ addon: 'board-kit', name: 'board', label: 'Board', from: 'Board kit' }])
  expect((await request.post('/nyxdiffusion/setup', { data: { setup: { ...setup, addonPins: [] } } })).ok()).toBe(true)
})

// A page that opens connections of several kinds, itself and from frames of its own. What listens is
// on this computer alone.
const SENDER = (udp: number, tcp: number) => {
  const call = `(async () => {
    for (const urls of ['stun:127.0.0.1:${udp}', 'turn:127.0.0.1:${udp}', 'turn:127.0.0.1:${tcp}?transport=tcp']) {
      try {
        const peer = new RTCPeerConnection({ iceServers: [{ urls, username: 'x', credential: 'x' }] })
        peer.createDataChannel('x')
        await peer.setLocalDescription(await peer.createOffer())
      } catch (e) { /* refused */ }
    }
  })()`
  const page = JSON.stringify(`<script>${call}</script>`).replace(/<\//g, '<\\/')
  return `<!doctype html><link rel="preconnect" href="http://127.0.0.1:${tcp}/"><pre id="out"></pre><script>${call}
    const html = ${page}
    for (const [key, value] of [['srcdoc', html], ['src', 'data:text/html,' + encodeURIComponent(html)], ['src', URL.createObjectURL(new Blob([html], { type: 'text/html' }))]]) {
      const frame = document.createElement('iframe')
      frame[key] = value
      document.body.append(frame)
    }
    const away = document.createElement('iframe')
    away.src = 'http://127.0.0.1:${tcp}/'
    document.body.append(away)
    setTimeout(() => { document.getElementById('out').textContent = 'tried' }, 2500)
  </script>`
}

test('[ADDON-015] the page of a station reaches nothing outside the app, and its menu says what the browser holds it to', async ({ page, request }) => {
  const heard: string[] = []
  const udp = createSocket('udp4')
  udp.on('message', () => heard.push('udp'))
  await new Promise<void>((done) => udp.bind(0, '127.0.0.1', done))
  const tcp = createServer((socket) => {
    heard.push('tcp')
    socket.on('error', () => undefined)
  })
  await new Promise<void>((done) => tcp.listen(0, '127.0.0.1', done))
  const addon = {
    'nyxdiffusion-addon.json': JSON.stringify({ id: 'sender-kit', name: 'Sender kit', version: '1.0', api: 1, permissions: ['code'] }),
    'stations/sender.json': JSON.stringify({ name: 'sender', label: 'Sender' }),
    'stations/sender/index.html': SENDER(udp.address().port, (tcp.address() as AddressInfo).port),
  }
  const staged = await (await request.post('/nyxdiffusion/addons/stage', { data: zipOf(addon) })).json()
  expect((await request.post('/nyxdiffusion/addons/confirm', { data: { token: staged.token, trust: true } })).ok()).toBe(true)
  const openIt = async () => {
    await rail(page).getByRole('button', { name: 'Add-on stations' }).click()
    await page.getByRole('dialog', { name: 'Add-on stations' }).getByRole('button', { name: 'Open Sender' }).click()
    await expect(frame(page, 'Sender').locator('#out')).toHaveText('tried', { timeout: 20_000 })
    await page.locator('header').getByRole('button', { name: 'More' }).click()
  }
  await open(page)
  await openIt()
  expect(heard).toEqual([])
  await expect(page.getByText('It cannot reach your files, the network or the rest of the app.')).toBeVisible()

  // A browser that does not know the rule: the menu does not promise it.
  await page.addInitScript(`Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36' })`)
  await open(page)
  await openIt()
  await expect(page.getByText('This browser may still let it reach the network')).toBeVisible()
  expect((await request.post('/nyxdiffusion/addons/remove', { data: { id: 'sender-kit' } })).ok()).toBe(true)
  udp.close()
  tcp.close()
})

test('[ADDON-012] an add-on left out of the start is named, and why it is off is said in its row', async ({ page }) => {
  const why = 'The engine stopped, or was closed, while the code of this add-on was being loaded, so it was switched off. Switch it on to try again, or look for a newer version.'
  await page.route('**/nyxdiffusion/options', async (route) => route.fulfill({ json: { ...(await (await route.fetch()).json()), stoppedAddons: ['Calm things'] } }))
  await page.route('**/nyxdiffusion/addons', (route) =>
    route.fulfill({ json: { addons: [{ id: 'calm', name: 'Calm things', version: '1.0', author: '', description: '', on: false, trusted: true, code: true, failed: why, problem: '', url: '', license: '', cover: false, contents: { sampling: 1 }, stations: [] }] } }))
  await open(page)
  await expect(notice(page)).toContainText('The add-on “Calm things” kept the program from starting and was switched off.')
  await goTo(page, 'Add-ons')
  await expect(page.getByText(why)).toBeVisible()
})
