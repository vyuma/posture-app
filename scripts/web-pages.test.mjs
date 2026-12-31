// Run after `bun run build:web`; inspects the files that will actually be deployed.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { test } from 'node:test';

const root = '.cloudflare/output/v0/workers/default/assets/';
const read = name => readFileSync(root + name, 'utf8');
const sitemap = [...read('sitemap.xml').matchAll(/<loc>https:\/\/www\.piiin\.app(\/[^<]*)<\/loc>/g)].map(match => match[1]);
const file = path => path === '/' ? 'index.html' : `${path.slice(1)}.html`;

test('each sitemap page has unique metadata, its own canonical and readable content', () => {
  assert.ok(sitemap.includes('/') && sitemap.includes('/guide/nekoze'));
  const titles = new Set(), descriptions = new Set();
  for (const path of sitemap) {
    const html = read(file(path));
    assert.equal(html.match(/<title>/g).length, 1, path);
    titles.add(html.match(/<title>(.*?)<\/title>/)[1]);
    descriptions.add(html.match(/<meta name="description" content="([^"]+)"/)[1]);
    assert.equal(html.match(/<link rel="canonical" href="([^"]+)"/)[1], `https://www.piiin.app${path}`);
    assert.equal(html.match(/<h1[\s>]/g).length, 1, path);
    assert.ok(html.slice(html.indexOf('<body')).replace(/<[^>]+>/g, '').length > 800, `${path} needs prerendered text`);
    assert.doesNotMatch(html, /content="noindex/);
    for (const [, data] of html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)) assert.equal(JSON.parse(data)['@context'], 'https://schema.org');
    for (const [, asset] of html.matchAll(/(?:src|href)="(\/(?:assets|lp|figma|characters)\/[^"]+)"/g)) assert.ok(existsSync(root + decodeURI(asset.slice(1))), `${path} references ${asset}`);
  }
  assert.equal(titles.size, sitemap.length);
  assert.equal(descriptions.size, sitemap.length);
});
test('application screens stay empty shells that search engines skip', () => {
  for (const name of ['app', 'login', 'signup', 'forgot-password', 'reset-password', 'account/native', 'dev/login', 'dev/model', 'dev/anago']) {
    const html = read(`${name}.html`);
    assert.match(html, /<meta name="robots" content="noindex" \/>/, name);
    assert.match(html, /<div id="root"><\/div>/, name);
  }
  assert.match(read('404.html'), /noindex/);
});
test('the social card matches its declared size', () => {
  const image = readFileSync(`${root}ogp.png`);
  assert.deepEqual([image.readUInt32BE(16), image.readUInt32BE(20)], [1200, 630]);
});
test('every character on a public page is in the common font file', () => {
  assert.ok(statSync(`${root}fonts/NotoSansJP-common.woff2`).size < 600_000);
  const range = readFileSync('src/features/landing/landing-fonts.css', 'utf8').split('@font-face').filter(face => !face.includes('-rest.')).join('');
  const covered = [...range.matchAll(/U\+([0-9A-F]+)(?:-([0-9A-F]+))?/g)].map(([, a, b]) => [parseInt(a, 16), parseInt(b ?? a, 16)]);
  const text = sitemap.map(path => read(file(path)).replace(/^[\s\S]*<body/, '').replace(/<[^>]+>/g, '')).join('');
  const missing = [...new Set(text)].filter(c => c.trim() && !covered.some(([a, b]) => c.codePointAt(0) >= a && c.codePointAt(0) <= b));
  assert.deepEqual(missing, [], 'Run scripts/build-fonts.py');
});
