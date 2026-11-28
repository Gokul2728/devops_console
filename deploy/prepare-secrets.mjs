import { randomBytes } from 'node:crypto';
import { lstat, mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const directory = resolve(process.cwd(), '.opsdeck-secrets');
await mkdir(directory, { mode:0o700, recursive:true });
const info = await lstat(directory);
if (!info.isDirectory() || (info.mode & 0o077) !== 0 ||
    (process.getuid && info.uid !== process.getuid())) {
  throw new Error('Use an owner-only .opsdeck-secrets directory.');
}

async function create(name, value) {
  const path = resolve(directory, name);
  try {
    // The parent directory protects the host files. Both container UIDs can read the mounted secret.
    await writeFile(path, value + '\n', { flag:'wx', mode:0o444 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    if (!(await lstat(path)).isFile()) throw new Error('Expected a regular secret file for ' + name + '.');
  }
}

for (const name of ['postgres-admin', 'postgres-migrator', 'postgres-runtime']) {
  await create(name, randomBytes(32).toString('base64url'));
}
await create('connection-keys.json', JSON.stringify({
  active:'key-1', keys:{'key-1':randomBytes(32).toString('base64')}
}));
process.stdout.write('Generated missing staging secrets. Existing values were kept.\n');
