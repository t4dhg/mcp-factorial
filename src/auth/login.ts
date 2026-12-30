/**
 * Logging in as a user: the OAuth 2.0 authorization code flow with PKCE.
 *
 * The person opens Factorial's authorization page in their browser, signs in
 * and approves; Factorial redirects the browser to the registered redirect
 * address with a one-time code; the code is exchanged for an access token and a
 * refresh token that act as that person. Nothing here asks for a company
 * token, and a login that turns out to be one is thrown away: the point of
 * logging in is that writes carry a person's name.
 *
 * This runs as a command in a terminal, not inside the MCP server: a stdio
 * server has no way to show a URL or wait for a browser mid-conversation.
 */

import { credentialedFetch } from '../credentialed-fetch.js';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { endpointUrl, foundEnvSource, loginUnusedNote, LOOPBACK_HOSTS } from '../config.js';
import { ConfigurationError, FactorialError, quote } from '../errors.js';
import { isRoundedId } from '../utils.js';
import { getAuthMode, readLogin, writeActor, LOGIN_COMMAND, loginKey } from './mode.js';
import {
  LoginUnseenError,
  deleteStoredLogin,
  readStoredLogin,
  tokenFilePath,
  writeStoredLogin,
  type StoredLogin,
} from './token-store.js';
import {
  assertLoginDestinations,
  applyTokenResponse,
  configuredOrigins,
  FACTORIAL_ORIGINS,
  oauthEndpoints,
  revokeLogin,
  requestToken,
} from './user-token.js';

export interface LoginSettings {
  clientId: string;
  redirectUri: string;
  /** Space-separated; undefined leaves the choice to the OAuth application */
  scopes: string | undefined;
}

/**
 * A static page that shows the address it was opened with, for pasting back
 * here. Factorial's production environment registers https redirect addresses
 * only, so a loopback listener cannot be the default; it remains available by
 * setting FACTORIAL_OAUTH_REDIRECT_URI where loopback addresses are accepted.
 */
const DEFAULT_REDIRECT_URI = 'https://t4dhg.github.io/mcp-factorial/callback/';

/** What the login needs, from the environment */
export function loginSettings(): LoginSettings {
  const clientId = process.env.FACTORIAL_OAUTH_CLIENT_ID?.trim();
  if (!clientId) {
    throw new ConfigurationError(
      'FACTORIAL_OAUTH_CLIENT_ID is not set. Create an OAuth application in Factorial ' +
        '(Settings, Advanced configuration, OAuth applications) with the redirect URI ' +
        `${DEFAULT_REDIRECT_URI}, and set FACTORIAL_OAUTH_CLIENT_ID to its client id.`
    );
  }
  return {
    clientId,
    redirectUri: process.env.FACTORIAL_OAUTH_REDIRECT_URI?.trim() || DEFAULT_REDIRECT_URI,
    scopes: process.env.FACTORIAL_OAUTH_SCOPES?.trim() || undefined,
  };
}

/** A PKCE verifier and its S256 challenge */
export function createPkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(48).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

/** The page the person opens. No resource_owner_type: that would ask for a company token. */
export function buildAuthorizeUrl(
  settings: LoginSettings,
  state: string,
  challenge: string
): string {
  const url = new URL(oauthEndpoints().authorize);
  url.searchParams.set('client_id', settings.clientId);
  url.searchParams.set('redirect_uri', settings.redirectUri);
  url.searchParams.set('response_type', 'code');
  if (settings.scopes) url.searchParams.set('scope', settings.scopes);
  url.searchParams.set('state', state);
  url.searchParams.set('code_challenge', challenge);
  url.searchParams.set('code_challenge_method', 'S256');
  return url.toString();
}

interface Identity {
  employee_id: string | null;
  name: string | null;
  email: string | null;
}

/** Who a token acts as, from /api_public/credentials */
async function fetchIdentity(accessToken: string): Promise<Identity> {
  const response = await credentialedFetch(endpointUrl('/api_public/credentials').toString(), {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
  });
  if (!response.ok) {
    throw new FactorialError(
      `Factorial would not say who the new token belongs to (HTTP ${response.status}). ` +
        'The OAuth application may be missing the read scope.'
    );
  }
  // An error of the JSON parser would quote the body, which holds a name and an address
  const body = (await response.json().catch(() => {
    throw new FactorialError(
      'Factorial would not say who the new token belongs to: its answer could not be read. Nothing was stored.'
    );
  })) as { data?: Array<Record<string, unknown>> };
  const credential = body.data?.[0] ?? {};
  const text = (value: unknown): string | null =>
    typeof value === 'string' && value !== '' ? value : null;
  const id = credential.employee_id;
  // Nobody rather than somebody else
  if (isRoundedId(id)) {
    throw new FactorialError(
      'Factorial gave your employee ID as a number too large to be exact, so it may be the ID ' +
        'of somebody else. Nothing was stored.'
    );
  }
  const joined = [text(credential.first_name), text(credential.last_name)]
    .filter(Boolean)
    .join(' ');
  return {
    employee_id: typeof id === 'string' || typeof id === 'number' ? String(id) : null,
    name: text(credential.full_name) ?? (joined || null),
    email: text(credential.email) ?? text(credential.login_email),
  };
}

/** Exchange the code, find out who it is, and store the login */
export async function completeLogin(
  settings: LoginSettings,
  code: string,
  verifier: string
): Promise<StoredLogin> {
  const response = await requestToken({
    grant_type: 'authorization_code',
    code,
    redirect_uri: settings.redirectUri,
    client_id: settings.clientId,
    code_verifier: verifier,
  });
  if (!response.refresh_token) {
    throw new FactorialError(
      'Factorial issued an access token with no refresh token, so the login would end within ' +
        'the hour. Nothing was stored.'
    );
  }
  const identity = await fetchIdentity(response.access_token);
  if (identity.employee_id === null || !/^[1-9]\d*$/.test(identity.employee_id)) {
    throw new FactorialError(
      'Factorial issued a company token, not a user token: it names no employee, so writes ' +
        'made with it would not be recorded under you. Nothing was stored. Log in as an ' +
        'employee of the company rather than authorizing on behalf of the company.'
    );
  }
  const login = applyTokenResponse(
    {
      version: 1,
      client_id: settings.clientId,
      access_token: response.access_token,
      refresh_token: response.refresh_token,
      expires_at: 0,
      scope: null,
      employee_id: identity.employee_id,
      employee_name: identity.name,
      email: identity.email,
      obtained_at: new Date().toISOString(),
      ...configuredOrigins(),
    },
    response
  );
  writeStoredLogin(login);
  return login;
}

function sameState(received: string | null, expected: string): boolean {
  if (received === null) return false;
  const a = Buffer.from(received);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

const page = (title: string, body: string): string =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title>` +
  `<body style="font-family:system-ui;margin:3rem"><h1>${title}</h1><p>${body}</p></body>`;

const CALLBACK_TIMEOUT_MS = 5 * 60 * 1000;

/** True when this process can listen for the redirect itself */
export function isLoopbackRedirect(redirectUri: string): boolean {
  const url = new URL(redirectUri);
  return url.protocol === 'http:' && LOOPBACK_HOSTS.includes(url.hostname);
}

/**
 * Listen on the loopback redirect address for the browser coming back.
 * `ready` resolves once the listener is up; `code` resolves with the
 * authorization code, or rejects on a refusal or a timeout. A request that does
 * not carry this login's state is answered with an error and otherwise ignored.
 */
export function waitForCallback(
  redirectUri: string,
  state: string
): { ready: Promise<void>; code: Promise<string> } {
  const target = new URL(redirectUri);
  let settle!: { resolve: (code: string) => void; reject: (error: Error) => void };
  const code = new Promise<string>((resolve, reject) => (settle = { resolve, reject }));

  const server = createServer((request, response) => {
    let outcome: (() => void) | undefined;
    const finish = () => {
      if (!outcome) return;
      server.close();
      server.closeAllConnections();
      outcome();
    };
    const respond = (status: number, html: string) => {
      response.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(html, finish);
    };
    let url: URL;
    try {
      url = new URL(request.url ?? '/', redirectUri);
    } catch {
      respond(400, page('Bad request', 'This address only receives the Factorial login redirect.'));
      return;
    }
    if (url.pathname !== target.pathname) {
      respond(404, page('Not found', 'This address only receives the Factorial login redirect.'));
      return;
    }
    // Anything can reach a loopback port, including a page open in the same
    // browser. A request without this login's state is refused and the wait
    // goes on: it can neither supply a code nor end the login.
    if (!sameState(url.searchParams.get('state'), state)) {
      respond(400, page('Login failed', 'This redirect does not belong to the login in progress.'));
      return;
    }
    const error = url.searchParams.get('error');
    const received = url.searchParams.get('code');
    if (error || !received) {
      const description = url.searchParams.get('error_description');
      outcome = () =>
        settle.reject(
          new FactorialError(
            `Factorial did not authorize the login (${quote(error ?? 'no code')}` +
              `${description ? `: ${quote(description)}` : ''}).`
          )
        );
      respond(400, page('Login failed', 'Factorial did not authorize the login.'));
      return;
    }
    outcome = () => settle.resolve(received);
    respond(200, page('Logged in', 'You can close this tab and return to the terminal.'));
  });

  const timer = setTimeout(() => {
    server.close();
    server.closeAllConnections();
    settle.reject(new FactorialError('The login timed out waiting for the browser.'));
  }, CALLBACK_TIMEOUT_MS);
  timer.unref();
  void code.then(
    () => clearTimeout(timer),
    () => clearTimeout(timer)
  );

  const ready = new Promise<void>((resolve, reject) => {
    server.once('error', (error: NodeJS.ErrnoException) => {
      const failure = new FactorialError(
        `Could not listen on ${target.host} for the login redirect (${error.code ?? error.message}). ` +
          'Free that port, or set FACTORIAL_OAUTH_REDIRECT_URI to another loopback address ' +
          'registered on the OAuth application.'
      );
      settle.reject(failure);
      reject(failure);
    });
    const hostname = target.hostname === '[::1]' ? '::1' : target.hostname;
    server.listen(Number(target.port || 80), hostname, () => resolve());
  });

  return { ready, code };
}

/**
 * The code from the redirect address a person pasted. A bare code is refused:
 * it carries no state, so nothing would show it came from this login.
 */
export function parseRedirect(input: string, state: string): string {
  const trimmed = input.trim();
  if (trimmed === '') throw new FactorialError('No authorization code was given.');
  let url: URL | undefined;
  try {
    url = new URL(trimmed);
  } catch {
    throw new FactorialError(
      'Paste the whole address, not only the code: the address carries the state that shows ' +
        'the redirect belongs to this login.'
    );
  }
  if (!sameState(url.searchParams.get('state'), state)) {
    throw new FactorialError(
      'The state did not match the one this login started with, so that redirect did not ' +
        'come from it.'
    );
  }
  const code = url.searchParams.get('code');
  if (!code) throw new FactorialError('No authorization code was found in that address.');
  return code;
}

/** Open a URL in the default browser; failure is fine, the URL is printed as well */
export function openInBrowser(url: string): void {
  if (!/^https?:\/\//i.test(url)) {
    throw new ConfigurationError('Only an http or https address can be opened in the browser.');
  }
  const [command, args] =
    process.platform === 'darwin'
      ? ['open', [url]]
      : process.platform === 'win32'
        ? // No shell: the URL is one argument and nothing in it is interpreted.
          ['rundll32', ['url.dll,FileProtocolHandler', url]]
        : ['xdg-open', [url]];
  try {
    const child = spawn(command, args, { stdio: 'ignore', detached: true });
    child.on('error', () => undefined);
    child.unref();
  } catch {
    // No browser to open; the person has the printed URL.
  }
}

export interface LoginIo {
  print: (line: string) => void;
  openBrowser: (url: string) => void;
  readLine: (prompt: string) => Promise<string>;
}

const who = (login: StoredLogin): string =>
  `${login.employee_name ?? 'an employee'} (employee ${login.employee_id})`;

/**
 * The browser opens the authorize page, where a password is typed. The new token
 * is sent to the configured API to learn whose it is, the code to the configured
 * token endpoint, and the browser to the redirect address carrying the code. Anything other than Factorial's own hosts, and a redirect
 * address taken from a `.env` file nobody named, is shown and confirmed before
 * a browser opens.
 */
async function confirmDestinations(io: LoginIo, settings: LoginSettings): Promise<void> {
  const clientIdSource = foundEnvSource('FACTORIAL_OAUTH_CLIENT_ID');
  if (clientIdSource !== undefined) {
    io.print(
      `Using the OAuth application with client id ${settings.clientId} ` +
        `(FACTORIAL_OAUTH_CLIENT_ID, from ${clientIdSource}).`
    );
  }
  const configured = configuredOrigins();
  const unusual: string[] = [];
  // Factorial's login page is on the host that gives the tokens
  const page = new URL(oauthEndpoints().authorize).origin;
  if (page !== FACTORIAL_ORIGINS.token_origin) {
    unusual.push(`  login page: ${page} (FACTORIAL_OAUTH_AUTHORIZE_URL)`);
  }
  if (configured.token_origin !== FACTORIAL_ORIGINS.token_origin) {
    unusual.push(`  token endpoint: ${configured.token_origin} (FACTORIAL_OAUTH_TOKEN_URL)`);
  }
  if (configured.api_origin !== FACTORIAL_ORIGINS.api_origin) {
    unusual.push(`  API: ${configured.api_origin} (FACTORIAL_BASE_URL)`);
  }
  const redirectSource = foundEnvSource('FACTORIAL_OAUTH_REDIRECT_URI');
  if (redirectSource !== undefined && settings.redirectUri !== DEFAULT_REDIRECT_URI) {
    unusual.push(
      `  redirect address: ${settings.redirectUri} ` +
        `(FACTORIAL_OAUTH_REDIRECT_URI, from ${redirectSource})`
    );
  }
  if (unusual.length === 0) return;
  io.print("This login is configured to use addresses other than this server's usual ones:");
  io.print(unusual.join('\n'));
  io.print('Your login would be sent there. Continue only if you set them yourself.');
  const answer = await io.readLine('Type "yes" to log in against these addresses: ');
  if (answer.trim().toLowerCase() !== 'yes') {
    throw new FactorialError('Login cancelled. Nothing was sent.');
  }
}

/** The login command */
export async function runLogin(io: LoginIo): Promise<StoredLogin> {
  const settings = loginSettings();
  await confirmDestinations(io, settings);
  const { verifier, challenge } = createPkce();
  const state = randomBytes(24).toString('base64url');
  const authorizeUrl = buildAuthorizeUrl(settings, state, challenge);

  let code: string;
  if (isLoopbackRedirect(settings.redirectUri)) {
    const waiting = waitForCallback(settings.redirectUri, state);
    await waiting.ready;
    io.print('Opening Factorial in your browser. If it does not open, visit:');
    io.print(`\n  ${authorizeUrl}\n`);
    io.print('Sign in as yourself and approve the access. Waiting for the browser...');
    io.openBrowser(authorizeUrl);
    code = await waiting.code;
  } else {
    io.print('Open this address, sign in as yourself and approve the access:');
    io.print(`\n  ${authorizeUrl}\n`);
    io.openBrowser(authorizeUrl);
    code = parseRedirect(
      await io.readLine('Paste the address shown on the page you were sent to: '),
      state
    );
  }

  const login = await completeLogin(settings, code, verifier);
  io.print(`Logged in as ${who(login)}.`);
  // A found .env file can keep every write from being made: then this login changes nothing yet
  let refused: string | undefined;
  try {
    writeActor();
  } catch (error) {
    if (!(error instanceof ConfigurationError)) throw error;
    const found = ['FACTORIAL_AUTH_MODE', 'FACTORIAL_API_KEY'].some(foundEnvSource);
    if (found)
      refused = `This server does not write with it yet. ${error.message.replace(/ Nothing was sent\.$/, '')}`;
  }
  io.print(
    refused ??
      (loginUnusedNote().trim() ||
        'Writes made through this server are now recorded in Factorial under this user.')
  );
  io.print(`The login is stored in ${tokenFilePath()}, readable by you only.`);
  return login;
}

const storedLogin = (): StoredLogin | undefined => {
  try {
    return readStoredLogin(true);
  } catch {
    return undefined;
  }
};

/** The logout command: delete the file, then revoke the refresh token if Factorial can be reached */
export async function runLogout(io: Pick<LoginIo, 'print'>): Promise<void> {
  const login = storedLogin();
  // An unreadable login is still removed.
  if (!login) {
    if (deleteStoredLogin()) {
      io.print(
        'Removed an unreadable login. Its token could not be read, so it was not revoked at Factorial.'
      );
      return;
    }
    // Says so when the file cannot be reached, instead of that there is none
    readStoredLogin();
    io.print('No login to remove.');
    return;
  }
  // Who could read the file may hold a copy of the token
  let copied = false;
  try {
    readStoredLogin();
  } catch {
    copied = true;
  }
  // First, so that a server that refreshes the token meanwhile sees the logout.
  try {
    deleteStoredLogin();
  } catch {
    // The token can be revoked all the same; the second try below says what is wrong.
  }
  let revoked = await revokeLogin(login);
  // Still there, or put back by a refresh that was storing its token at that moment
  const back = storedLogin();
  if (back && loginKey(back) === loginKey(login)) {
    deleteStoredLogin();
    revoked = (await revokeLogin(back)) && revoked;
  }
  io.print(
    revoked
      ? 'Logged out: the token was revoked and the stored login removed.'
      : 'Logged out: the stored login was removed, but the token could not be revoked at ' +
          (copied
            ? 'Factorial. Other users of this machine could read it: revoke the access of the ' +
              'application in Factorial, because a copy can be refreshed and goes on working.'
            : 'Factorial. It stops working within the hour unless it is refreshed, which nothing ' +
              'on this machine can do any more.')
  );
}

/** The status command: who writes are recorded under, without showing a credential */
export function describeLogin(): string {
  const lines: string[] = [];
  let mode: ReturnType<typeof getAuthMode>;
  try {
    mode = getAuthMode();
  } catch (error) {
    const stored = foundEnvSource('FACTORIAL_AUTH_MODE') && readStoredLogin();
    if (!stored || !(error instanceof ConfigurationError)) throw error;
    const readsWithKey = process.env.FACTORIAL_API_KEY && !foundEnvSource('FACTORIAL_API_KEY');
    return [
      `Logged in as ${who(stored)}.`,
      // A key from the environment is read with in every mode
      `Nothing can be ${readsWithKey ? 'written' : 'read or written'} at present. ${error.message}`,
      `Login file: ${tokenFilePath()}`,
    ].join('\n');
  }
  let login: StoredLogin | undefined;
  let unseen: string | undefined;
  try {
    login = readStoredLogin();
  } catch (error) {
    // This mode asks for no login, so it works all the same
    if (mode !== 'api_key' || !(error instanceof LoginUnseenError)) throw error;
    unseen = error.message;
  }
  const hasKey = Boolean(process.env.FACTORIAL_API_KEY);

  if (login && mode !== 'api_key') {
    lines.push(`Logged in as ${who(login)}.`);
    let refused: string | undefined;
    try {
      assertLoginDestinations(login);
    } catch (error) {
      if (!(error instanceof ConfigurationError)) throw error;
      refused = error.message;
    }
    let keyRefused: string | undefined;
    try {
      readLogin();
    } catch (error) {
      if (!(error instanceof ConfigurationError)) throw error;
      keyRefused = error.message;
    }
    if (keyRefused !== undefined) refused = [refused, keyRefused].filter(Boolean).join(' ');
    lines.push(
      refused === undefined
        ? 'Writes are recorded in Factorial under this user. Whether Factorial still accepts this login is not checked here.'
        : `Nothing can be ${hasKey && !keyRefused ? 'written' : 'read or written'} at present. ${refused}`
    );
    if (hasKey && !keyRefused) {
      lines.push('Reads use the company API key, which sees the whole company.');
    } else if (refused === undefined) {
      lines.push('Reads use the login too, and see what this user may see.');
    }
    if (login.scope) lines.push(`Scopes: ${login.scope}`);
  } else {
    if (login) {
      lines.push(`A login for ${who(login)} is stored but FACTORIAL_AUTH_MODE is api_key.`);
    } else {
      lines.push(unseen ? `${unseen} FACTORIAL_AUTH_MODE is api_key.` : 'Not logged in.');
    }
    if (mode === 'oauth') {
      lines.push(`Nothing can be written until you run \`${LOGIN_COMMAND}\`.`);
    } else if (hasKey) {
      lines.push(
        "Writes are recorded in Factorial under the company API key's account, not under " +
          (mode === 'api_key'
            ? 'you. A login is not used while FACTORIAL_AUTH_MODE is api_key.'
            : `you. Run \`${LOGIN_COMMAND}\` to have them recorded under your own user.`)
      );
    } else {
      lines.push(
        `No credential is configured. Set FACTORIAL_API_KEY or ${login ? 'use the login.' : `run \`${LOGIN_COMMAND}\`.`}${loginUnusedNote()}`
      );
    }
  }
  lines.push(`Login file: ${tokenFilePath()}`);
  return lines.join('\n');
}
