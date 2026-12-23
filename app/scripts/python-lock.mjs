// Makes the locks of the own Python from app/python/requirements.in: every package at one
// version, with hashes, for Python 3.12.
//
// - python.lock, Windows x64: from the Python whose versions the engine was tested on (so a
//   seed gives the same pixels). Run by hand after a change of the requirements or the core:
//     node scripts/python-lock.mjs <python.exe of a tested ComfyUI venv>
// - python-linux.lock, Linux x64 (glibc): at the versions of python.lock, so both systems run
//   the same packages. Made after python.lock each time; alone, without a Python named:
//     node scripts/python-lock.mjs
// - python-cpu.lock and python-cpu-linux.lock: the same at the same versions with torch for the
//   processor alone (and onnxruntime in place of onnxruntime-gpu). Made each time too.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const app = dirname(dirname(fileURLToPath(import.meta.url)));
const uv = join(app, 'uv', process.platform === 'win32' ? 'uv.exe' : 'uv');
const tested = process.argv[2];
const scratch = mkdtempSync(join(tmpdir(), 'nyxd-lock-'));

/** The requirements, or the versions of a lock, with torch for the processor in place of CUDA's. */
const forProcessor = (text) => text.replace(/\/whl\/cu\d+/g, '/whl/cpu').replace(/\+cu\d+/g, '+cpu').replace(/^onnxruntime-gpu\b/gm, 'onnxruntime');

/** A lock of the requirements for one system, its versions held by the constraints file. */
const compile = (constraints, platform, file, requirements = join(app, 'python', 'requirements.in')) => {
  execFileSync(
    uv,
    [
      'pip', 'compile', requirements,
      '--constraint', constraints,
      '--python-version', '3.12',
      '--python-platform', platform,
      '--index-strategy', 'unsafe-best-match',
      '--emit-index-url', '--generate-hashes', '--no-annotate', '--no-header',
      '--output-file', join(app, 'python', file),
    ],
    { stdio: 'inherit', env: { ...process.env, UV_CACHE_DIR: join(scratch, 'cache') } },
  );
  console.log(`python-lock: app/python/${file} written`);
};

try {
  if (tested) {
    // Its versions are a ceiling and a floor at once: kept where the requirements allow them.
    const frozen = execFileSync(uv, ['pip', 'freeze', '--python', tested], { encoding: 'utf8' })
      .split(/\r?\n/)
      .filter((line) => line.includes('==') && !/^comfyui[-_]/i.test(line))
      .join('\n');
    const constraints = join(scratch, 'tested.txt');
    writeFileSync(constraints, frozen + '\n');
    compile(constraints, 'x86_64-pc-windows-msvc', 'python.lock');
  }
  // The versions of python.lock, without their hashes (those are of the Windows files).
  const pinned = readFileSync(join(app, 'python', 'python.lock'), 'utf8')
    .split(/\r?\n/)
    .map((line) => line.replace(/\s*\\$/, '').trim())
    .filter((line) => /^[A-Za-z0-9._-]+==\S+$/.test(line))
    .join('\n');
  const windows = join(scratch, 'windows.txt');
  writeFileSync(windows, pinned + '\n');
  compile(windows, 'x86_64-unknown-linux-gnu', 'python-linux.lock');
  const processor = join(scratch, 'processor.txt');
  const requirements = join(scratch, 'requirements.in');
  writeFileSync(processor, forProcessor(pinned) + '\n');
  writeFileSync(requirements, forProcessor(readFileSync(join(app, 'python', 'requirements.in'), 'utf8')));
  compile(processor, 'x86_64-pc-windows-msvc', 'python-cpu.lock', requirements);
  compile(processor, 'x86_64-unknown-linux-gnu', 'python-cpu-linux.lock', requirements);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
