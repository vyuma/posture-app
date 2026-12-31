import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkDeployment } from './check-web-deployment.mjs';

function site({ failures = 0, origin = 'https://piiin-pr-1.example.workers.dev', noindex = true, missing = 404 } = {}) {
  let calls = 0;
  const html = (path, robots = '') => new Response(`<head><link rel="canonical" href="https://www.piiin.app${path}" />${robots}</head><div id="root"><h1>PiiiN</h1></div>`, { headers: { 'Content-Type': 'text/html', ...(noindex ? { 'X-Robots-Tag': 'noindex' } : {}) } });
  const fetcher = async address => {
    const path = address.slice(origin.length);
    if (calls++ < failures) return new Response('', { status: 404 });
    if (path === '/api/download-mac') return new Response(null, { status: 302, headers: { Location: 'https://github.com/vyuma/posture-app/releases/download/v1/PiiiN.dmg' } });
    if (path === '/api/me') return new Response('{}', { status: 503 });
    if (path === '/api/dev-session') return Response.json({ authenticated: false, configured: false });
    if (path === '/this-page-does-not-exist') return new Response('', { status: missing });
    const type = { '/robots.txt': 'text/plain', '/llms.txt': 'text/plain', '/sitemap.xml': 'application/xml', '/ogp.png': 'image/png' }[path];
    if (type) return new Response('', { headers: { 'Content-Type': type } });
    return html(path, '<meta name="robots" content="noindex" />');
  };
  return { origin, options: { fetcher, log: () => {}, delay: 0 } };
}
const run = ({ origin, options }, extra) => checkDeployment(origin, { ...options, ...extra });

test('waits while a new preview address is still propagating', () => run(site({ failures: 3 })));
test('a persistent failure still fails the deployment', () => assert.rejects(run(site({ failures: Infinity }), { attempts: 3 }), /got 404/));
test('duplicates must be hidden from search and the public site must not be', async () => {
  await assert.rejects(run(site({ noindex: false }), { attempts: 1 }), /must not be indexed/);
  await assert.rejects(run(site({ origin: 'https://www.piiin.app' }), { attempts: 1 }), /must be indexable/);
  await run(site({ origin: 'https://www.piiin.app', noindex: false }), { attempts: 1 });
});
test('unknown addresses must return 404', () => assert.rejects(run(site({ missing: 200 }), { attempts: 1 }), /expected 404/));
