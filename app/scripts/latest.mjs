// Writes latest.json, which a release carries beside its installers and the app looks for a new
// version by (src-tauri/src/update.rs): the version, the notes, the installers with their
// signatures, the notes in the other languages (`notes_in`, see notes.mjs), and the sha256 of each list of Python packages (`python`), by which the app tells
// before an update whether its first start will download packages again.
//
//   node scripts/latest.mjs [--notes FILE] [--url BASE] [--bundle FOLDER] [--out FILE] [--require PLATFORMS]
//
// --require names the platforms a release must have, by commas (windows-x86_64,linux-x86_64,
// linux-x86_64-deb): without one of them, or without its signature, nothing is written.
// Run it after `npx tauri build`, on the same files: the lists are hashed as they were shipped.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { byLanguage } from './notes.mjs'

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const given = (name, usual) => (args.includes(name) ? args[args.indexOf(name) + 1] : usual)

const { version } = JSON.parse(fs.readFileSync(path.join(app, 'src-tauri', 'tauri.conf.json'), 'utf8'))
const bundle = path.resolve(given('--bundle', path.join(app, 'src-tauri', 'target', 'release', 'bundle')))
const base = given('--url', `https://github.com/KazeKaze93/nyxdiffusion/releases/download/v${version}`).replace(/\/$/, '')
const notes = given('--notes', '')

const platforms = {}
for (const [platform, folder, ending] of [
  ['windows-x86_64', 'nsis', '-setup.exe'],
  ['linux-x86_64', 'appimage', '.AppImage'],
  // An app installed from the .deb takes this one only (`own_package`).
  ['linux-x86_64-deb', 'deb', '.deb'],
]) {
  const names = fs.existsSync(path.join(bundle, folder)) ? fs.readdirSync(path.join(bundle, folder)) : []
  const name = names.find((one) => one.includes(`_${version}_`) && one.endsWith(ending) && names.includes(`${one}.sig`))
  if (name) platforms[platform] = { signature: fs.readFileSync(path.join(bundle, folder, `${name}.sig`), 'utf8').trim(), url: `${base}/${encodeURIComponent(name)}` }
}
const missing = given('--require', '').split(',').filter((one) => one && !platforms[one])
if (missing.length) {
  console.error(`No signed package of ${version} in ${bundle} for ${missing.join(', ')}: latest.json is not written.`)
  process.exit(1)
}
if (!Object.keys(platforms).length) {
  console.error(`No signed installer of ${version} in ${bundle}: build it first, with the updater's key.`)
  process.exit(1)
}

const python = {}
for (const name of fs.readdirSync(path.join(app, 'python')).filter((one) => one.endsWith('.lock'))) {
  python[name] = createHash('sha256').update(fs.readFileSync(path.join(app, 'python', name))).digest('hex')
}

const { english, others } = byLanguage(notes ? fs.readFileSync(notes, 'utf8') : '')
const out = path.resolve(given('--out', path.join(bundle, 'latest.json')))
fs.writeFileSync(out, `${JSON.stringify({ version, notes: english, ...(Object.keys(others).length ? { notes_in: others } : {}), pub_date: new Date().toISOString(), platforms, python }, null, 1)}\n`)
console.log(`${out}: ${version} for ${Object.keys(platforms).join(', ')}`)
