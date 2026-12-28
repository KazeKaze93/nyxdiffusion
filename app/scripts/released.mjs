// Takes a published release the way the installed app does, by the address of its latest.json,
// and checks what came against SHA256SUMS, which lies beside the packages. verify.mjs with
// --latest then says whether the app will install them.
//
//   node scripts/released.mjs ADDRESS FOLDER
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const [address, folder] = process.argv.slice(2)
if (!folder) {
  console.error('node scripts/released.mjs ADDRESS FOLDER')
  process.exit(1)
}
async function get(url) {
  const answer = await fetch(url)
  if (!answer.ok) throw new Error(`${url} answered ${answer.status}`)
  const bytes = Buffer.from(await answer.arrayBuffer())
  const name = decodeURIComponent(new URL(url).pathname.split('/').pop())
  fs.writeFileSync(path.join(folder, name), bytes)
  return [name, bytes]
}

async function whole() {
  fs.mkdirSync(folder, { recursive: true })
  const [, bytes] = await get(address)
  const { version, platforms } = JSON.parse(bytes.toString('utf8'))
  const urls = Object.values(platforms).map((one) => one.url)
  const [, list] = await get(new URL('SHA256SUMS', urls[0]).href)
  const sums = Object.fromEntries(list.toString('utf8').trim().split('\n').map((line) => line.split(/ [ *]/).reverse()))
  let bad = 0
  for (const url of urls) {
    const [name, file] = await get(url)
    const fits = createHash('sha256').update(file).digest('hex') === sums[name]
    if (!fits) bad += 1
    console[fits ? 'log' : 'error'](`${name}: ${fits ? 'as in SHA256SUMS' : `not what SHA256SUMS says (${sums[name] ?? 'nothing'})`}`)
  }
  console.log(`version ${version}, ${Object.keys(platforms).join(', ')}`)
  return !bad
}

// The exit code is set and the script left to end: process.exit(), or an error nobody caught, right
// after a fetch breaks Node on Windows (an assertion in libuv).
process.exitCode = await whole().catch((error) => console.error(error.message)) ? 0 : 1
