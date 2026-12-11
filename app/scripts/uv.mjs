// Puts uv (uv.exe on Windows) into app/uv for the installer: the release app/uv.json pins for
// the system this runs on, its checksum checked. Run before every build and every debug window (tauri.conf.json); kept when it is
// there already at that version.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const app = dirname(dirname(fileURLToPath(import.meta.url)));
const pins = JSON.parse(readFileSync(join(app, 'uv.json'), 'utf8'));
const pin = { version: pins.version, ...pins.platforms[process.platform] };
if (!pin.url) {
  console.error(`uv: app/uv.json has no uv for ${process.platform}`);
  process.exit(1);
}
const folder = join(app, 'uv');
const exe = join(folder, pin.file);

const version = () => {
  try {
    return execFileSync(exe, ['--version'], { encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
};
if (existsSync(exe) && version().startsWith(`uv ${pin.version} `)) {
  console.log(`uv: ${pin.version} already in ${folder}`);
  process.exit(0);
}
rmSync(folder, { recursive: true, force: true });
mkdirSync(folder, { recursive: true });
console.log(`uv: fetching ${pin.url}`);
const answer = await fetch(pin.url);
if (!answer.ok) {
  console.error(`uv: ${pin.url} answered ${answer.status}`);
  process.exit(1);
}
const bytes = Buffer.from(await answer.arrayBuffer());
const sum = createHash('sha256').update(bytes).digest('hex');
if (sum !== pin.sha256) {
  console.error(`uv: the download's sha256 is ${sum}, app/uv.json says ${pin.sha256}`);
  process.exit(1);
}
const archive = join(folder, pin.url.endsWith('.zip') ? 'uv.zip' : 'uv.tar.gz');
writeFileSync(archive, bytes);
if (process.platform === 'win32') {
  // Windows' own tar reads zip files (a Git for Windows tar earlier on PATH does not).
  const tar = process.env.SystemRoot ? join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar';
  execFileSync(tar, ['-xf', 'uv.zip', 'uv.exe'], { cwd: folder });
} else {
  // The tarball holds uv-<target>/uv and uvx: only uv, without its folder.
  execFileSync('tar', ['-xzf', 'uv.tar.gz', '--strip-components=1', '--wildcards', '*/uv'], { cwd: folder });
  chmodSync(exe, 0o755);
}
rmSync(archive);
console.log(`uv: ${version()} in ${folder}`);
