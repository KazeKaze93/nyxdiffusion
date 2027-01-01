// Installs a new version over an older one that was worked with, as a person's copy is updated, and
// sees that what is theirs is whole: after the installer, after the first start, after a second one
// and after the uninstaller. For a machine with nothing of its own on it (a runner): it installs
// under this user's name and removes it again.
//
//   node scripts/over.mjs OLD-setup.exe NEW-setup.exe
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { deflateSync, crc32 } from 'node:zlib'

const [before, after] = process.argv.slice(2).map((one) => path.resolve(one))
if (!after || process.platform !== 'win32') {
  console.error('On Windows: node scripts/over.mjs OLD-setup.exe NEW-setup.exe')
  process.exit(1)
}
// A space and letters beyond ASCII, as people's folders have.
const root = path.join(process.env.RUNNER_TEMP ?? process.env.TEMP, 'Nyx обновление')
if (fs.existsSync(root)) {
  console.error(`over: ${root} is there already`)
  process.exit(1)
}
const at = (...parts) => path.join(root, ...parts)
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
const right = (what, is, more = '') => {
  if (!is) throw new Error(`${what}${more && `: ${more}`}`)
  console.log(`over: ${what}`)
}
const log = () => (fs.existsSync(at('Logs', 'shell.log')) ? fs.readFileSync(at('Logs', 'shell.log'), 'utf8') : '')
/** Every file under a folder of the program's, by its path: the checksum. */
const files = (folder) => Object.fromEntries(fs.readdirSync(at(folder), { recursive: true, withFileTypes: true }).filter((one) => one.isFile())
  .map((one) => path.join(one.parentPath, one.name)).map((file) => [path.relative(root, file), sha(fs.readFileSync(file))]))
const lost = (was, is) => Object.keys(was).filter((name) => is[name] !== was[name]).join(', ')

/** A picture of colours with what an A1111 picture says of itself. */
function picture(words, colour) {
  const chunk = (kind, data) => {
    const body = Buffer.concat([Buffer.from(kind), data])
    const ends = Buffer.alloc(8)
    ends.writeUInt32BE(data.length)
    ends.writeUInt32BE(crc32(body), 4)
    return Buffer.concat([ends.subarray(0, 4), body, ends.subarray(4)])
  }
  const head = Buffer.from([0, 0, 0, 64, 0, 0, 0, 64, 8, 2, 0, 0, 0])
  const rows = Buffer.alloc(64 * 193, 0).map((_, place) => (place % 193 ? (place * colour) % 251 : 0))
  const text = `parameters\0${words}\nSteps: 20, Sampler: Euler, CFG scale: 7, Seed: 123456789, Size: 64x64, Model: mine`
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', head), chunk('tEXt', Buffer.from(text)), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))])
}

function install(setup) {
  // NSIS takes the folder as the last word, as it is, without quotes.
  const made = spawnSync(setup, ['/S', ...(setup === before ? [`/D=${root}`] : [])], { windowsVerbatimArguments: true })
  right(`${path.basename(setup)} installed`, made.status === 0 && fs.existsSync(at('nyxdiffusion.exe')) && !fs.existsSync(at('install-unfinished')), `it ended with ${made.status}`)
}

let app
let page = ''
const taken = (port) => new Promise((done) => {
  const socket = net.connect(port, '127.0.0.1')
  socket.on('connect', () => (socket.destroy(), done(true))).on('error', () => done(false))
})
async function start(what) {
  const from = log().length
  let ended = false
  app = spawn(at('nyxdiffusion.exe'), [], { cwd: root, stdio: 'ignore' })
  app.on('exit', () => { ended = true })
  let ready
  for (const began = Date.now(); !ready; await sleep(1000)) {
    const said = log().slice(from)
    ready = said.match(/engine ready on port \d+, the page at (\S+)/)
    const failed = ended ? 'the program ended by itself' : Date.now() - began > 20 * 60_000 ? 'no engine after 20 minutes' : said.match(/^.*engine failed.*$/m)?.[0]
    if (!ready && failed) throw new Error(`${what}: ${failed}`)
  }
  page = ready[1]
  right(`${what}: it is there`, (await fetch(page)).ok)
}
async function end() {
  app.kill('SIGKILL')
  const port = new URL(page).port
  for (let i = 0; i < 30 && (await taken(port)); i += 1) await sleep(1000)
  // A moment for what it held open.
  await sleep(3000)
}
const ask = async (route, body) => {
  const answer = await fetch(new URL(`/nyxdiffusion${route}`, page), body && { method: 'POST', body, headers: typeof body === 'string' ? { 'content-type': 'application/json' } : {} })
  if (!answer.ok) throw new Error(`${route} answered ${answer.status}: ${(await answer.text()).slice(0, 300)}`)
  return answer
}
/** What the library says of the pictures in it, and the files it gives for them. */
async function library() {
  const { pictures } = await (await ask('/library/search', JSON.stringify({ limit: 60 }))).json()
  const all = pictures.map(async ({ id, picked, params }) => {
    const file = sha(Buffer.from(await (await ask(`/image/${id}/full`)).arrayBuffer()))
    return JSON.stringify({ id, picked, prompt: params.prompt, seed: params.seed, model: params.model, file })
  })
  return (await Promise.all(all)).sort()
}

async function over() {
  install(before)
  fs.mkdirSync(at('My models', 'checkpoints'), { recursive: true })
  fs.writeFileSync(at('settings.toml'), `[engine]\nport = 18190\ndevice = "processor"\n\n[models]\nlayout = "comfyui"\nroot = '${at('My models')}'\n\n[updates]\nlook = false\n`)
  await start('the version before')
  const ids = []
  for (const [name, words, colour] of [['one', 'a red lamp', 5], ['two', 'красная лампа', 7], ['three', '一盏红灯', 11]]) {
    ids.push((await (await ask(`/import?name=${name}.png`, picture(words, colour))).json()).picture.id)
  }
  await ask('/mark', JSON.stringify({ id: ids[1], picked: false }))
  await ask('/mark', JSON.stringify({ id: ids[2], picked: true }))
  const mine = await library()
  right('three pictures in its library', mine.length === 3, mine.join('\n'))
  await end()
  const settings = sha(fs.readFileSync(at('settings.toml')))
  const kept = files('Library')

  install(after)
  right('the library is as it was', !lost(kept, files('Library')), lost(kept, files('Library')))
  for (const what of ['the first start after the update', 'the second one']) {
    await start(what)
    const now = await library()
    right(`${what}: the pictures, their words and marks`, JSON.stringify(now) === JSON.stringify(mine), `${mine.join('\n')}\nbecame\n${now.join('\n')}`)
    await end()
  }
  right('the settings are as they were', sha(fs.readFileSync(at('settings.toml'))) === settings)

  const last = files('Library')
  spawnSync(at('uninstall.exe'), ['/S'])
  // The uninstaller goes on from a copy of itself.
  for (let i = 0; i < 90 && fs.existsSync(at('uninstall.exe')); i += 1) await sleep(1000)
  await sleep(3000)
  right('the program is gone', !fs.existsSync(at('nyxdiffusion.exe')))
  right('the library and the settings stay', !lost(last, files('Library')) && sha(fs.readFileSync(at('settings.toml'))) === settings, lost(last, files('Library')))
}

try {
  await over()
  console.log('over: all of it is whole')
} catch (error) {
  console.error(log().split('\n').slice(-60).join('\n'))
  console.error(`over: ${error.message}`)
  app?.kill('SIGKILL')
  process.exitCode = 1
}
