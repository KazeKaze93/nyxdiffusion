// Starts the server's archive (pack-server.mjs) the way launch.py does it for Stability Matrix, on
// the processor and with nothing beside it, and sees that the page comes up and that nothing is
// left behind when launch.py is killed.
//
//   node scripts/smoke-server.mjs ARCHIVE PYTHON [LAUNCHER]
//
// PYTHON has the packages of a lock of app/python. All that is written goes to a folder of its own,
// deleted at the end. LAUNCHER: another file in launch.py's place (the tests).
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const [archive, python, launcher = fileURLToPath(new URL('../../launch.py', import.meta.url))] = process.argv.slice(2)
if (!python) {
  console.error('node scripts/smoke-server.mjs ARCHIVE PYTHON')
  process.exit(1)
}
const minutes = Number(process.env.SMOKE_MINUTES ?? 10)
const port = 18290
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nyx-smoke-server-'))
const listens = () => new Promise((done) => {
  const socket = net.connect(port, '127.0.0.1')
  socket.on('connect', () => (socket.destroy(), done(true))).on('error', () => done(false))
})
const began = Date.now()
const said = () => `${Math.round((Date.now() - began) / 1000)} s`

let printed = ''
let ended = ''
const program = spawn(python, ['-u', launcher, '--from', archive, '--port', String(port), '--cpu',
  '--data', path.join(root, 'data'), '--engine-dir', path.join(root, 'engine'), '--models-dir', path.join(root, 'models')])
for (const stream of [program.stdout, program.stderr]) stream.on('data', (text) => { printed += text })
program.on('error', (error) => { ended = `could not be started: ${error.message}` })
program.on('exit', (code, signal) => { ended ||= `ended by itself (${signal ?? code})` })

async function wrong() {
  if (await listens()) return `port ${port} is taken`
  let page
  while (!(page = printed.match(/^NyxDiffusion is ready: (\S+)/m)?.[1])) {
    if (ended) return `launch.py ${ended}`
    if (Date.now() - began > minutes * 60_000) return `not ready after ${said()}`
    await sleep(500)
  }
  console.log(`smoke-server: ready after ${said()}`)
  const html = await fetch(page).then((answer) => (answer.ok ? answer.text() : ''))
  const script = html.match(/src="([^"]*assets\/index\.js[^"]*)"/)?.[1]
  if (!script || !(await fetch(new URL(script, page))).ok) return `no page at ${page}`
  const answer = await fetch(new URL('/nyxdiffusion/options', page))
  if (!answer.ok || typeof (await answer.json()) !== 'object') return `/nyxdiffusion/options answered ${answer.status}`
  if (ended) return `launch.py ${ended}`
  program.kill('SIGKILL')
  for (let i = 0; i < 20; i += 1) {
    if (!(await listens())) return ''
    await sleep(1000)
  }
  return 'the server was still there 20 seconds after launch.py was killed'
}

const why = await wrong().catch(String)
if (why) console.error(printed.split('\n').slice(-80).join('\n'))
program.kill('SIGKILL')
await sleep(1000)
fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 })
console[why ? 'error' : 'log'](`smoke-server: ${why || `the page came up and all of it ended, ${said()}`}`)
// Not process.exit(): see smoke.mjs.
process.exitCode = why ? 1 : 0
