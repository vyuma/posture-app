import { pathToFileURL } from 'node:url';

// Deliberately does not follow OAuth redirects or print URLs containing state/codes.
export async function checkDeployment(origin, { auth = false, apple = false, developer = false, fetcher = fetch, log = console.log, attempts = 12, delay = 5000 } = {}) {
  const url = new URL(origin);
  if (url.origin !== origin || !['https:', 'http:'].includes(url.protocol)) throw new Error('Pass an origin without a path or trailing slash.');
  const request = (path, options = {}) => fetcher(origin + path, { ...options, redirect: 'manual', signal: AbortSignal.timeout(15000) });
  const requireResult = (condition, message) => { if (!condition) throw new Error(message); };
  // A new address or version takes a moment to reach every Cloudflare location.
  // Only reading public pages is retried; a persistent failure still fails the job.
  let remaining = attempts - 1;
  const settled = async check => {
    for (;;) {
      try { return await check(); } catch (error) {
        if (remaining-- <= 0) throw error;
        log(`Waiting for the deployment: ${error.message}`);
        await new Promise(done => setTimeout(done, delay));
      }
    }
  };
  const page = async path => {
    const response = await request(path);
    requireResult(response.status === 200 && response.headers.get('Content-Type')?.includes('text/html'), `${path}: expected the HTML application, got ${response.status}`);
    const html = await response.text();
    requireResult(/<div[^>]+id=["']root["']/.test(html), `${path}: application root is missing`);
    return { html, response };
  };
  const duplicate = url.hostname.endsWith('.workers.dev');
  for (const path of ['/', '/guide/nekoze', '/guide/kids-nekoze', '/guide/posture-app', '/privacy', '/support']) {
    await settled(async () => {
      const { html, response } = await page(path);
      requireResult(html.includes(`<link rel="canonical" href="https://www.piiin.app${path}"`), `${path}: canonical address is missing`);
      requireResult(/<h1[\s>]/.test(html), `${path}: prerendered content is missing`);
      requireResult(!!response.headers.get('X-Robots-Tag')?.includes('noindex') === duplicate, `${path}: ${duplicate ? 'a duplicate address must not be indexed' : 'the public address must be indexable'}`);
    });
    log(`OK ${path}`);
  }
  for (const path of ['/app', '/login', '/signup', '/forgot-password', '/reset-password', '/dev/login', '/dev/model', '/account/native']) {
    await settled(async () => requireResult(/name="robots" content="noindex"/.test((await page(path)).html), `${path}: application screens must not be indexed`));
    log(`OK ${path}`);
  }
  for (const [path, type] of [['/robots.txt', 'text/plain'], ['/sitemap.xml', 'xml'], ['/llms.txt', 'text/plain'], ['/ogp.png', 'image/png']]) {
    await settled(async () => {
      const response = await request(path);
      requireResult(response.status === 200 && response.headers.get('Content-Type')?.includes(type), `${path}: expected ${type}, got ${response.status}`);
    });
    log(`OK ${path}`);
  }
  await settled(async () => {
    const { status } = await request('/this-page-does-not-exist');
    requireResult(status === 404, `Unknown address: expected 404, got ${status}`);
  });
  log('OK unknown addresses return 404');
  const download = await request('/api/download-mac');
  const location = download.headers.get('Location');
  requireResult(download.status === 302 && location?.startsWith('https://github.com/vyuma/posture-app/releases/download/'), `Mac download: expected the current release redirect, got ${download.status}`);
  log('OK Mac download redirect');
  const me = await request('/api/me');
  requireResult(me.status === (auth ? 200 : 503), `/api/me: expected ${auth ? 'configured authentication' : 'authentication not enabled'}, got ${me.status}`);
  if (auth) {
    const session = await me.json();
    requireResult(session.user === null && session.consent === null, 'Anonymous request unexpectedly received an identity.');
    for (const provider of apple ? ['google', 'apple'] : ['google']) {
      const response = await request('/api/auth/sign-in/social', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ provider, callbackURL: `${origin}/app`, disableRedirect: true }) });
      requireResult(response.status === 200, `${provider}: authorization start failed (${response.status})`);
      const body = await response.json();
      const redirect = new URL(body.url);
      requireResult(redirect.origin === (provider === 'google' ? 'https://accounts.google.com' : 'https://appleid.apple.com'), `${provider}: unexpected authorization destination`);
      requireResult(redirect.searchParams.get('redirect_uri') === `${origin}/api/auth/callback/${provider}`, `${provider}: callback origin mismatch`);
      requireResult(!!redirect.searchParams.get('client_id') && !!redirect.searchParams.get('state'), `${provider}: missing OAuth client/state`);
      log(`OK ${provider} authorization start and callback origin (provider login still requires a browser)`);
    }
  }
  const dev = await request('/api/dev-session');
  requireResult(dev.status === 200, `Developer session: unexpected status ${dev.status}`);
  const devSession = await dev.json();
  requireResult(devSession.authenticated === false && devSession.configured === developer, 'Developer login configuration does not match the deployment.');
  log('OK developer session configuration');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await checkDeployment(process.argv[2], { auth: process.env.PIIIN_AUTH_ENABLED === 'true', apple: process.env.PIIIN_APPLE_ENABLED === 'true', developer: process.env.PIIIN_DEVELOPER_ENABLED === 'true' });
  } catch (error) {
    // The body may contain a provider URL. Never print responses, cookies or credentials.
    console.error(error.message);
    process.exitCode = 1;
  }
}
