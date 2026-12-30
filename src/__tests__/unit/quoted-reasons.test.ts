/** What an error says of Factorial's answer: its reason, and never a credential it repeats */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearCache, getEmployee } from '../../api/index.js';
import { credentialedFetch } from '../../credentialed-fetch.js';
import { neverQuote, quote } from '../../errors.js';

const KEY = 'invented-key-0123456789';
const answer = (body: string, status: number) =>
  vi.stubGlobal('fetch', async () => new Response(body, { status }));
/** Said of a 400 to a read of one record, as `failure` does */
const CHECK_ID = 'For some kinds of record it answers so when none has this ID, so check the ID. ';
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

it.each([
  [400, `Factorial refused this request (HTTP 400). ${CHECK_ID}Validation failed: Dates overlap`],
  [422, 'Factorial refused this request (HTTP 422). Validation failed: Dates overlap'],
  [
    409,
    'Factorial refused this request (HTTP 409). It conflicts with what is on record. ' +
      'Read what is there before you try again. Factorial said: Dates overlap',
  ],
  [
    410,
    'Factorial refused this request (HTTP 410). What was asked for is no longer there. ' +
      'Factorial said: Dates overlap.',
  ],
])('says who refused, and what to do (HTTP %i)', async (status, said) => {
  answer('{"error":"Dates overlap"}', status);
  expect(await failure()).toBe(said);
  answer('{"message":"Dates overlap"}', status);
  expect(await failure()).toMatch(/^Factorial refused this request/);
  answer('', status);
  expect(await failure()).not.toContain('Factorial said');
});

it('keeps the advice of a conflict when the reason is long', async () => {
  answer(JSON.stringify({ message: 'overlaps '.repeat(60) }), 409);
  expect(await failure()).toContain('Read what is there before you try again. Factorial said: ov');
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

it('takes out a secret in every form it can come back in', () => {
  // Has a character of each kind that one of the forms writes another way
  const secret = 'aB3+x/9 q"ñ~Zk?=7&';
  neverQuote(secret);
  const base64 = (text: string) => Buffer.from(text).toString('base64');
  const forms = [
    secret,
    JSON.stringify(secret),
    encodeURIComponent(secret),
    encodeURIComponent(secret).replace(/%../g, code => code.toLowerCase()),
    new URLSearchParams({ secret }).toString(),
    encodeURI(secret),
    encodeURIComponent(encodeURIComponent(secret)),
    Buffer.from(secret).toString('hex'),
    Buffer.from(secret).toString('hex').toUpperCase(),
    ...['', 'a', 'ab', 'abc', 'Bearer ', 'client:'].flatMap(before =>
      ['', 'a', 'ab'].flatMap(after => [
        base64(before + secret + after),
        Buffer.from(before + secret + after).toString('base64url'),
      ])
    ),
  ];
  for (const form of forms) {
    const said = quote(`Key ${form} refused`);
    expect(said).toContain('[credential]');
    // What is left is what stood around it
    const left = said.replace(/^Key |\[credential\]| refused$|secret=/g, '');
    expect(left.length).toBeLessThan(18);
  }
});

it('takes out the whole of a secret that holds another one', () => {
  neverQuote('inner-secret');
  neverQuote('outer-inner-secret-outer');
  expect(quote('outer-inner-secret-outer')).toBe('[credential]');
});

const written = 'Will be away for an operation';
it.each([400, 401, 403, 404, 409, 410, 418, 422, 429, 500])(
  'does not repeat the message of a record (HTTP %i)',
  async status => {
    for (const record of [
      { id: 5, employee_id: 7, message: written },
      { id: '5', created_at: '2026-01-01T00:00:00Z', error: written },
      { id: 5, email: 'a@example.com', message: written },
    ]) {
      for (const body of [record, { errors: [record] }]) {
        answer(JSON.stringify(body), status);
        const said = await failure();
        expect(said).not.toContain(written);
        expect(said).toMatch(new RegExp(`${status}|key|Not found|Rate`));
      }
    }
  }
);

it('does not repeat the message of a record among the refused fields', async () => {
  answer(JSON.stringify({ errors: { leave: { id: 5, employee_id: 7, message: written } } }), 422);
  expect(await failure()).toContain('leave: (a record, not repeated here, with id, employee_id');
});

it('repeats a reason that comes with an ID of its own', async () => {
  for (const id of ['request-1', 5]) {
    answer(JSON.stringify({ id, status: 409, message: 'Dates overlap' }), 409);
    expect(await failure()).toContain('Factorial said: Dates overlap');
  }
  for (const field of ['request_id', 'trace_id']) {
    answer(JSON.stringify({ id: 'e1', [field]: 'r-9', message: 'Dates overlap' }), 409);
    expect(await failure()).toContain('Factorial said: Dates overlap');
  }
});

it.each([200, 403, 409, 500])(
  'repeats the errors that come with a record (HTTP %i)',
  async status => {
    for (const errors of [['Dates overlap'], { errors: ['Dates overlap'] }]) {
      answer(JSON.stringify({ id: 5, employee_id: 7, message: written, errors }), status);
      const said = await failure();
      expect(said).toContain('Factorial said: Dates overlap');
      expect(said).not.toContain(written);
    }
  }
);

it.each([400, 422])('is no other error when a message is no text (HTTP %i)', async status => {
  for (const message of [5, { a: 1 }, ['a'], '']) {
    answer(JSON.stringify({ message }), status);
    expect(await failure()).toBe(
      `Factorial refused this request (HTTP ${status}). ${status === 400 ? CHECK_ID : ''}Validation failed`
    );
  }
});

it('repeats the field of the first of several reasons, and takes an empty one', async () => {
  answer('{"errors":[{"field":"start_on","message":"Dates overlap"}]}', 409);
  expect(await failure()).toContain('Factorial said: start_on: Dates overlap');
  answer('{"errors":[null]}', 409);
  expect(await failure()).toMatch(/HTTP 409.*before you try again\.?$/);
});

it('takes a record that names a request for a record', async () => {
  answer(JSON.stringify({ id: 5, leave_request_id: 3, message: written }), 409);
  expect(await failure()).not.toContain(written);
});

it.each([401, 403, 404, 409, 500])('repeats a reason that is one text (HTTP %i)', async status => {
  answer('{"errors":"This key has no access to recruiting"}', status);
  expect(await failure()).toContain('This key has no access to recruiting');
  answer(JSON.stringify({ id: 5, employee_id: 3, message: written, errors: 'No access' }), status);
  expect(await failure()).toContain('No access');
  expect(await failure()).not.toContain(written);
  answer('{"errors":"  "}', status);
  const empty = await failure();
  answer('{}', status);
  expect(empty).toBe(await failure());
});
