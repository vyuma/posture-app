import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { exportAnalysis } from './export-analysis.mjs';

test('the CLI reports a missing token when launched directly', () => {
  const script = fileURLToPath(new URL('./export-analysis.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [script], {
    encoding: 'utf8', env: { ...process.env, PIIIN_EXPORT_TOKEN: '' },
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Set PIIIN_EXPORT_TOKEN/);
});

function fixture(t, query = {}, pages = []) {
  const dir = mkdtempSync(join(tmpdir(), 'piiin-export-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const output = join(dir, 'analysis=result');
  const run = async (...args) => {
    let requests = 0;
    const fetcher = async (url, options) => {
      const next = pages[requests++];
      assert.ok(next, 'Unexpected export request');
      assert.equal(url.pathname, '/api/operator/export');
      assert.equal(new Headers(options.headers).get('Authorization'), 'Bearer fixture');
      assert.equal(url.searchParams.get('cursor'), String(next.cursor));
      assert.equal(url.searchParams.has('output'), false);
      for (const [name, value] of Object.entries(query)) assert.equal(url.searchParams.get(name), value, name);
      return new Response(next.body, { status: next.status ?? 200, headers: next.headers });
    };
    try {
      await exportAnalysis(['output=' + output, ...args], { token: 'fixture', origin: 'https://export.invalid', fetcher });
    } finally {
      assert.equal(requests, pages.length, 'Unexpected number of requests');
    }
  };
  return { run, output };
}

test('CSV pages preserve quoted CRLF and skip a final header-only page', async t => {
  const header = 'analysisId,measurementId';
  const first = '"first","one"', second = '"second","line1\r\nline2"';
  const { run, output } = fixture(t, { format: 'csv', version: '1' }, [
    { cursor: 0, body: header + '\r\n' + first, headers: { 'X-Next-Cursor': '250' } },
    { cursor: 250, body: header + '\r\n' + second, headers: { 'X-Next-Cursor': '500' } },
    { cursor: 500, body: header },
  ]);
  await run('format=csv');
  assert.equal(readFileSync(output, 'utf8'), [header, first, second].join('\r\n'));
});

test('v2 profile CSV forwards filters verbatim and keeps the header for an empty export', async t => {
  const query = { view: 'profiles', version: '2', format: 'csv', user: 'a+=b&c', from: '2026-01-01T09:00:00+09:00' };
  const { run, output } = fixture(t, query, [{ cursor: 0, body: 'exportVersion,analysisId' }]);
  await run(...Object.entries(query).map(([key, value]) => key + '=' + value));
  assert.equal(readFileSync(output, 'utf8'), 'exportVersion,analysisId');
});

test('default profile JSON paginates, is private, and refuses to overwrite', async t => {
  const { run, output } = fixture(t, { view: 'profiles', version: '1' }, [
    { cursor: 0, body: JSON.stringify({ records: [{ ageYears: 30 }], nextCursor: 250 }) },
    { cursor: 250, body: JSON.stringify({ records: [{ ageYears: 40 }], nextCursor: null }) },
  ]);
  await run('view=profiles');
  const contents = readFileSync(output, 'utf8');
  assert.deepEqual(JSON.parse(contents).records, [{ ageYears: 30 }, { ageYears: 40 }]);
  if (process.platform !== 'win32') assert.equal(statSync(output).mode & 0o777, 0o600);
  await assert.rejects(run('view=profiles'), { code: 'EEXIST' });
  assert.equal(readFileSync(output, 'utf8'), contents);
});

test('unknown options and unsupported profile filters stop before requesting data', async t => {
  const { run, output } = fixture(t);
  await assert.rejects(run('fom=2026-01-01'), /fom/);
  await assert.rejects(run('version=3'), /version/);
  await assert.rejects(run('view=profiles', 'format=csv'), /Version 1 profile/);
  await assert.rejects(run('view=profiles', 'platform=web'), /platform/);
  assert.equal(existsSync(output), false);
});

test('a failed second page leaves no partial export file', async t => {
  const { run, output } = fixture(t, {}, [
    { cursor: 0, body: 'a,b\r\n1,2', headers: { 'X-Next-Cursor': '250' } },
    { cursor: 250, body: 'Unavailable', status: 503 },
  ]);
  await assert.rejects(run('format=csv'), /503/);
  assert.equal(existsSync(output), false);
});
