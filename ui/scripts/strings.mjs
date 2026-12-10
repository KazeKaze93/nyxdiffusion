// Every text of the page, read from the t('…') calls of ui/src, written as the template a new
// translation starts from: nyxdiffusion/locales/template.json, each English text with an empty
// place for its translation. Then, for each locale that comes with NyxDiffusion, how many texts
// it lacks and how many it has that the page no longer uses.
//
//   node scripts/strings.mjs              the template and the counts
//   node scripts/strings.mjs --missing ru the texts ru.json lacks, as JSON to fill in
//   node scripts/strings.mjs --check      as the counts, and exit 1 when a locale lacks any
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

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

const sorted = [...texts.keys()].sort((a, b) => a.localeCompare(b, 'en'))
const args = process.argv.slice(2)
const missingOf = args.includes('--missing') ? args[args.indexOf('--missing') + 1] : ''

const readLocale = (file) => JSON.parse(fs.readFileSync(path.join(folder, file), 'utf8').replace(/^﻿/, ''))
const locales = fs.existsSync(folder) ? fs.readdirSync(folder).filter((name) => name.endsWith('.json') && name !== 'template.json') : []

if (missingOf) {
  const locale = readLocale(`${missingOf}.json`)
  const lacking = Object.fromEntries(sorted.filter((text) => !locale.strings?.[text]).map((text) => [text, '']))
  process.stdout.write(JSON.stringify(lacking, null, 1) + '\n')
  process.exit(0)
}

fs.mkdirSync(folder, { recursive: true })
const template = { code: '', name: '', strings: Object.fromEntries(sorted.map((text) => [text, ''])) }
fs.writeFileSync(path.join(folder, 'template.json'), JSON.stringify(template, null, 1) + '\n')
console.log(`${sorted.length} texts in ${files.length} files: nyxdiffusion/locales/template.json`)
for (const place of unread) console.log(`not a written text, so not in the template: ${place}`)

let short = false
for (const name of locales) {
  const strings = readLocale(name).strings ?? {}
  const lacking = sorted.filter((text) => !strings[text]).length
  const unused = Object.keys(strings).filter((text) => !texts.has(text)).length
  if (lacking) short = true
  console.log(`${name}: ${sorted.length - lacking} of ${sorted.length}, ${lacking} missing, ${unused} the page no longer uses`)
}
if (args.includes('--check') && short) process.exit(1)
