import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deletePreview } from './delete-preview.mjs';

const settings = (status, calls = []) => ({ account: 'a'.repeat(32), token: 'test', log: () => {}, calls, fetcher: async (url, { method }) => { calls.push(`${method} ${new URL(url).pathname.split('/').slice(5).join('/')}`); return new Response('', { status }); } });

test('deletes only the selected preview', async () => {
  const options = settings(200);
  await deletePreview('64', options);
  assert.deepEqual(options.calls, ['DELETE workers/scripts/piiin-pr-64', 'DELETE r2/buckets/piiin-pr-64-telemetry']);
});
test('is safe to repeat and reports real failures', async () => {
  await deletePreview(64, settings(404));
  await assert.rejects(deletePreview(64, settings(403)), /403/);
});
test('rejects anything except a pull request number', async () => {
  for (const value of ['', '0', 'staging', '64/../piiin', undefined]) {
    const options = settings(200);
    await assert.rejects(deletePreview(value, options), /pull request number/);
    assert.equal(options.calls.length, 0);
  }
});
