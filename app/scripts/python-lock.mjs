// Makes app/python/python.lock from app/python/requirements.in: every package of the own
// Python at one version, with hashes, for Windows x64 and Python 3.12. Run it by hand after a
// change of the requirements or of the core, with the Python whose versions the engine was
// tested on (so a seed gives the same pixels):
//   node scripts/python-lock.mjs <python.exe of a tested ComfyUI venv>
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const app = dirname(dirname(fileURLToPath(import.meta.url)));
const uv = join(app, 'uv', 'uv.exe');
const tested = process.argv[2];
if (!tested) {
  console.error('python-lock: name the python.exe whose package versions to keep');
  process.exit(1);
}
const scratch = mkdtempSync(join(tmpdir(), 'nyxd-lock-'));
try {
  // Its versions are a ceiling and a floor at once: kept where the requirements allow them.
  const frozen = execFileSync(uv, ['pip', 'freeze', '--python', tested], { encoding: 'utf8' })
    .split(/\r?\n/)
    .filter((line) => line.includes('==') && !/^comfyui[-_]/i.test(line))
    .join('\n');
  const constraints = join(scratch, 'tested.txt');
  writeFileSync(constraints, frozen + '\n');
  execFileSync(
    uv,
    [
      'pip', 'compile', join(app, 'python', 'requirements.in'),
      '--constraint', constraints,
      '--python-version', '3.12',
      '--python-platform', 'x86_64-pc-windows-msvc',
      '--index-strategy', 'unsafe-best-match',
      '--emit-index-url', '--generate-hashes', '--no-annotate', '--no-header',
      '--output-file', join(app, 'python', 'python.lock'),
    ],
    { stdio: 'inherit', env: { ...process.env, UV_CACHE_DIR: join(scratch, 'cache') } },
  );
  console.log('python-lock: app/python/python.lock written');
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
