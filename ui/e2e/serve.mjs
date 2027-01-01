// Starts NyxDiffusion with the fake host for the end-to-end tests: an empty library and two small
// packs of cards in e2e/.run, made anew on every start, so each run begins from nothing.
// The fake host draws pictures instead of generating them: no model and no GPU are needed.
// As in the app, the page is the app's server's (app/server, nyxd-serve, built here first),
// with the engine behind it on the next port.
//
// NYXD_PYTHON names the Python to run it with (one that has aiohttp and Pillow: the engine's
// own venv has them); `python` when it is not set. CARGO names cargo, else it is looked for on
// the PATH and in ~/.cargo/bin.
import { randomBytes } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const repo = join(here, '..', '..')
const port = process.env.NYXD_E2E_PORT ?? '7871'
// Another port, another folder: parts of the tests can run side by side.
// NYXD_E2E_RUN: a folder of one's own, to try a long path or one with other letters.
const run = process.env.NYXD_E2E_RUN ?? join(here, port === '7871' ? '.run' : `.run-${port}`)
const enginePort = String(Number(port) + 1)

// The app's server, built (a moment when it is built already).
const own = join(homedir(), '.cargo', 'bin', process.platform === 'win32' ? 'cargo.exe' : 'cargo')
const cargo = process.env.CARGO || (spawnSync('cargo', ['--version']).status === 0 ? 'cargo' : own)
const serverDir = join(repo, 'app', 'server')
const built = spawnSync(cargo, ['build', '--quiet', '--bin', 'nyxd-serve'], { cwd: serverDir, stdio: 'inherit' })
if (built.status !== 0) process.exit(built.status ?? 1)
const serve = join(serverDir, 'target', 'debug', process.platform === 'win32' ? 'nyxd-serve.exe' : 'nyxd-serve')
if (!existsSync(serve)) process.exit(1)

rmSync(run, { recursive: true, force: true })
mkdirSync(join(run, 'data'), { recursive: true })
mkdirSync(join(run, 'styles'), { recursive: true })
// As after an update from 0.2.0: the newest 12 batches keep their drafts. A new library keeps all.
writeFileSync(join(run, 'data', 'storage.json'), JSON.stringify({ batches: 12 }))
// A wildcard list for __pets__ in the words.
mkdirSync(join(run, 'data', 'wildcards'), { recursive: true })
writeFileSync(join(run, 'data', 'wildcards', 'pets.txt'), 'cat\ndog\nfox\n')
// A theme of one's own, for the theme menu.
mkdirSync(join(run, 'data', 'themes'), { recursive: true })
writeFileSync(join(run, 'data', 'themes', 'sea.json'), JSON.stringify({ name: 'Sea', base: 'light', tokens: { primary: '#0ea5e9', background: '204 94% 94%' } }))
// A translation of one's own, for the language menu: a few texts, the rest stays in English.
mkdirSync(join(run, 'data', 'locales'), { recursive: true })
writeFileSync(join(run, 'data', 'locales', 'eo.json'), JSON.stringify({ code: 'eo', name: 'Esperanto', strings: { Generate: 'Verki', 'Generate {0}': 'Faru {0}', 'The test engine cannot read poses.': 'La falsa gastiganto legas neniun pozon.', 'Not with a LoRA in a region.': 'Ne kun LoRA en regiono.' } }))
// A tag list, as tagcomplete's lists are written, for the tags offered while typing.
mkdirSync(join(run, 'data', 'tags'), { recursive: true })
writeFileSync(join(run, 'data', 'tags', 'test.csv'), 'red_hair,0,9000,"redhead"\nred_eyes,0,8000,""\nsmile_(expression),0,100,""\n')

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

// A folder of models for the shelf: files with a safetensors header and nothing after it, which
// is all the model index reads. Their tensors' names tell the base, the header's model name the line.
const models = join(run, 'models')
const model = (kind, file, tensors, meta = {}, side = null) => {
  const folder = dirname(join(models, kind, file))
  mkdirSync(folder, { recursive: true })
  const header = Buffer.from(
    JSON.stringify({ __metadata__: meta, ...Object.fromEntries(tensors.map((name) => [name, { dtype: 'F16', shape: [1], data_offsets: [0, 0] }])) }),
  )
  const length = Buffer.alloc(8)
  length.writeBigUInt64LE(BigInt(header.length))
  writeFileSync(join(models, kind, file), Buffer.concat([length, header]))
  if (side) writeFileSync(join(models, kind, file.replace(/\.safetensors$/, '.json')), JSON.stringify(side))
}
const XL = ['conditioner.embedders.1.model.ln_final.weight', 'model.diffusion_model.out.0.weight']
const XL_LORA = ['lora_te2_text_model_encoder_layers_0_mlp_fc1.alpha']
model('checkpoints', 'fake-a.safetensors', XL)
model('checkpoints', 'fake-b.safetensors', XL)
model('loras', 'detail_slider.safetensors', XL_LORA, { ss_sd_model_name: 'noobaiXLNAIXL_epsilonPred11' }, { 'activation text': 'detailed, sharp focus, intricate', 'preferred weight': 0.6, description: 'More or less <b>detail</b>.' })
model('loras', 'characters/knight_girl.safetensors', XL_LORA, { ss_sd_model_name: 'illustriousXL_v01', ss_output_name: 'training_0042' }, { 'activation text': 'knight girl, silver armor' })
model('loras', 'styles/pony_look.safetensors', XL_LORA, { ss_sd_model_name: 'ponyDiffusionV6XL' }, { 'activation text': 'pony look' })
model('loras', 'styles/old_ink.safetensors', ['lora_te_text_model_encoder_layers_0_mlp_fc1.alpha'])
model('embeddings', 'soft_negative.safetensors', ['clip_g', 'clip_l'])

const python = process.env.NYXD_PYTHON || 'python'
// The same key for both, as the app gives them: the engine answers only the server.
// NYXD_BIN: what the tests delete goes into a folder of theirs, not into the Recycle Bin of this computer.
const env = { ...process.env, NYXD_BIN: join(run, 'bin'), NYXD_WORKER_KEY: randomBytes(32).toString('hex'), NYXD_SERVER: `http://127.0.0.1:${port}` }
// The server first, as in the app: it marks a library that begins (page_settings.rs) before the engine makes one.
const server = spawn(serve, ['--port', port, '--worker', enginePort, '--data', join(run, 'data'), '--code', repo, '--styles', join(run, 'styles')], { stdio: 'inherit', env })
const engine = spawn(python, ['-B', '-m', 'nyxdiffusion', enginePort, join(run, 'data'), join(run, 'styles'), models], { cwd: repo, stdio: 'inherit', env })
const stop = (code) => {
  engine.kill()
  server.kill()
  process.exit(code ?? 0)
}
engine.on('exit', stop)
server.on('exit', stop)
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => stop(0))
