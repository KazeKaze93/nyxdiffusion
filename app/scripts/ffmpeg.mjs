// Puts ffmpeg into app/ffmpeg for the installer: the build app/ffmpeg.json pins for the system
// this runs on, its checksum checked. Only what ffmpeg needs is kept: bin/ffmpeg(.exe), its
// shared libraries (beside it on Windows, in lib/ on Linux) and LICENSE.txt; not ffplay,
// ffprobe, the headers or the docs. Run before every build and every debug window
// (tauri.conf.json); kept when it is there already at that version.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const app = dirname(dirname(fileURLToPath(import.meta.url)));
const pins = JSON.parse(readFileSync(join(app, 'ffmpeg.json'), 'utf8'));
const pin = { version: pins.version, ...pins.platforms[process.platform] };
if (!pin.url) {
  console.error(`ffmpeg: app/ffmpeg.json has no ffmpeg for ${process.platform}`);
  process.exit(1);
}
const folder = join(app, 'ffmpeg');
const exe = join(folder, pin.file);

const version = () => {
  try {
    return execFileSync(exe, ['-hide_banner', '-version'], { encoding: 'utf8' }).split('\n')[0].trim();
  } catch {
    return '';
  }
};
// The build writes its date after the version: `ffmpeg version n9.1-7-gb19b76de55-20261130 …`.
const pinned = (line) => line.startsWith(`ffmpeg version ${pin.version}-`) || line.startsWith(`ffmpeg version ${pin.version} `);
if (existsSync(exe) && pinned(version())) {
  console.log(`ffmpeg: ${pin.version} already in ${folder}`);
  process.exit(0);
}
rmSync(folder, { recursive: true, force: true });
const unpacked = `${folder}.unpacked`;
rmSync(unpacked, { recursive: true, force: true });
mkdirSync(unpacked, { recursive: true });
console.log(`ffmpeg: fetching ${pin.url}`);
const answer = await fetch(pin.url);
if (!answer.ok) {
  console.error(`ffmpeg: ${pin.url} answered ${answer.status}`);
  process.exit(1);
}
const bytes = Buffer.from(await answer.arrayBuffer());
const sum = createHash('sha256').update(bytes).digest('hex');
if (sum !== pin.sha256) {
  console.error(`ffmpeg: the download's sha256 is ${sum}, app/ffmpeg.json says ${pin.sha256}`);
  process.exit(1);
}
const archive = join(unpacked, pin.url.endsWith('.zip') ? 'ffmpeg.zip' : 'ffmpeg.tar.xz');
writeFileSync(archive, bytes);
// Windows' own tar reads zip files (a Git for Windows tar earlier on PATH does not).
const tar = process.platform === 'win32' && process.env.SystemRoot ? join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar';
execFileSync(tar, ['-xf', archive], { cwd: unpacked });
rmSync(archive);
const [top] = readdirSync(unpacked);
const source = join(unpacked, top);
mkdirSync(join(folder, 'bin'), { recursive: true });
for (const name of readdirSync(join(source, 'bin'))) {
  if (name === pin.file.split('/')[1] || name.endsWith('.dll')) renameSync(join(source, 'bin', name), join(folder, 'bin', name));
}
// Of the three names of each library (libavutil.so, .so.61, .so.61.2.100) the one ffmpeg asks for.
const shared = existsSync(join(source, 'lib')) ? readdirSync(join(source, 'lib')).filter((name) => /\.so\.\d+$/.test(name)) : [];
if (shared.length) mkdirSync(join(folder, 'lib'), { recursive: true });
for (const name of shared) copyFileSync(join(source, 'lib', name), join(folder, 'lib', name));
renameSync(join(source, 'LICENSE.txt'), join(folder, 'LICENSE.txt'));
rmSync(unpacked, { recursive: true, force: true });
if (!pinned(version())) {
  console.error(`ffmpeg: the unpacked ffmpeg says "${version()}", not ${pin.version}`);
  process.exit(1);
}
console.log(`ffmpeg: ${version()} in ${folder}`);
