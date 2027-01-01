// What is new in a version, in the languages of the program: one text, the message of the release's
// tag. English comes first; each other language begins with a line of its own, `<!-- ru -->` or
// `<!-- zh-CN -->`. GitHub and `notes` of latest.json, which the versions before 0.2.1 show as it is,
// get the English alone; the others go beside it (`notes_in`). src-tauri/src/update.rs reads the same
// lines in the text built into the program (`by_language`).
//
//   node scripts/notes.mjs FILE   whether it can be set as a tag's message, and what is in it
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const MARK = /^<!-- ([a-z]{2}(?:-[A-Z]{2})?) -->[ \t]*$/m
/** Windows holds a variable of 32,767 characters, and the build is given the text in one. */
const MOST = 30_000

export function byLanguage(text) {
  const [english, ...rest] = text.replaceAll('\r\n', '\n').split(MARK)
  const others = {}
  for (let at = 0; at < rest.length; at += 2) if (rest[at + 1].trim()) others[rest[at]] = rest[at + 1].trim()
  return { english: english.trim(), others }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const text = fs.readFileSync(process.argv[2], 'utf8')
  const { english, others } = byLanguage(text)
  const wrong = [
    !english && 'the English text, which comes first, is missing',
    text.length > MOST && `${text.length} characters, more than ${MOST}: the build on Windows could not be given it`,
    /^<!--(?! [a-z]{2}(?:-[A-Z]{2})? -->[ \t]*$)/m.test(text.replaceAll('\r\n', '\n')) && 'a line begins with <!-- and names no language: <!-- ru --> or <!-- zh-CN --> is meant',
  ].filter(Boolean)
  for (const one of wrong) console.error(`${process.argv[2]}: ${one}`)
  if (!wrong.length) console.log(`en ${english.length}${Object.entries(others).map(([code, one]) => `, ${code} ${one.length}`).join('')} characters`)
  process.exit(wrong.length ? 1 : 0)
}
