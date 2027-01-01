// Whether the page at an address draws itself, seen by a browser without a window: Chrome, Edge or
// Chromium of this machine (BROWSER names another). The page says it of itself, on its <html>
// (followDrawn in ui/src/lib/layer.ts); the app's own window says the same into Logs/shell.log.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const PLACES = {
  win32: ['ProgramFiles', 'ProgramFiles(x86)', 'LOCALAPPDATA'].flatMap((name) => ['Google/Chrome/Application/chrome.exe', 'Microsoft/Edge/Application/msedge.exe'].map((file) => path.join(process.env[name] ?? '', file))),
  darwin: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'],
}[process.platform] ?? ['google-chrome', 'chromium', 'chromium-browser', 'microsoft-edge'].map((name) => `/usr/bin/${name}`)

/** What is wrong with the page, '' when it has drawn itself within `seconds` of being opened. `folder` takes the
 * browser's own files; how long the browser itself takes to start is not the page's matter. */
export async function notDrawn(page, folder, seconds = 60) {
  const program = process.env.BROWSER || PLACES.find((file) => fs.existsSync(file))
  if (!program) return 'no browser to look at the page with: name one in BROWSER'
  const own = path.join(folder, 'browser')
  const browser = spawn(program, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0', `--user-data-dir=${own}`, 'about:blank'], { stdio: 'ignore' })
  let failed = ''
  browser.on('error', (error) => { failed = `the browser could not be started: ${error.message}` })
  let until = Date.now() + 60_000
  let socket
  try {
    let port
    while (!port) {
      if (failed || Date.now() > until) return failed || 'the browser did not start'
      await sleep(200)
      try {
        port = fs.readFileSync(path.join(own, 'DevToolsActivePort'), 'utf8').split('\n')[0]
      } catch {
        // Not yet.
      }
    }
    const tab = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((one) => one.type === 'page')
    socket = new WebSocket(tab.webSocketDebuggerUrl)
    await new Promise((done, stop) => { socket.onopen = done; socket.onerror = () => stop(new Error('the browser does not answer')) })
    const waiting = new Map()
    const errors = []
    let last = 0
    socket.onmessage = ({ data }) => {
      const said = JSON.parse(data)
      if (said.method === 'Runtime.exceptionThrown') errors.push(said.params.exceptionDetails.exception?.description ?? said.params.exceptionDetails.text)
      waiting.get(said.id)?.(said.result)
      waiting.delete(said.id)
    }
    const ask = (method, params = {}) => new Promise((done) => {
      last += 1
      waiting.set(last, done)
      socket.send(JSON.stringify({ id: last, method, params }))
    })
    await ask('Runtime.enable')
    await ask('Page.navigate', { url: page })
    until = Date.now() + seconds * 1000
    const drawn = async () => (await ask('Runtime.evaluate', { expression: 'document.documentElement.dataset.drawn' })).result?.value === 'yes'
    while (!(await drawn())) {
      if (Date.now() > until) return ['the page has not drawn itself', ...errors.slice(0, 3)].join('\n')
      await sleep(250)
    }
    // And stands: what comes in after the first look may still bring it down.
    await sleep(3000)
    return (await drawn()) ? '' : ['the page drew itself and went blank', ...errors.slice(0, 3)].join('\n')
  } finally {
    socket?.close()
    const gone = new Promise((done) => browser.on('exit', done))
    if (browser.exitCode === null && browser.kill()) await Promise.race([gone, sleep(5000)])
  }
}
