// Whether the version is the same everywhere it is written: tauri.conf.json (which the app and
// its installers take), both crates, both packages, their lock files and the first line of what is
// new (release-notes.md). With a tag (`v0.2.0`),
// whether it is that version too.
//
//   node scripts/versions.mjs [TAG]
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const text = (name) => fs.readFileSync(path.join(app, name), 'utf8').replace(/\r\n/g, '\n')
const json = (name) => JSON.parse(text(name))
/** The first `version = "…"` after a line; '' when there is none. */
const after = (name, line) => text(name).split(`${line}\n`)[1]?.match(/^version = "([^"]+)"/m)?.[1] ?? ''

const found = {
  'app/src-tauri/tauri.conf.json': json('src-tauri/tauri.conf.json').version,
  'app/package.json': json('package.json').version,
  'app/package-lock.json': json('package-lock.json').version,
  'app/package-lock.json, packages': json('package-lock.json').packages[''].version,
  'pyproject.toml': after('../pyproject.toml', '[project]'),
}
for (const crate of ['src-tauri', 'server']) {
  found[`app/${crate}/Cargo.toml`] = after(`${crate}/Cargo.toml`, '[package]')
  // A crate of ours stands in a lock without a `source`; the shell's may name the server's too.
  for (const name of ours()) {
    const line = `name = "${name}"`
    if (text(`${crate}/Cargo.lock`).includes(`${line}\n`)) found[`app/${crate}/Cargo.lock, ${name}`] = after(`${crate}/Cargo.lock`, line)
  }
}
if (fs.existsSync(path.join(app, 'release-notes.md'))) found['app/release-notes.md'] = text('release-notes.md').split('\n')[0].match(/(\d+\.\d+\.\d+)$/)?.[1]
function ours() {
  return ['src-tauri', 'server'].map((crate) => text(`${crate}/Cargo.toml`).match(/^name = "([^"]+)"/m)[1])
}

const version = found['app/src-tauri/tauri.conf.json']
const wrong = Object.entries(found).filter(([, one]) => one !== version)
for (const [place, one] of wrong) console.error(`${place} says ${one || 'nothing'}, app/src-tauri/tauri.conf.json says ${version}`)
const tag = process.argv[2]
if (tag && tag !== `v${version}`) {
  console.error(`The tag is ${tag}, the version is ${version}: the tag must be v${version}`)
  process.exit(1)
}
if (wrong.length) process.exit(1)
console.log(version)
