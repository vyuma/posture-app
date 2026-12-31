import { pathToFileURL } from 'node:url';

/** Delete one closed pull request's Worker (with its schedule) and its empty telemetry bucket. */
export async function deletePreview(number, { account, token, fetcher = fetch, log = console.log }) {
  // Production and staging names can never match this pattern.
  if (!/^[1-9]\d*$/.test(String(number))) throw new Error('Pass a pull request number.');
  if (!/^[a-f0-9]{32}$/i.test(account ?? '') || !token) throw new Error('Configure the cloudflare-preview environment.');
  const name = `piiin-pr-${number}`;
  for (const [label, path] of [['Worker', `workers/scripts/${name}?force=true`], ['Bucket', `r2/buckets/${name}-telemetry`]]) {
    const response = await fetcher(`https://api.cloudflare.com/client/v4/accounts/${account}/${path}`, {
      method: 'DELETE', headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30000),
    });
    if (!response.ok && response.status !== 404) throw new Error(`${label} for ${name}: deletion failed (${response.status})`);
    log(`${label} for ${name}: ${response.ok ? 'deleted' : 'already absent'}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await deletePreview(process.argv[2], { account: process.env.CLOUDFLARE_ACCOUNT_ID, token: process.env.CLOUDFLARE_API_TOKEN });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
