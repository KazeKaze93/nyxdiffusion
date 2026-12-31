// Starts a built app as a user's first start does and sees that it comes up: with a folder of
// models chosen and nothing else there, it downloads its Python (about 500 MB on a machine
// without an NVIDIA card), starts the engine and serves the page, which draws itself in the app's
// window. Then the app is killed, and no engine may be left behind it.
//
//   node scripts/smoke.mjs [--minutes N] [--drawn SECONDS] [--device processor] [--look COMMAND] PROGRAM [ARGUMENT...]
//
// --device processor: as without a graphics card, on a machine that has one.
// COMMAND runs in the shell a while after the page is there (a picture of the screen, say); the
// check fails with it. Everything the app writes goes to a folder of its own (NYXDIFFUSION_ROOT)
// and is deleted at the end.
import { execSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { notServed } from './served.mjs'

const args = process.argv.slice(2)
const options = { '--minutes': '20', '--drawn': '120', '--device': 'auto', '--look': '' }
while (args[0] in options) options[args.shift()] = args.shift()
if (!args.length) {
  console.error('Which program? node scripts/smoke.mjs PROGRAM')
  process.exit(1)
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nyx-smoke-'))
const models = path.join(root, 'models')
fs.mkdirSync(path.join(models, 'checkpoints'), { recursive: true })
// Not the usual port, which an app of the user's own may hold.
fs.writeFileSync(path.join(root, 'settings.toml'), `[engine]\nport = 18190\ndevice = "${options['--device']}"\n\n[models]\nlayout = "comfyui"\nroot = '${models}'\n\n[updates]\nlook = false\n`)
const log = (name) => {
  try {
    return fs.readFileSync(path.join(root, 'Logs', name), 'utf8')
  } catch {
    return ''
  }
}
const listens = (port) => new Promise((done) => {
  const socket = net.connect(port, '127.0.0.1')
  socket.on('connect', () => (socket.destroy(), done(true))).on('error', () => done(false))
})

const windows = process.platform === 'win32'
const began = Date.now()
const said = () => `${Math.round((Date.now() - began) / 1000)} s`
// A process group of its own elsewhere, so that an AppImage's parts end with it.
const app = spawn(args[0], args.slice(1), { env: { ...process.env, NYXDIFFUSION_ROOT: root }, stdio: ['ignore', 'inherit', 'inherit'], detached: !windows })
let ended = ''
app.on('error', (error) => { ended = `could not be started: ${error.message}` })
app.on('exit', (code, signal) => { ended ||= `ended by itself (${signal ?? code})` })
const end = () => {
  try {
    if (windows) app.kill('SIGKILL')
    else process.kill(-app.pid, 'SIGKILL')
  } catch {
    // It has ended already.
  }
}

async function wrong() {
  let ready
  while (!ready) {
    ready = log('shell.log').match(/engine ready on port (\d+), the page at (\S+)/)
    if (ready) break
    if (ended) return `the app ${ended}`
    if (Date.now() - began > Number(options['--minutes']) * 60_000) return `no engine after ${said()}`
    const failed = log('shell.log').match(/^.*engine failed.*$/m)
    if (failed) return failed[0]
    await sleep(1000)
  }
  console.log(`smoke: engine ready after ${said()}`)
  const [, port, page] = ready
  const served = await notServed(page, root)
  if (served) return served
  // The window's own word (followDrawn in ui/src/lib/layer.ts), the last one it gave.
  const drawn = () => log('shell.log').match(/page: (drawn|blank)$/gm)?.at(-1)
  const until = Date.now() + Number(options['--drawn']) * 1000
  while (drawn() !== 'page: drawn') {
    if (ended) return `the app ${ended}`
    if (Date.now() > until) return `the page has not drawn itself in the window, ${said()}`
    await sleep(500)
  }
  console.log(`smoke: the page drawn after ${said()}`)
  if (options['--look']) {
    await sleep(15_000)
    try {
      execSync(options['--look'], { stdio: 'inherit' })
    } catch {
      return `"${options['--look']}" failed`
    }
  }
  if (drawn() !== 'page: drawn') return 'the page drew itself and went blank'
  if (ended) return `the app ${ended}`
  end()
  for (let i = 0; i < 20; i += 1) {
    if (!(await listens(port)) && !(await listens(new URL(page).port))) return ''
    await sleep(1000)
  }
  return 'the engine was still there 20 seconds after the app was killed'
}

let why
try {
  why = await wrong()
} catch (error) {
  // An app that ends while it is asked something is told by the question first: its end comes a moment later.
  for (let i = 0; i < 20 && !ended; i += 1) await sleep(100)
  why = ended ? `the app ${ended}` : String(error)
}
if (why) {
  for (const name of ['shell.log', 'engine.log']) console.error(`--- ${name}\n${log(name).split('\n').slice(-60).join('\n')}`)
}
end()
await sleep(1000)
fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 })
console[why ? 'error' : 'log'](`smoke: ${why || `the app came up and ended whole, ${said()}`}`)
// The exit code is set and the script left to end: process.exit() right after a fetch breaks Node
// on Windows (an assertion in libuv).
process.exitCode = why ? 1 : 0
