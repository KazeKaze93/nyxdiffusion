// What smoke.mjs and smoke-server.mjs ask of a program that says it is ready: its page, a script
// that is one, and options the page can start from. Whether it draws itself: drawn.mjs, and the
// app's own window (smoke.mjs).
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const list = (value) => Array.isArray(value)
const some = (value) => list(value) && value.length > 0
const record = (value) => value !== null && typeof value === 'object' && !list(value)
/** What the page cannot start without; a first start has no models, and says so with an empty list. */
const NEEDED = {
  host: (value) => typeof value === 'string' && value !== '',
  samplers: some, schedulers: some, sampling: some,
  models: list, loras: list, vaes: list,
  video: record, audio: record, mesh: record, batch: record,
}

/** What is wrong with the program at `page`, '' when nothing is. `folder` takes a file for a moment. */
export async function notServed(page, folder) {
  const html = await fetch(page).then((answer) => (answer.ok ? answer.text() : ''))
  const address = html.match(/src="([^"]*assets\/index\.js[^"]*)"/)?.[1]
  const script = address && await fetch(new URL(address, page))
  if (!script?.ok) return `no page at ${page}`
  const kind = script.headers.get('content-type') ?? 'nothing'
  if (!/javascript/.test(kind)) return `the script of the page is served as ${kind}`
  const file = path.join(folder, 'index.mjs')
  fs.writeFileSync(file, await script.text())
  const whole = fs.statSync(file).size > 0 && spawnSync(process.execPath, ['--check', file]).status === 0
  fs.rmSync(file)
  if (!whole) return 'the script of the page is no script'
  const answer = await fetch(new URL('/nyxdiffusion/options', page))
  if (!answer.ok) return `/nyxdiffusion/options answered ${answer.status}`
  const options = await answer.json().catch(() => null)
  if (!record(options)) return '/nyxdiffusion/options is no record'
  const wrong = Object.keys(NEEDED).filter((name) => !NEEDED[name](options[name]))
  return wrong.length ? `/nyxdiffusion/options is wrong in: ${wrong.join(', ')}` : ''
}
