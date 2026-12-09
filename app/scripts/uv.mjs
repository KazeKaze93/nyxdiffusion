// Puts uv.exe into app/uv for the installer: the release app/uv.json pins, its checksum
// checked. Run before every build and every debug window (tauri.conf.json); kept when it is
// there already at that version.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const app = dirname(dirname(fileURLToPath(import.meta.url)));
const pin = JSON.parse(readFileSync(join(app, 'uv.json'), 'utf8'));
const folder = join(app, 'uv');
const exe = join(folder, 'uv.exe');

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
const zip = join(folder, 'uv.zip');
writeFileSync(zip, bytes);
// Windows' own tar reads zip files (a Git for Windows tar earlier on PATH does not).
const tar = process.env.SystemRoot ? join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar';
execFileSync(tar, ['-xf', 'uv.zip', 'uv.exe'], { cwd: folder });
rmSync(zip);
console.log(`uv: ${version()} in ${folder}`);
