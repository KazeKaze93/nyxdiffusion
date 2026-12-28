// Packs NyxDiffusion's server without its window, for launch.py (and Stability Matrix, which
// starts it): what the installer ships (`resources` of tauri.conf.json, one list for both) and
// nyxd-serve, flat, as a .zip on Windows and a .tar.gz on Linux, which keeps what may be run.
//
//   node scripts/pack-server.mjs [--server FILE] [--out FOLDER]
//
// Before it: `npm run build` in ui, core.mjs, uv.mjs and ffmpeg.mjs here, and in app/server
// `cargo build --release --locked --bin nyxd-serve`.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const shell = path.join(app, 'src-tauri')
const args = process.argv.slice(2)
const given = (name, usual) => path.resolve(args.includes(name) ? args[args.indexOf(name) + 1] : usual)
const windows = process.platform === 'win32'
const program = windows ? 'nyxd-serve.exe' : 'nyxd-serve'
const server = given('--server', path.join(app, 'server', 'target', 'release', program))
const out = given('--out', path.join(shell, 'target', 'release', 'bundle', 'server'))

const json = (name) => JSON.parse(fs.readFileSync(path.join(shell, name), 'utf8'))
const { version, bundle } = json('tauri.conf.json')
// Tauri merges the system's own file over the first: a null takes an entry out.
const resources = { ...bundle.resources, ...(windows ? {} : json('tauri.linux.conf.json').bundle.resources) }
const stop = (text) => {
  console.error(`pack-server: ${text}`)
  process.exit(1)
}
const lies = (file, folder) => path.join(folder, ...file.split('/'))

const files = `${out}.files`
fs.rmSync(files, { recursive: true, force: true })
fs.rmSync(out, { recursive: true, force: true })
fs.mkdirSync(files, { recursive: true })
fs.mkdirSync(out, { recursive: true })
if (!windows) {
  // The first file's entries go to the root there, the second's to code/, where they are kept.
  for (const [from, to] of Object.entries(resources)) if (to && !to.startsWith('code/')) stop(`${from} goes to ${to}, outside code/`)
}
for (const [from, to] of Object.entries(resources)) {
  if (!to) continue
  const source = path.resolve(shell, from)
  if (!fs.existsSync(source)) stop(`${source} is not there: what makes it is said at the top of this script`)
  fs.cpSync(source, lies(to.replace(/^code\//, ''), files), { recursive: true, filter: (one) => path.basename(one) !== '__pycache__' })
}
if (!fs.existsSync(server)) stop(`${server} is not there: cargo build --release --locked --bin nyxd-serve`)
fs.copyFileSync(server, path.join(files, program))
if (!windows) for (const one of [program, 'uv/uv', 'ffmpeg/bin/ffmpeg']) fs.chmodSync(lies(one, files), 0o755)

const exe = windows ? '.exe' : ''
const locks = windows ? ['python.lock', 'python-cpu.lock'] : ['python-linux.lock', 'python-cpu-linux.lock']
const needs = ['nyxdiffusion/engine.py', 'nyxdiffusion/locales/ru.json', 'ui/dist/index.html', 'ui/dist/assets/index.js', 'core/nodes.py', `uv/uv${exe}`, `ffmpeg/bin/ffmpeg${exe}`, 'LICENSE', 'SOURCES.md', ...locks]
const lacks = needs.filter((one) => !fs.existsSync(lies(one, files)))
if (lacks.length) stop(`without ${lacks.join(', ')}`)

const archive = path.join(out, `NyxDiffusion_${version}_server_${windows ? 'windows-x64.zip' : 'linux-x64.tar.gz'}`)
const inside = fs.readdirSync(files).sort()
// Windows' own tar writes zip files (a Git for Windows tar earlier on PATH does not).
if (windows) execFileSync(path.join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-a', '-cf', archive, ...inside], { cwd: files })
else execFileSync('tar', ['--owner=0', '--group=0', '-czf', archive, ...inside], { cwd: files })
fs.rmSync(files, { recursive: true, force: true })
console.log(`${archive}: ${(fs.statSync(archive).size / 1048576).toFixed(1)} MB`)
