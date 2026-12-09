// Makes the copy of ComfyUI's core the app ships: Engine/comfyui at the version app/core.json
// names (cloned when missing), copied without its .git into app/core for the installer.
// Run before every build (tauri.conf.json, beforeBuildCommand); a debug build uses
// Engine/comfyui itself.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const app = dirname(dirname(fileURLToPath(import.meta.url)));
const repo = dirname(app);
const pin = JSON.parse(readFileSync(join(app, 'core.json'), 'utf8'));
const source = join(repo, 'Engine', 'comfyui');
const target = join(app, 'core');

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
if (!existsSync(join(source, 'nodes.py'))) {
  console.log(`core: cloning ${pin.repository} ${pin.tag} into ${source}`);
  git('clone', '--quiet', '--depth', '1', '--branch', pin.tag, pin.repository, source);
}
const head = git('-C', source, 'rev-parse', 'HEAD');
if (head !== pin.commit) {
  console.error(`core: ${source} is at ${head}, app/core.json pins ${pin.commit}. Check out ${pin.tag} there.`);
  process.exit(1);
}
const changed = git('-C', source, 'status', '--porcelain', '--untracked-files=no');
if (changed) {
  console.error(`core: ${source} has changes of its own; the app ships the core as it was released:\n${changed}`);
  process.exit(1);
}
rmSync(target, { recursive: true, force: true });
const skipped = [`${sep}.git`, `${sep}__pycache__`, `${sep}.github`, `${sep}tests${sep}`, `${sep}tests-unit`];
cpSync(source, target, {
  recursive: true,
  filter: (path) => !skipped.some((part) => (path + sep).includes(part.endsWith(sep) ? part : part + sep)),
});
console.log(`core: ${pin.tag} (${pin.commit.slice(0, 9)}) copied to ${target}`);
