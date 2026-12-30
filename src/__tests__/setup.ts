/**
 * Runs before every test file.
 *
 * The server reads a stored login from the user's config directory. Tests must
 * never see a real one, so the token file is pointed at a path inside a
 * directory that does not exist, another one for each file: with one for all, a
 * login that a test left there would be the login of every run after it.
 * A test that wants a login points FACTORIAL_TOKEN_FILE at its own temporary
 * file.
 *
 * No test may reach the real Factorial either, not even with a key that is made
 * up: a request that a test forgot to replace is refused here. The tests that run
 * a server of their own use this machine only.
 */
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.FACTORIAL_TOKEN_FILE = join(
  tmpdir(),
  `mcp-factorial-no-login-${randomUUID()}`,
  'login.json'
);
delete process.env.FACTORIAL_AUTH_MODE;
delete process.env.FACTORIAL_ALLOW_COMPANY_KEY_APPROVALS;

const real = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const { hostname, origin } = new URL(input instanceof Request ? input.url : input);
  if (['127.0.0.1', 'localhost', '[::1]'].includes(hostname)) return real(input, init);
  return Promise.reject(new Error(`A test asked for ${origin}, which no test may reach.`));
};
