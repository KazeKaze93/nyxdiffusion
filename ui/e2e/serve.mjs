// Starts NyxxWorks with the fake host for the end-to-end tests: an empty library and two small
// packs of cards in e2e/.run, made anew on every start, so each run begins from nothing.
// The fake host draws pictures instead of generating them: no model and no GPU are needed.
//
// NYXX_PYTHON names the Python to run it with (one that has fastapi, uvicorn and Pillow: the
// venv of any A1111-family host has them); `python` when it is not set.
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const repo = join(here, '..', '..')
const run = join(here, '.run')
const port = process.env.NYXX_E2E_PORT ?? '7871'

rmSync(run, { recursive: true, force: true })
mkdirSync(join(run, 'data'), { recursive: true })
mkdirSync(join(run, 'styles'), { recursive: true })

// The Style Grid format: every field quoted, UTF-8 with BOM, CRLF.
const pack = (rows) =>
  '﻿' +
  [['name', 'prompt', 'negative_prompt', 'description', 'category'], ...rows.map(([name, prompt, negative = '']) => [name, prompt, negative, '', name.split('_')[0]])]
    .map((row) => row.map((field) => `"${field}"`).join(','))
    .join('\r\n') +
  '\r\n'

writeFileSync(
  join(run, 'styles', 'styles_creatures.csv'),
  pack([
    ['CREATURE_Dragon', 'dragon, scales, wings'],
    ['CREATURE_Griffin', 'griffin, feathers'],
    ['CREATURE_Unicorn', 'unicorn, horn'],
    ['PLACE_Cave', 'cave, stalactites', 'outdoors'],
    ['PLACE_Meadow', 'meadow, flowers'],
    ['LIGHT_Torchlight', 'torchlight, warm light', 'daylight'],
  ]),
)
writeFileSync(
  join(run, 'styles', 'styles_adventure.csv'),
  pack([
    ['CHARACTER_Knight', '1girl, knight, ponytail'],
    ['OUTFIT_Plate_Armor', 'silver plate armor, blue cape'],
    ['OUTFIT_Red_Coat', 'long red coat, scarf'],
    ['PLACE_Castle', 'castle courtyard'],
  ]),
)

const python = process.env.NYXX_PYTHON || 'python'
const server = spawn(python, ['-B', '-m', 'nyxxworks', port, join(run, 'data'), join(run, 'styles')], { cwd: repo, stdio: 'inherit' })
server.on('exit', (code) => process.exit(code ?? 0))
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.kill())
