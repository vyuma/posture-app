import { readFile, writeFile } from 'node:fs/promises';
import semver from 'semver';

const tag = process.env.RELEASE_TAG ?? process.argv[2];
const version = semver.valid(tag);
// Do not silently normalize whitespace, a second v, or build metadata.
if (!version || tag !== `v${version}` || semver.prerelease(version)) {
  throw new Error('A stable vMAJOR.MINOR.PATCH release tag is required.');
}

function checkVersion(path, current) {
  if (!semver.valid(current) || semver.lt(version, current)) {
    throw new Error(`${tag} cannot replace ${path} version ${current}.`);
  }
}

// Check every channel before changing any of the shared manifests.
const changes = new Map();
for (const path of ['package.json', 'src-tauri/tauri.conf.json', 'src-tauri/tauri.appstore.conf.json']) {
  const data = JSON.parse(await readFile(path, 'utf8'));
  checkVersion(path, data.version);
  data.version = version;
  if (path.includes('appstore')) {
    const build = Number(process.env.GITHUB_RUN_NUMBER ?? 0) + Number(data.bundle.macOS.bundleVersion) + 1;
    if (!Number.isSafeInteger(build) || build <= 0) throw new Error('Invalid macOS build number.');
    data.bundle.macOS.bundleVersion = String(build);
  }
  changes.set(path, JSON.stringify(data, null, 2) + '\n');
}
const cargoPath = 'src-tauri/Cargo.toml';
const cargo = await readFile(cargoPath, 'utf8');
const packageVersion = /^(\[package\][^[]*?\nversion\s*=\s*)"([^"]+)"/m;
const current = cargo.match(packageVersion);
if (!current) throw new Error('Missing Cargo package version.');
checkVersion(cargoPath, current[2]);
changes.set(cargoPath, cargo.replace(packageVersion, `$1"${version}"`));

for (const [path, content] of changes) await writeFile(path, content);
console.log(`Release version ${version}; identifiers and update keys unchanged.`);
