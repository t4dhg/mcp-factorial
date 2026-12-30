/**
 * The one way out for a request that carries a key, a token or a secret.
 */

import { neverQuote, RedirectError } from './errors.js';

const MAX_REDIRECTS = 5;

/** The fields of a token request that hold a secret */
const SECRET_FIELDS = ['client_secret', 'refresh_token', 'code', 'code_verifier', 'token'];

/** An answer may repeat what was sent, and an error quotes the answer */
function keepOutOfErrors({ headers, body }: RequestInit): void {
  const given = new Headers(headers);
  neverQuote(given.get('x-api-key') ?? '');
  neverQuote(given.get('authorization')?.replace(/^Bearer /, '') ?? '');
  if (typeof body !== 'string' || !given.get('content-type')?.includes('urlencoded')) return;
  const form = new URLSearchParams(body);
  for (const field of SECRET_FIELDS) neverQuote(form.get(field) ?? '');
}

/**
 * fetch, without letting a redirect choose where a credential goes.
 *
 * fetch itself sends headers such as x-api-key, and the body of a POST, on to
 * whatever host a redirect names. Here a redirect is followed on the same
 * origin only, and by a request that changes something only when the redirect
 * keeps its method and its body (307 and 308).
 */
export async function credentialedFetch(
  address: string,
  init: RequestInit = {}
): Promise<Response> {
  keepOutOfErrors(init);
  let url = address;
  for (let redirects = 0; ; redirects++) {
    const response = await fetch(url, { ...init, redirect: 'manual' });
    const location = response.headers?.get('location');
    if (response.status < 300 || response.status > 399 || !location) return response;

    // The answer is not read, so let the connection go
    await response.body?.cancel();
    const from = new URL(url);
    const next = URL.canParse(location, url) ? new URL(location, url) : undefined;
    const same = (init.method ?? 'GET') === 'GET' || [307, 308].includes(response.status);
    if (!same || next?.origin !== from.origin || redirects === MAX_REDIRECTS) {
      if (next?.origin === from.origin) {
        throw new RedirectError(
          response.status,
          `${from.origin} answered with a redirect (${response.status}) to another address of its own, ` +
            (same
              ? `after ${MAX_REDIRECTS} others`
              : 'which a request that changes something cannot follow') +
            '. Check the address settings (FACTORIAL_BASE_URL and FACTORIAL_OAUTH_*_URL).'
        );
      }
      throw new RedirectError(
        response.status,
        `${from.origin} answered with a redirect (${response.status}) to ` +
          `${next ? next.origin : 'an address that cannot be read'}, which was not followed, so ` +
          'your credentials were not sent there. Check the address settings (FACTORIAL_BASE_URL and ' +
          'FACTORIAL_OAUTH_*_URL) and the network between this computer and Factorial.'
      );
    }
    // fetch refuses an address with a name and password in it, and quotes it
    next.username = '';
    next.password = '';
    url = next.href;
  }
}
