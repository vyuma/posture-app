import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Plugin, Rollup } from 'vite';

type Prerenderer = typeof import('./web/prerender');
const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

async function loadPrerenderer(): Promise<Prerenderer> {
  const outfile = resolve('node_modules/.cache/piiin-prerender/entry.mjs');
  await mkdir(resolve(outfile, '..'), { recursive: true });
  await build({
    entryPoints: ['web/prerender.tsx'], outfile, bundle: true, packages: 'external', platform: 'node', format: 'esm', jsx: 'automatic', logLevel: 'warning',
    loader: { '.css': 'empty' },
    define: { 'import.meta.env': JSON.stringify({ DEV: false, PROD: true, VITE_PLATFORM: 'web' }), 'process.env.NODE_ENV': '"production"' },
    // Animation players touch the DOM on import and only run in effects.
    plugins: [{ name: 'browser-only', setup(context) {
      context.onResolve({ filter: /^(lottie-web|canvas-confetti)(\/|$)/ }, args => ({ path: args.path, namespace: 'browser-only' }));
      context.onLoad({ filter: /.*/, namespace: 'browser-only' }, () => ({ contents: 'export default {}' }));
    } }, { name: 'raw-text', setup(context) {
      context.onResolve({ filter: /\?raw$/ }, args => ({ path: resolve(args.resolveDir, args.path.slice(0, -4)), namespace: 'raw-text' }));
      context.onLoad({ filter: /.*/, namespace: 'raw-text' }, args => ({ contents: readFileSync(args.path, 'utf8'), loader: 'text' }));
    } }],
  });
  return import(`${pathToFileURL(outfile).href}?${Date.now()}`);
}

/** The lazy route's own files, so prerendered HTML is styled before JavaScript runs. */
function routeFiles(bundle: Rollup.OutputBundle, source: string) {
  const entry = Object.values(bundle).find((item): item is Rollup.OutputChunk => item.type === 'chunk' && item.moduleIds.some(id => id.endsWith(source)) && !item.isEntry);
  const css = new Set<string>(), js = new Set<string>();
  const visit = (chunk: Rollup.OutputChunk) => {
    if (js.has(chunk.fileName)) return;
    js.add(chunk.fileName);
    for (const name of chunk.imports) { const next = bundle[name]; if (next?.type === 'chunk') visit(next); }
    // Dependencies first, matching the order Vite applies them at runtime.
    chunk.viteMetadata?.importedCss.forEach(name => css.add(name));
  };
  if (!entry) throw new Error(`No client chunk contains ${source}`);
  visit(entry);
  return { css: [...css], js: [...js] };
}

/** Give each public address its own HTML, metadata and status instead of one shared shell. */
export function webPages(): Plugin {
  return { name: 'web-pages', enforce: 'post', async generateBundle(_, bundle) {
    const shell = bundle['web.html'];
    if (shell?.type !== 'asset') return;
    delete bundle['web.html'];
    const template = String(shell.source);
    const { WEB_PAGES, SITE_ORIGIN, structuredData, render, llmsText } = await loadPrerenderer();
    const emit = (fileName: string, source: string | Uint8Array) => this.emitFile({ type: 'asset', fileName, source });

    for (const page of WEB_PAGES) {
      const url = SITE_ORIGIN + page.path, title = escape(page.title), description = escape(page.description);
      const head = [`<title>${title}</title>`];
      let html = template;
      if (page.prerender) {
        const data = structuredData(page.path);
        head.push(
          `<meta name="description" content="${description}" />`,
          `<meta name="robots" content="index, follow, max-image-preview:large" />`,
          `<link rel="canonical" href="${url}" />`,
          `<meta property="og:type" content="${page.path.startsWith('/guide/') ? 'article' : 'website'}" />`,
          `<meta property="og:site_name" content="PiiiN" />`,
          `<meta property="og:locale" content="ja_JP" />`,
          `<meta property="og:title" content="${title}" />`,
          `<meta property="og:description" content="${description}" />`,
          `<meta property="og:url" content="${url}" />`,
          `<meta property="og:image" content="${SITE_ORIGIN}/ogp.png" />`,
          `<meta property="og:image:width" content="1200" />`,
          `<meta property="og:image:height" content="630" />`,
          `<meta property="og:image:alt" content="姿勢改善にワクワクを PiiiN（ピーン）無料の姿勢改善アプリ" />`,
          `<meta name="twitter:card" content="summary_large_image" />`,
        );
        if (data) head.push(`<script type="application/ld+json">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>`);
        const route = page.path === '/' ? 'src/features/landing/LandingPage.tsx' : page.path.startsWith('/guide/') ? 'src/features/guide/GuidePage.tsx' : null;
        if (route) {
          const files = routeFiles(bundle, route);
          const present = (name: string) => template.includes(`/${name}"`);
          head.push(...files.css.filter(name => !present(name)).map(name => `<link rel="stylesheet" crossorigin href="/${name}">`),
            ...files.js.filter(name => !present(name)).map(name => `<link rel="modulepreload" crossorigin href="/${name}">`));
        }
        html = html.replace('<div id="root"></div>', () => `<div id="root">${render(page.path)}</div>`);
        if (page.documentClass) html = html.replace('<html lang="ja">', `<html lang="ja" class="${page.documentClass}">`).replace('<body>', `<body class="${page.documentClass}">`);
      } else head.push('<meta name="robots" content="noindex" />');
      const [title0, ...rest] = head;
      html = html.replace(/<title>.*?<\/title>/, () => title0).replace('</head>', () => `  ${rest.join('\n    ')}\n  </head>`);
      emit(page.path === '/' ? 'index.html' : `${page.path.slice(1)}.html`, html);
    }

    emit('404.html', readFileSync('web/404.html', 'utf8'));
    emit('ogp.png', readFileSync('web/ogp.png'));
    emit('robots.txt', `User-agent: *\nAllow: /\nDisallow: /api/\n\nSitemap: ${SITE_ORIGIN}/sitemap.xml\n`);
    emit('sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${WEB_PAGES.filter(page => page.prerender)
      .map(page => `  <url><loc>${SITE_ORIGIN}${page.path}</loc>${page.updated ? `<lastmod>${page.updated}</lastmod>` : ''}</url>`).join('\n')}\n</urlset>\n`);
    emit('llms.txt', llmsText());
    emit('_headers', readFileSync('web/_headers', 'utf8'));
  } };
}
