/** What an error says of Factorial's answer: its reason, and never a credential it repeats */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearCache, getEmployee } from '../../api/index.js';
import { credentialedFetch } from '../../credentialed-fetch.js';
import { neverQuote, quote } from '../../errors.js';

const KEY = 'invented-key-0123456789';
const answer = (body: string, status: number) =>
  vi.stubGlobal('fetch', async () => new Response(body, { status }));
const failure = async () => ((await getEmployee(1).catch((e: unknown) => e)) as Error).message;

beforeEach(() => {
  clearCache();
  vi.stubEnv('FACTORIAL_API_KEY', KEY);
  vi.stubEnv('FACTORIAL_MAX_RETRIES', '1');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it.each([400, 422])('quotes a reason that names no field (HTTP %i)', async status => {
  answer('{"error":"Dates overlap"}', status);
  expect(await failure()).toContain('Validation failed: Dates overlap');
  answer('Dates overlap', status);
  expect(await failure()).toContain('Validation failed: Dates overlap');
  // The page of a proxy, and a text too long to be a reason
  for (const page of ['<html>Oops</html>', 'x'.repeat(201)]) {
    answer(page, status);
    expect(await failure()).toMatch(/Validation failed\.?$/);
  }
});

it.each([400, 401, 403, 404, 409, 418, 422, 429, 500])(
  'does not repeat the key in an error (HTTP %i)',
  async status => {
    for (const body of [
      JSON.stringify({ message: `Key ${KEY} refused` }),
      JSON.stringify({ errors: { [KEY]: [`Key ${KEY} refused`] } }),
      `Key ${KEY} refused`,
    ]) {
      answer(body, status);
      const said = await failure();
      expect(said).not.toContain(KEY);
      if (!body.includes('errors')) expect(said).toContain('Key [credential] refused');
    }
  }
);

it('does not repeat a key that is there twice', () => {
  neverQuote(KEY);
  expect(quote(`${KEY} and ${KEY}`)).toBe('[credential] and [credential]');
});

it('does not repeat half a key where a long reason is cut', () => {
  neverQuote(KEY);
  expect(quote(`${'x'.repeat(490)} ${KEY}`)).not.toContain('invented');
});

it('does not repeat a token or a secret of a login', async () => {
  answer('{}', 200);
  const form = new URLSearchParams({
    client_id: 'public-client-id',
    client_secret: 'secret+one/12345',
    refresh_token: 'refresh-token-12345',
    code: 'code-of-login-12345',
    code_verifier: 'verifier-of-login-12345',
    token: 'token-to-revoke-12345',
  });
  await credentialedFetch('https://example.com/token', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer access-token-12345',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: form.toString(),
  });
  const said = quote([...form.values(), 'access-token-12345'].join(' '));
  expect(said).toBe(`public-client-id ${Array(6).fill('[credential]').join(' ')}`);
});

it('leaves an ordinary word that happens to be sent as a key', () => {
  neverQuote('');
  neverQuote('sevenab');
  expect(quote('sevenab')).toBe('sevenab');
  neverQuote('eightabc');
  expect(quote('eightabc')).toBe('[credential]');
  neverQuote('name');
  expect(quote('The name is taken')).toBe('The name is taken');
});
