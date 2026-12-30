/**
 * The access token of the logged-in user, refreshed when it runs out.
 *
 * A user access token lasts one hour. Refreshing it returns a new refresh
 * token and retires the old one, so the new pair is written back to the store
 * before anything else happens, and only one process refreshes at a time: two
 * processes refreshing with the same token would leave one of them holding a
 * dead one.
 *
 * A refresh that Factorial rejects means the login is over. That is reported
 * as such, and the caller is never handed a different credential in its place.
 */

import { credentialedFetch } from '../credentialed-fetch.js';
import { randomBytes } from 'node:crypto';
import { readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { addressSetting, debug, getBaseUrl } from '../config.js';
import { ConfigurationError, FactorialError, neverQuote, quote } from '../errors.js';
import { assertCallLogin, callHasWritten } from './attribution.js';
import {
  getAuthMode,
  getUserLogin,
  LOGIN_COMMAND,
  loginChanged,
  loginKey,
  LoginRequiredError,
} from './mode.js';
import {
  readStoredLogin,
  tokenFilePath,
  writeStoredLogin,
  type StoredLogin,
} from './token-store.js';

const DEFAULT_ENDPOINTS = {
  authorize: 'https://id.factorialhr.com/oauth/authorize',
  token: 'https://id.factorialhr.com/api/oauth/token',
  revoke: 'https://id.factorialhr.com/api/oauth/revoke',
};

/** The Factorial ID endpoints; each can be overridden, for the demo environment */
export function oauthEndpoints(): { authorize: string; token: string; revoke: string } {
  const endpoint = (name: string, fallback: string): string => addressSetting(name) ?? fallback;
  return {
    authorize: endpoint('FACTORIAL_OAUTH_AUTHORIZE_URL', DEFAULT_ENDPOINTS.authorize),
    token: endpoint('FACTORIAL_OAUTH_TOKEN_URL', DEFAULT_ENDPOINTS.token),
    revoke: endpoint('FACTORIAL_OAUTH_REVOKE_URL', DEFAULT_ENDPOINTS.revoke),
  };
}

const DEFAULT_TOKEN_ORIGIN = new URL(DEFAULT_ENDPOINTS.token).origin;
const DEFAULT_API_ORIGIN = 'https://api.factorialhr.com';

/** Factorial's own hosts: where a login goes when nothing is overridden */
export const FACTORIAL_ORIGINS: { token_origin: string; api_origin: string } = {
  token_origin: DEFAULT_TOKEN_ORIGIN,
  api_origin: DEFAULT_API_ORIGIN,
};

/** The hosts this process is configured to send a login to */
export function configuredOrigins(): { token_origin: string; api_origin: string } {
  return {
    token_origin: new URL(oauthEndpoints().token).origin,
    api_origin: new URL(getBaseUrl()).origin,
  };
}

/** The hosts a login was issued for; one stored before they were recorded came from Factorial's own */
export function issuedOrigins(login: StoredLogin): { token_origin: string; api_origin: string } {
  return {
    token_origin: login.token_origin ?? DEFAULT_TOKEN_ORIGIN,
    api_origin: login.api_origin ?? DEFAULT_API_ORIGIN,
  };
}

/**
 * A login goes only to the hosts it was issued for. Settings can come from a
 * `.env` file in whatever directory the server was started in, so a changed
 * address is not evidence that the person who logged in chose it.
 *
 * @throws ConfigurationError before any token is read out or sent
 */
export function assertLoginDestinations(login: StoredLogin): void {
  const issued = issuedOrigins(login);
  const configured = configuredOrigins();
  const moved: string[] = [];
  if (configured.token_origin !== issued.token_origin) {
    moved.push(`the token endpoint is now ${configured.token_origin} (FACTORIAL_OAUTH_TOKEN_URL)`);
  }
  if (configured.api_origin !== issued.api_origin) {
    moved.push(`the API is now ${configured.api_origin} (FACTORIAL_BASE_URL)`);
  }
  if (moved.length === 0) return;
  throw new ConfigurationError(
    `The stored Factorial login was issued by ${issued.token_origin} for the API at ` +
      `${issued.api_origin}, but ${moved.join(' and ')}. The login was not sent there. ` +
      'Restore the setting, or if the change is intended run ' +
      `\`${LOGIN_COMMAND}\` again to log in against the new address.`
  );
}

/** What the token endpoint answers on success */
export interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  /** Seconds the access token lasts */
  expires_in?: number;
  scope?: string;
}

/** The token endpoint refused the request */
export class OAuthTokenError extends FactorialError {
  constructor(
    public readonly status: number,
    /** The OAuth error code, e.g. invalid_grant */
    public readonly code: string | undefined,
    description: string | undefined
  ) {
    super(
      `Factorial refused the token request (${status}${code ? ` ${quote(code)}` : ''})` +
        (description ? `: ${quote(description)}` : '')
    );
    this.name = 'OAuthTokenError';
  }

  /** True when the grant itself is dead, as opposed to the request having failed */
  get grantIsDead(): boolean {
    return this.code === 'invalid_grant';
  }

  /** True when Factorial did not accept the application, which says nothing of the login */
  get refusesClient(): boolean {
    return this.code === 'invalid_client';
  }
}

/**
 * No whole answer came to a token request. The first error is left out: what it
 * holds can show a part of the answer, which has the tokens in it.
 */
class NoTokenAnswerError extends FactorialError {
  constructor(
    readonly host: string,
    readonly why: string
  ) {
    super(`The login could not be completed at ${host}: ${why}. Nothing was stored. Try again.`);
    this.name = 'NoTokenAnswerError';
  }
}

function noAnswer(error: unknown): never {
  if (error instanceof FactorialError) throw error;
  const { name } = error instanceof Error ? error : { name: '' };
  throw new NoTokenAnswerError(
    quote(new URL(oauthEndpoints().token).host),
    name === 'TimeoutError' || name === 'AbortError'
      ? `it did not answer within ${TOKEN_REQUEST_TIMEOUT_MS / 1000} seconds`
      : 'no complete answer came from it'
  );
}

/** POST a grant to the token endpoint */
export async function requestToken(params: Record<string, string>): Promise<TokenResponse> {
  const secret = process.env.FACTORIAL_OAUTH_CLIENT_SECRET?.trim();
  const form = new URLSearchParams(params);
  // A confidential client proves itself with its secret; a public one has none.
  if (secret) form.set('client_secret', secret);

  const response = await credentialedFetch(oauthEndpoints().token, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: form.toString(),
    // Without a limit, a stalled request would hold the refresh lock for good.
    signal: AbortSignal.timeout(TOKEN_REQUEST_TIMEOUT_MS),
  }).catch(noAnswer);

  if (!response.ok) {
    let body: { error?: unknown; error_description?: unknown } = {};
    try {
      body = (await response.json()) as typeof body;
    } catch {
      // Not JSON; the status is all there is to report.
    }
    throw new OAuthTokenError(
      response.status,
      typeof body.error === 'string' ? body.error : undefined,
      typeof body.error_description === 'string' ? body.error_description : undefined
    );
  }

  // An error of the JSON parser would quote the body, which holds the tokens.
  const data = (await response.json().catch((error: unknown) => {
    if (!(error instanceof SyntaxError)) noAnswer(error);
  })) as TokenResponse | undefined;
  if (typeof data?.access_token !== 'string' || data.access_token === '') {
    throw new FactorialError('Factorial answered the token request without an access token.');
  }
  neverQuote(data.access_token);
  neverQuote(data.refresh_token ?? '');
  return data;
}

const TOKEN_REQUEST_TIMEOUT_MS = 15 * 1000;
// With a token request before it no longer than others wait for the lock.
const REVOKE_TIMEOUT_MS = 5 * 1000;

/** End a login at Factorial; false when it could not be reached or refused */
export async function revokeLogin(login: StoredLogin): Promise<boolean> {
  try {
    const form = new URLSearchParams({ client_id: login.client_id, token: login.refresh_token });
    const secret = process.env.FACTORIAL_OAUTH_CLIENT_SECRET?.trim();
    if (secret) form.set('client_secret', secret);
    const revokeUrl = oauthEndpoints().revoke;
    // The token goes back only to the host that issued it.
    if (new URL(revokeUrl).origin !== issuedOrigins(login).token_origin) return false;
    const response = await credentialedFetch(revokeUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
      signal: AbortSignal.timeout(REVOKE_TIMEOUT_MS),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/** Access tokens are documented to last an hour; used when the response does not say */
const DEFAULT_LIFETIME_SECONDS = 3600;

/** Fold a token response into a login */
export function applyTokenResponse(login: StoredLogin, response: TokenResponse): StoredLogin {
  return {
    ...login,
    access_token: response.access_token,
    refresh_token: response.refresh_token || login.refresh_token,
    expires_at: Date.now() + (response.expires_in ?? DEFAULT_LIFETIME_SECONDS) * 1000,
    scope: response.scope ?? login.scope,
  };
}

/** Refresh this long before the token runs out, so a request never starts with a dying one */
const REFRESH_MARGIN_MS = 60 * 1000;
// Longer than a holder can take with a token request and a revocation, so a live
// one is never mistaken for a dead one.
const LOCK_STALE_MS = 25 * 1000;
// And longer than that, so that a lock which nobody holds is taken over in the same call.
const LOCK_WAIT_MS = LOCK_STALE_MS + 2 * 1000;
const LOCK_POLL_MS = 100;

const usable = (login: StoredLogin, rejected?: string): boolean =>
  login.access_token !== rejected && login.expires_at > Date.now() + REFRESH_MARGIN_MS;

/** Hold the refresh lock while `work` runs; a lock left by a dead process is taken over */
async function withRefreshLock<T>(work: () => Promise<T>): Promise<T> {
  const lockPath = `${tokenFilePath()}.lock`;
  // Written into the lock, so that only its owner ever removes it.
  const owner = `${process.pid}-${randomBytes(8).toString('hex')}`;
  const holder = (): string | undefined => {
    try {
      return readFileSync(lockPath, 'utf8');
    } catch {
      return undefined;
    }
  };
  const deadline = performance.now() + LOCK_WAIT_MS;
  let watched: { holder?: string; since: number } = { since: 0 };
  for (;;) {
    try {
      writeFileSync(lockPath, owner, { flag: 'wx', mode: 0o600 });
      break;
    } catch (error) {
      // Only "somebody holds it" is worth waiting for. A directory that cannot
      // be written to will not become writable by trying again.
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    let left = false;
    try {
      // Wall-clock on both sides: the file's time is the filesystem's. That can be
      // later than here, on another computer or since the clock was set back, and
      // then only a holder that was seen for as long is known to have ended.
      left = new Date().getTime() - statSync(lockPath).mtimeMs > LOCK_STALE_MS;
      const now = performance.now();
      const seen = holder();
      if (seen !== watched.holder) watched = { holder: seen, since: now };
      left ||= seen !== undefined && now - watched.since > LOCK_STALE_MS;
    } catch {
      // Released between the two calls.
    }
    if (left) {
      // Take over only the lock that was just seen to be stale, not one a
      // third process created in the meantime.
      const seen = holder();
      if (seen !== undefined && seen === holder()) {
        rmSync(lockPath, { force: true });
        continue;
      }
    }
    if (performance.now() >= deadline) {
      throw new FactorialError(
        'Another process has been refreshing the Factorial login for too long. Try again.',
        { isRetryable: true }
      );
    }
    await new Promise(resolve => setTimeout(resolve, LOCK_POLL_MS));
  }
  const release = () => {
    if (holder() === owner) rmSync(lockPath, { force: true });
  };
  // A process that is ended leaves out the `finally`
  process.once('exit', release);
  try {
    return await work();
  } finally {
    process.off('exit', release);
    release();
  }
}

const loginRequired = (): LoginRequiredError =>
  new LoginRequiredError(
    'There is no Factorial login for this server to act as. ' +
      `Run \`${LOGIN_COMMAND}\` in a terminal, then try again.`
  );

/**
 * The stored login, if it is still the one that a request began with. Somebody
 * can log in or out while a token is refreshed: the old login may then neither
 * come back into the store, nor may its request go out as the next person. A
 * file that cannot be looked at is no logout, so this reads it without the
 * leniency of `getUserLogin`.
 */
function sameLogin(began: StoredLogin): StoredLogin {
  const current = getAuthMode() === 'api_key' ? undefined : readStoredLogin();
  if (!current) throw loginRequired();
  if (loginKey(current) !== loginKey(began)) {
    throw loginChanged();
  }
  return current;
}

/** Whether the process has been told to end: from then on nothing new is begun with the login */
let ending = false;
let stop: () => void;
/** Settled when `ending` becomes true */
const stopped = new Promise<undefined>(resolve => (stop = () => resolve(undefined)));

/** The renewals that have the lock and may have sent the refresh token */
const renewals = new Set<Promise<string>>();

/** For what waits for a token in a process that ends: neither an answer nor a request follows */
const never = (): Promise<never> => new Promise(() => undefined);

/** The same, but a tool call that has changed something goes on, to say so */
const noToken = (): Promise<never> =>
  callHasWritten()
    ? Promise.reject(
        new FactorialError('This request was not sent, because this server was told to stop.')
      )
    : never();

/**
 * Wait for the renewals that are under way, before the process ends, but not for
 * those that still wait for the lock of another process. Factorial may have
 * retired the old refresh token already, and with the new one unsaved the login
 * is lost. Nobody who waits for the token gets it, because a write that is sent
 * now could not be answered any more.
 */
export async function finishRefreshes(limitMs: number): Promise<void> {
  ending = true;
  stop();
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise(resolve => (timer = setTimeout(resolve, limitMs)));
  await Promise.race([Promise.allSettled(renewals), limit]);
  clearTimeout(timer);
}

/** The login is there and could not be renewed, which the next request would meet as well */
export class LoginNotRenewedError extends FactorialError {}

/** The same error for somebody who only asked for a record */
function notRefreshed(error: unknown): unknown {
  if (!(error instanceof NoTokenAnswerError)) return error;
  return new LoginNotRenewedError(
    `The Factorial login could not be renewed at ${error.host}: ${error.why}. ` +
      'The request that needed it was not carried out. Try again later.'
  );
}

async function refresh(began: StoredLogin, rejected?: string): Promise<string> {
  return withRefreshLock(async () => {
    // Another process may have refreshed while this one waited for the lock.
    const login = sameLogin(began);
    assertLoginDestinations(login);
    if (usable(login, rejected)) return login.access_token;
    if (ending) return never();

    const renewal = renew(login, began, rejected);
    renewals.add(renewal);
    try {
      return await renewal;
    } finally {
      renewals.delete(renewal);
    }
  });
}

/** Spend the refresh token of this login for a new pair, and store that */
async function renew(login: StoredLogin, began: StoredLogin, rejected?: string): Promise<string> {
  debug('Refreshing the user access token');
  let response: TokenResponse;
  try {
    response = await requestToken({
      grant_type: 'refresh_token',
      refresh_token: login.refresh_token,
      client_id: login.client_id,
    });
  } catch (error) {
    if (error instanceof OAuthTokenError && (error.grantIsDead || error.refusesClient)) {
      // A refresh token is spent the moment it is used. If the store moved on
      // while this request was out, another process spent it first and its
      // result is the one to use.
      const current = sameLogin(began);
      if (current.refresh_token !== login.refresh_token && usable(current, rejected)) {
        return current.access_token;
      }
      if (error.refusesClient) {
        throw new ConfigurationError(
          'Factorial did not accept the OAuth application of your login, so the login could not be ' +
            'renewed and the request was not carried out. If the application has a client secret, ' +
            'FACTORIAL_OAUTH_CLIENT_SECRET has to hold it in the settings of this server too, not ' +
            `only in the terminal of the login. If it was removed, run \`${LOGIN_COMMAND}\` with ` +
            'the client id of another one.'
        );
      }
      throw new LoginRequiredError(
        'Your Factorial login has expired or was revoked, so this server can no longer act ' +
          `as you. Run \`${LOGIN_COMMAND}\` in a terminal to log in again, then try again.`
      );
    }
    throw notRefreshed(error);
  }
  const refreshed = applyTokenResponse(login, response);
  try {
    sameLogin(began);
  } catch (error) {
    // The logout could only revoke the pair that it knew
    if (error instanceof LoginRequiredError) await revokeLogin(refreshed);
    // A file that cannot be read shows no other login, and the old pair is spent
    if (!(error instanceof ConfigurationError)) throw error;
  }
  writeStoredLogin(refreshed);
  return refreshed.access_token;
}

/** The refresh that is under way for each login */
const inFlight = new Map<string, Promise<string>>();

/** The login that each token was given out for, so that a repeat stays with it */
const givenFor = new Map<string, string>();

export interface AccessTokenOptions {
  /** An access token the API has just rejected: never return this one again */
  rejected?: string;
  /** The token that the same request was sent with before, when it is repeated */
  after?: string;
}

/**
 * A valid access token for the logged-in user.
 *
 * @throws LoginRequiredError when nobody has logged in or the login has ended
 */
export async function getUserAccessToken(options: AccessTokenOptions = {}): Promise<string> {
  if (ending) return noToken();
  const login = getUserLogin();
  if (!login) throw loginRequired();
  assertLoginDestinations(login);
  assertCallLogin(login);
  const id = loginKey(login);
  const before = options.rejected ?? options.after;
  const began = before === undefined ? undefined : givenFor.get(before);
  if (began !== undefined && began !== id) throw loginChanged();
  if (usable(login, options.rejected)) {
    givenFor.set(login.access_token, id);
    return login.access_token;
  }

  let refreshing = inFlight.get(id);
  if (!refreshing) {
    refreshing = refresh(login, options.rejected).finally(() => inFlight.delete(id));
    inFlight.set(id, refreshing);
  }
  const token = await Promise.race([refreshing, stopped]);
  if (ending || token === undefined) return noToken();
  givenFor.set(token, id);
  return token;
}
