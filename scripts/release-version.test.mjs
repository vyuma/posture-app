import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./release-version.mjs', import.meta.url));
const configs = ['package.json', 'src-tauri/tauri.conf.json', 'src-tauri/tauri.appstore.conf.json'];

async function fixture(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'piiin-release-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, 'src-tauri'));
  for (const file of configs) {
    const config = file.includes('appstore')
      ? { version: '1.9.0', bundle: { macOS: { bundleVersion: '7' } } }
      : { version: '0.1.9' };
    await writeFile(join(cwd, file), JSON.stringify(config));
  }
  await writeFile(join(cwd, 'src-tauri/Cargo.toml'), '[package]\nname = "fixture"\nversion = "0.1.9"\n');
  const read = path => readFile(join(cwd, path), 'utf8');
  const run = tag => spawnSync(process.execPath, [script], {
    cwd, encoding: 'utf8', env: { ...process.env, RELEASE_TAG: tag, GITHUB_RUN_NUMBER: '42' },
  });
  return { run, read };
}

test('release rejects invalid, non-stable and downgrade tags before editing any manifest', async t => {
  const {run, read} = await fixture(t);
  const files = [...configs, 'src-tauri/Cargo.toml'];
  const before = await Promise.all(files.map(read));
  for (const tag of ['v01.9.1', 'v1.09.1', 'v1.9.01', 'v1.9.1-rc.1', 'v1.9.1+build', 'v1.8.9', '1.10.0', 'vv1.10.0']) {
    const result = run(tag);
    assert.notEqual(result.status, 0, tag);
    assert.deepEqual(await Promise.all(files.map(read)), before, tag);
  }
});

test('release compares versions numerically and updates all channels together', async t => {
  const {run, read} = await fixture(t);
  const result = run('v1.10.0');
  assert.equal(result.status, 0, result.stderr);
  for (const file of configs) assert.equal(JSON.parse(await read(file)).version, '1.10.0');
  assert.equal(JSON.parse(await read(configs[2])).bundle.macOS.bundleVersion, '50');
  assert.match(await read('src-tauri/Cargo.toml'), /^version = "1\.10\.0"$/m);
});
