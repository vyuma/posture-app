import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

// Check emitted browser code, including lazy chunks. The Cloudflare worker runs on the server.
const directory = process.argv[2];
const budget = 500_000;
const files = readdirSync(directory, { recursive: true }).filter(name => /\.m?js$/.test(name));
if (!files.length) throw new Error(`No JavaScript found in ${directory}`);
const chunks = files.map(name => ({ name, bytes: statSync(join(directory, name)).size }));
const oversized = chunks.filter(chunk => chunk.bytes > budget);
if (oversized.length) {
  throw new Error(`Client chunks over ${budget} bytes:\n` + oversized.map(({ name, bytes }) => `${name}: ${bytes}`).join('\n'));
}
console.log(`${chunks.length} client chunks checked, largest ${Math.max(...chunks.map(chunk => chunk.bytes))} bytes`);
