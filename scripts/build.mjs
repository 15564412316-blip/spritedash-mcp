import {copyFile, mkdir, readdir} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import path from 'node:path';

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('..', import.meta.url));
const example = path.join(root, 'examples', 'arena-survivor-phaser');
const vendor = path.join(example, 'vendor');
await mkdir(vendor, {recursive: true});
await copyFile(require.resolve('phaser/dist/phaser.min.js'), path.join(vendor, 'phaser.min.js'));

async function check(directory) {
  for (const entry of await readdir(directory, {withFileTypes: true})) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory() && entry.name !== 'vendor') await check(file);
    if (entry.isFile() && entry.name.endsWith('.mjs')) {
      const task = spawnSync(process.execPath, ['--check', file], {stdio: 'inherit'});
      if (task.error) throw task.error;
      if (task.status !== 0) process.exit(task.status ?? 1);
    }
  }
}
for (const location of ['src','bin','scripts','test','examples']) await check(path.join(root, location));
console.log('Node syntax checked. Offline Phaser vendor asset is ready.');
