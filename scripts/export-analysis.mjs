import { writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';

const options = z.strictObject({
  output: z.string().min(1),
  from: z.string().min(1).optional(),
  to: z.string().min(1).optional(),
  user: z.string().min(1).optional(),
  platform: z.enum(['web', 'macos', 'windows']).optional(),
  version: z.enum(['1', '2']).default('1'),
  view: z.enum(['summaries', 'profiles', 'series']).default('summaries'),
  format: z.enum(['json', 'csv']).default('json'),
});

function readOptions(argv) {
  const entries = argv.map(arg => {
    const separator = arg.indexOf('=');
    if (separator < 1) throw new Error('Pass export options as key=value.');
    return [arg.slice(0, separator), arg.slice(separator + 1)];
  });
  const parsed = options.parse(Object.fromEntries(entries));
  if (parsed.view === 'profiles') {
    if (parsed.version === '1' && parsed.format === 'csv') throw new Error('Version 1 profile history uses JSON.');
    if (parsed.platform) throw new Error('The platform filter applies to measurements only.');
  }
  return parsed;
}

// Only the server's column header is unquoted. Later CRLFs may be inside quoted fields.
function appendCsvPage(parts, text) {
  if (!parts.length) {
    parts.push(text);
    return;
  }
  const headerEnd = text.indexOf('\r\n');
  if (headerEnd >= 0 && headerEnd + 2 < text.length) parts.push(text.slice(headerEnd + 2));
}

export async function exportAnalysis(argv, { token, origin = 'https://www.piiin.app', fetcher = fetch }) {
  if (!token) throw new Error('Set PIIIN_EXPORT_TOKEN to export analysis data.');
  const { output, ...filters } = readOptions(argv);
  const url = new URL('/api/operator/export', origin);
  url.search = new URLSearchParams(filters).toString();
  const csv = filters.format === 'csv';
  const parts = [], records = [];
  let cursor = 0;

  do {
    url.searchParams.set('cursor', String(cursor));
    const response = await fetcher(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`Export failed (${response.status}); no output file written.`);
    if (csv) {
      appendCsvPage(parts, await response.text());
      cursor = Number(response.headers.get('X-Next-Cursor') ?? 0);
    } else {
      const page = await response.json();
      records.push(...page.records);
      cursor = page.nextCursor ?? 0;
    }
  } while (cursor);

  const contents = csv ? parts.join('\r\n') : JSON.stringify({ exportedAt: new Date().toISOString(), records }, null, 2);
  await writeFile(output, contents, { mode: 0o600, flag: 'wx' });
  return output;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const output = await exportAnalysis(process.argv.slice(2), { token: process.env.PIIIN_EXPORT_TOKEN, origin: process.env.PIIIN_API_ORIGIN });
  console.log(`Saved analysis export to ${output}. Keep it outside public repositories.`);
}
