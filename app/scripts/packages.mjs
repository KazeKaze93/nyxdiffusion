// Whether a build made the packages it should: one of each kind, of this version, neither empty
// nor swollen, with what the app cannot start without in it.
//
//   node scripts/packages.mjs KIND... [--bundle FOLDER] [--notes FILE] [--listing FILE [--carried FILE]]
//   KIND: nsis, appimage, deb
//
// Looks inside with what each system has: 7z (nsis), dpkg-deb (deb), the AppImage itself.
// --notes: what is new; the program in each package must hold that very text, to show it without a
// net (it is compiled in from NYXD_RELEASE_NOTES).
// --listing: what that tool said, kept in a file, where the tool is not there; --carried: the same
// for the program taken out of the package.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const given = (name, usual) => (args.includes(name) ? args.splice(args.indexOf(name), 2)[1] : usual)
const bundle = path.resolve(given('--bundle', path.join(app, 'src-tauri', 'target', 'release', 'bundle')))
const notes = given('--notes', '')
const listing = given('--listing', '')
const carried = given('--carried', '')
const { version } = JSON.parse(fs.readFileSync(path.join(app, 'src-tauri', 'tauri.conf.json'), 'utf8'))

const MB = 1024 * 1024
const [SMALLEST, LARGEST] = [60 * MB, 300 * MB]
const always = ['nyxdiffusion/engine.py', 'ui/dist/index.html', 'ui/dist/assets/index.js', 'ui/dist/assets/index.css', 'core/nodes.py', 'LICENSE', 'SOURCES.md']
const linux = [...always, 'uv/uv', 'ffmpeg/bin/ffmpeg', 'python-linux.lock', 'python-cpu-linux.lock'].map((one) => `/code/${one}`)
const run = (program, words, cwd) => (listing ? fs.readFileSync(listing, 'utf8') : execFileSync(program, words, { cwd, encoding: 'utf8', maxBuffer: 256 * MB, stdio: ['ignore', 'pipe', 'inherit'] }))

/** The program itself, out of a package. */
const taken = (program, words) => (listing ? fs.readFileSync(carried) : execFileSync(program, words, { maxBuffer: 256 * MB, stdio: ['ignore', 'pipe', 'inherit'] }))

const KINDS = {
  nsis: {
    ending: '_x64-setup.exe',
    needs: [...always, 'nyxdiffusion.exe', 'uv/uv.exe', 'ffmpeg/bin/ffmpeg.exe', 'python.lock', 'python-cpu.lock'].map((one) => `/${one}`),
    // `Path = nyxdiffusion\engine.py` of each file.
    list: (file) => run('7z', ['l', '-slt', '-ba', file]).split(/\r?\n/).filter((one) => one.startsWith('Path = ')).map((one) => `/${one.slice(7).replaceAll('\\', '/')}`),
    // -r: 7z reads the script without its branches, so a SetOutPath before the files can put them under another folder.
    program: (file) => taken('7z', ['x', '-so', '-r', file, 'nyxdiffusion.exe']),
  },
  deb: {
    ending: '_amd64.deb',
    needs: [...linux, '/usr/bin/nyxdiffusion'],
    list: (file) => run('dpkg-deb', ['-c', file]).split('\n').map((one) => `/${one.match(/ \d\d:\d\d (?:\.\/)?(.*)$/)?.[1]}`),
    program: (file) => taken('bash', ['-c', `set -o pipefail; dpkg-deb --fsys-tarfile "$1" | tar -xO --wildcards '*usr/bin/nyxdiffusion'`, 'bash', file]),
  },
  appimage: {
    ending: '_amd64.AppImage',
    needs: [...linux, '/usr/bin/nyxdiffusion', '/AppRun'],
    list: (file) => {
      const into = fs.mkdtempSync(path.join(os.tmpdir(), 'appimage-'))
      try {
        fs.chmodSync(file, 0o755)
        run(file, ['--appimage-extract'], into)
        const own = path.join(into, 'squashfs-root', 'usr', 'bin', 'nyxdiffusion')
        if (fs.existsSync(own)) unpacked = fs.readFileSync(own)
        return fs.readdirSync(path.join(into, 'squashfs-root'), { recursive: true }).map((one) => `/${one}`)
      } finally {
        fs.rmSync(into, { recursive: true, force: true })
      }
    },
    program: () => unpacked,
  },
}

const news = notes && fs.readFileSync(notes, 'utf8').trim()
let unpacked = null
let bad = 0
const say = (text) => {
  bad += 1
  console.error(text)
}
for (const kind of args) {
  if (!KINDS[kind]) {
    say(`${kind}: not a kind of package (${Object.keys(KINDS).join(', ')})`)
    continue
  }
  const { ending, needs, list, program } = KINDS[kind]
  const folder = path.join(bundle, kind)
  const names = fs.existsSync(folder) ? fs.readdirSync(folder).filter((one) => one.endsWith(path.extname(ending))) : []
  if (names.length !== 1 || names[0] !== `NyxDiffusion_${version}${ending}`) {
    say(`${kind}: NyxDiffusion_${version}${ending} is wanted, found ${names.join(', ') || 'nothing'}`)
    continue
  }
  const file = path.join(folder, names[0])
  const { size } = fs.statSync(file)
  if (size < SMALLEST || size > LARGEST) {
    say(`${names[0]}: ${(size / MB).toFixed(1)} MB, outside ${SMALLEST / MB} to ${LARGEST / MB}`)
    continue
  }
  const inside = list(file)
  const lacks = needs.filter((want) => !inside.some((one) => one.endsWith(want)))
  if (lacks.length) say(`${names[0]}: without ${lacks.join(', ')}`)
  else if (notes && !(news && program(file).includes(news))) say(`${names[0]}: the program does not hold the text of ${path.basename(notes)}`)
  else console.log(`${names[0]}: ${(size / MB).toFixed(1)} MB, ${inside.length} files, whole`)
}
if (!args.length) say('Which packages? nsis, appimage, deb')
process.exit(bad ? 1 : 0)
