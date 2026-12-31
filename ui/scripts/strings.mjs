// Every text of the page, read from the t('…') calls of ui/src and the server's sentences (server.json), written as the template a new
// translation starts from: nyxdiffusion/locales/template.json, each English text with an empty
// place for its translation. Then, for each locale that comes with NyxDiffusion, how many texts
// it lacks and how many it has that the page no longer uses.
//
//   node scripts/strings.mjs              the template and the counts
//   node scripts/strings.mjs --missing ru the texts ru.json lacks, as JSON to fill in
//   node scripts/strings.mjs --check      as the counts, and exit 1 when a locale lacks any or calls a
//                                         term by another name than scripts/terms.json gives it
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { oldNames, termFaults } from './terms.mjs'

const ui = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const folder = path.resolve(ui, '..', 'nyxdiffusion', 'locales')
const ts = createRequire(path.join(ui, 'package.json'))('typescript')

const files = []
const walk = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full)
    else if (/\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) files.push(full)
  }
}
walk(path.join(ui, 'src'))

const texts = new Map()
const unread = []
for (const file of files) {
  const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const visit = (node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 't' && node.arguments.length) {
      const first = node.arguments[0]
      const where = path.relative(ui, file).replace(/\\/g, '/')
      if (ts.isStringLiteral(first) || ts.isNoSubstitutionTemplateLiteral(first)) {
        if (!texts.has(first.text)) texts.set(first.text, where)
      } else if (!where.endsWith('lib/i18n.ts')) {
        const { line } = source.getLineAndCharacterOfPosition(first.getStart())
        unread.push(`${where}:${line + 1}`)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
}

// The sentences the server says (scripts/server_strings.py), translated where they come in.
const serverFile = path.join(folder, 'server.json')
const server = fs.existsSync(serverFile) ? JSON.parse(fs.readFileSync(serverFile, 'utf8')) : []
for (const sentence of server) if (!texts.has(sentence)) texts.set(sentence, 'server')

// The desktop app's own words (app/src-tauri/src/words.rs): its tray and dialogs (tr("…") and
// the sentences it says to its start page, values as {0}), and that page (data-t, T('…')).
const app = path.resolve(ui, '..', 'app')
const rust = path.join(app, 'src-tauri', 'src')
const numbered = (text) => {
  let count = 0
  return text.replace(/\{[A-Za-z_0-9]*(?::[^{}]*)?\}/g, () => `{${count++}}`)
}
if (fs.existsSync(rust)) {
  for (const name of fs.readdirSync(rust).filter((one) => one.endsWith('.rs'))) {
    const source = fs.readFileSync(path.join(rust, name), 'utf8').replace(/^#\[cfg\(test\)\]\s*mod [\s\S]*$/m, '')
    for (const found of source.matchAll(/tr\("((?:[^"\\]|\\.)*)"\)/g)) if (!texts.has(found[1])) texts.set(found[1], 'app')
    for (const found of source.matchAll(/"([A-Z][a-z’']* [^"\\]{8,}[.?])"/g)) {
      const text = numbered(found[1])
      if (!texts.has(text)) texts.set(text, 'app')
    }
  }
}
// The app's own server (app/server/src): the sentences it says to the page, values as {0}, which
// the page translates as they arrive, as it does the engine's. A line marked `// told to a model`
// holds words for a model, not for a person: never translated.
const serverRust = path.join(app, 'server', 'src')
if (fs.existsSync(serverRust)) {
  for (const name of fs.readdirSync(serverRust).filter((one) => one.endsWith('.rs'))) {
    const source = fs
      .readFileSync(path.join(serverRust, name), 'utf8')
      .replace(/^#\[cfg\(test\)\]\s*mod [\s\S]*$/m, '')
      .split('\n')
      .filter((line) => !line.includes('// told to a model'))
      .join('\n')
    for (const found of source.matchAll(/"([A-Z][a-z’']* [^"\\]{8,}[.?])"/g)) {
      const text = numbered(found[1])
      if (!texts.has(text)) texts.set(text, 'server')
    }
  }
}
const splash = path.join(app, 'splash')
if (fs.existsSync(splash)) {
  const html = fs.readFileSync(path.join(splash, 'index.html'), 'utf8')
  for (const found of html.matchAll(/<[^>]*\bdata-t\b[^>]*>([^<]+)</g)) if (!texts.has(found[1].trim())) texts.set(found[1].trim(), 'app')
  for (const found of html.matchAll(/aria-label="([^"]+)" data-t-label/g)) if (!texts.has(found[1])) texts.set(found[1], 'app')
  const script = fs.readFileSync(path.join(splash, 'splash.js'), 'utf8')
  for (const found of script.matchAll(/\bT\((['"])((?:(?!\1)[^\\]|\\.)*)\1\)/g)) if (!texts.has(found[2])) texts.set(found[2], 'app')
}

const sorted = [...texts.keys()].sort((a, b) => a.localeCompare(b, 'en'))
const args = process.argv.slice(2)
const missingOf = args.includes('--missing') ? args[args.indexOf('--missing') + 1] : ''

const readLocale = (file) => JSON.parse(fs.readFileSync(path.join(folder, file), 'utf8').replace(/^﻿/, ''))
const locales = fs.existsSync(folder) ? fs.readdirSync(folder).filter((name) => name.endsWith('.json') && name !== 'template.json' && name !== 'server.json') : []

if (missingOf) {
  const locale = readLocale(`${missingOf}.json`)
  const lacking = Object.fromEntries(sorted.filter((text) => !locale.strings?.[text]).map((text) => [text, '']))
  process.stdout.write(JSON.stringify(lacking, null, 1) + '\n')
  process.exit(0)
}

fs.mkdirSync(folder, { recursive: true })
const template = { code: '', name: '', strings: Object.fromEntries(sorted.map((text) => [text, ''])) }
fs.writeFileSync(path.join(folder, 'template.json'), JSON.stringify(template, null, 1) + '\n')
console.log(`${sorted.length} texts, ${server.length} of them the server's: nyxdiffusion/locales/template.json`)
for (const place of unread) console.log(`not a written text, so not in the template: ${place}`)

const terms = JSON.parse(fs.readFileSync(path.join(ui, 'scripts', 'terms.json'), 'utf8'))
const misnamed = oldNames(terms, sorted)
let short = false
for (const name of locales) {
  const strings = readLocale(name).strings ?? {}
  const lacking = sorted.filter((text) => !strings[text]).length
  const unused = Object.keys(strings).filter((text) => !texts.has(text)).length
  if (lacking) short = true
  misnamed.push(...termFaults(terms, name.replace('.json', ''), strings))
  console.log(`${name}: ${sorted.length - lacking} of ${sorted.length}, ${lacking} missing, ${unused} the page no longer uses`)
}
for (const fault of misnamed) console.log(fault)
// A placeholder in the colour of readable text reads as typed text: hints in empty
// fields take the placeholder colour, set once in index.css. A field class that paints them otherwise
// fails the check.
const loudHints = files.filter((file) => /placeholder:text-(?!placeholder)/.test(fs.readFileSync(file, 'utf8'))).map((file) => path.relative(ui, file))
for (const file of loudHints) console.log(`a placeholder not in the colour of its own: ${file}`)
if (args.includes('--check') && (short || misnamed.length || loudHints.length)) process.exit(1)
