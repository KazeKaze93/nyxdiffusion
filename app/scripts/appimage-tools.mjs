// Puts what Tauri makes an AppImage with into Tauri's cache, each file at the sha256 that
// app/appimage-tools.json pins: Tauri downloads only what is not there, and checks none of it.
// Run on Linux before `npx tauri build` of a release.
//
//   node scripts/appimage-tools.mjs [FOLDER]      FOLDER: Tauri's cache, ~/.cache/tauri
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pins = JSON.parse(fs.readFileSync(path.join(app, 'appimage-tools.json'), 'utf8'))
const cli = JSON.parse(fs.readFileSync(path.join(app, 'package-lock.json'), 'utf8')).packages['node_modules/@tauri-apps/cli'].version
if (cli !== pins.tauri) {
  console.error(`appimage-tools: the names in app/appimage-tools.json are those of Tauri ${pins.tauri}, app/package-lock.json has ${cli}`)
  process.exit(1)
}
const cache = process.argv[2] ?? path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'tauri')
const sum = (bytes) => createHash('sha256').update(bytes).digest('hex')

async function lay() {
  for (const [name, { url, sha256 }] of Object.entries(pins.files)) {
    const file = path.join(cache, name)
    if (!fs.existsSync(file) || sum(fs.readFileSync(file)) !== sha256) {
      const answer = await fetch(url)
      if (!answer.ok) throw new Error(`appimage-tools: ${url} answered ${answer.status}`)
      const bytes = Buffer.from(await answer.arrayBuffer())
      if (sum(bytes) !== sha256) throw new Error(`appimage-tools: the sha256 of ${url} is ${sum(bytes)}, app/appimage-tools.json says ${sha256}`)
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, bytes)
    }
    fs.chmodSync(file, 0o755)
    console.log(`appimage-tools: ${name}`)
  }
}

await lay().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
