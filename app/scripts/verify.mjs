// Whether the installed app will take these packages: each one's signature is of the key the app
// carries (tauri.conf.json), fits the file, and names the version (`requireSignedVersion`).
// `tauri signer sign` does not compare its key with the app's, so a wrong one is found only here.
//
//   node scripts/verify.mjs FOLDER [--latest FILE] [--pubkey FILE] [--version VERSION]
//
// The signatures are the .sig files beside the packages, or with --latest those in latest.json,
// which are the ones the app reads; then every package it names has to be in FOLDER.
//
// A .sig is minisign's text in base64: a comment, the signature ("ED", the key's id, Ed25519 over
// the file's BLAKE2b-512), the trusted comment, and Ed25519 over the signature and that comment.
import { createHash, createPublicKey, verify } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const given = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : '')
const config = JSON.parse(fs.readFileSync(path.join(app, 'src-tauri', 'tauri.conf.json'), 'utf8'))

const lines = (base64) => Buffer.from(base64.trim(), 'base64').toString('utf8').split(/\r?\n/)
const pubkey = Buffer.from(lines(given('--pubkey') ? fs.readFileSync(given('--pubkey'), 'utf8') : config.plugins.updater.pubkey)[1] ?? '', 'base64')
if (pubkey.length !== 42) {
  console.error('The public key is not one of minisign')
  process.exit(1)
}
// Ed25519's fixed head of an SPKI key, then the 32 bytes.
const key = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), pubkey.subarray(10)]), format: 'der', type: 'spki' })

/** What is wrong with a package's signature; '' when the app takes it. */
function fault(file, base64, version) {
  const [, signature64, trusted = '', global64] = lines(base64)
  const signature = Buffer.from(signature64 ?? '', 'base64')
  const global = Buffer.from(global64 ?? '', 'base64')
  if (signature.length !== 74 || global.length !== 64 || signature.subarray(0, 2).toString() !== 'ED') return 'its signature cannot be read'
  if (!signature.subarray(2, 10).equals(pubkey.subarray(2, 10))) return 'signed with another key than the app carries'
  const sum = createHash('blake2b512').update(fs.readFileSync(file)).digest()
  if (!verify(null, sum, key, signature.subarray(10))) return 'the signature is not of this file'
  const comment = trusted.replace(/^trusted comment: /, '')
  if (!verify(null, Buffer.concat([signature.subarray(10), Buffer.from(comment)]), key, global)) return "the signature's comment was changed"
  const signed = comment.split('\t').find((one) => one.startsWith('version:'))?.slice('version:'.length)
  if (signed !== version) return `signed for version ${signed ?? '(none)'}, not ${version}`
  return ''
}

const folder = args[0]
const files = fs.readdirSync(folder, { recursive: true, withFileTypes: true }).filter((one) => one.isFile()).map((one) => path.join(one.parentPath, one.name))
const checks = []
let version = given('--version') || config.version
if (given('--latest')) {
  const latest = JSON.parse(fs.readFileSync(given('--latest'), 'utf8'))
  if (given('--version') && latest.version !== version) {
    console.error(`latest.json is of ${latest.version}, not ${version}`)
    process.exit(1)
  }
  version = latest.version
  for (const [platform, { url, signature }] of Object.entries(latest.platforms)) {
    const name = decodeURIComponent(new URL(url).pathname.split('/').pop())
    checks.push([`${platform}, ${name}`, files.find((one) => path.basename(one) === name), signature])
  }
} else {
  for (const file of files.filter((one) => /\.(exe|AppImage|deb)$/.test(one))) {
    checks.push([path.basename(file), file, files.includes(`${file}.sig`) ? fs.readFileSync(`${file}.sig`, 'utf8') : ''])
  }
}
if (!checks.length) {
  console.error(`No package in ${folder}`)
  process.exit(1)
}
let bad = 0
for (const [name, file, signature] of checks) {
  const why = !file ? 'the file is not there' : !signature ? 'it has no signature' : fault(file, signature, version)
  if (why) bad += 1
  console[why ? 'error' : 'log'](`${name}: ${why || `fits, ${version}`}`)
}
process.exit(bad ? 1 : 0)
