import { expect, test } from 'bun:test';
import { exportPKCS8, generateKeyPair, jwtVerify } from 'jose';
import { appleSecret } from '../server/auth';
import type { Env } from '../server/env';

test('Apple login and revocation use a one-hour client secret for the configured service', async () => {
  const keys = await generateKeyPair('ES256', { extractable: true });
  const pem = await exportPKCS8(keys.privateKey);
  const settings = { APPLE_TEAM_ID: 'local-team', APPLE_CLIENT_ID: 'test.service', APPLE_KEY_ID: 'test-key' };
  expect(await appleSecret(settings as Env)).toBeUndefined();
  const body = pem.split('\n').filter(line => !line.startsWith('-----')).join('');
  for (const key of [pem, body]) {
    const token = await appleSecret({ ...settings, APPLE_PRIVATE_KEY: key } as Env);
    const { payload, protectedHeader } = await jwtVerify(token!, keys.publicKey, {
      issuer: 'local-team', audience: 'https://appleid.apple.com', subject: 'test.service', algorithms: ['ES256'],
    });
    expect(protectedHeader.kid).toBe('test-key');
    expect(payload.exp! - payload.iat!).toBe(3600);
  }
});
