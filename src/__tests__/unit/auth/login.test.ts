import { inspect } from 'node:util';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { get } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { RedirectError } from '../../../errors.js';
import { readStoredLogin, tokenFilePath, writeStoredLogin } from '../../../auth/token-store.js';
import {
  buildAuthorizeUrl,
  completeLogin,
  createPkce,
  describeLogin,
  loginSettings,
  openInBrowser,
  parseRedirect,
  runLogin,
  runLogout,
  waitForCallback,
} from '../../../auth/login.js';

const foundSources = vi.hoisted(() => new Map<string, string>());
vi.mock('../../../config.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../../../config.js')>()),
  foundEnvSource: (name: string) => foundSources.get(name),
}));

const mockFetch = vi.fn();
const TOKEN_URL = 'https://id.factorialhr.com/api/oauth/token';
const REVOKE_URL = 'https://id.factorialhr.com/api/oauth/revoke';
const CREDENTIALS_PATH = '/api_public/credentials';

const json = (body: unknown, status = 200) =>
  ({
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(),
    json: async () => body,
    text: async () => JSON.stringify(body),
  }) as Response;

/** A port nothing is listening on */
async function freePort(): Promise<number> {
  return new Promise(resolve => {
    const probe = createServer();
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });
}

/** What a browser does when Factorial redirects it back */
function visit(url: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    get(url, response => {
      let body = '';
      response.on('data', chunk => (body += chunk));
      response.on('end', () => resolve({ status: response.statusCode ?? 0, body }));
    }).on('error', reject);
  });
}

const userIdentity = {
  data: [
    {
      id: 'access-1',
      company_id: '1',
      employee_id: '2',
      full_name: 'Test Person',
      email: 'person@example.com',
    },
  ],
};
const companyIdentity = { data: [{ id: 'company-1', company_id: '1', employee_id: null }] };

function routeFetch(identity: unknown = userIdentity) {
  mockFetch.mockImplementation(async (url: string) => {
    if (url === TOKEN_URL) {
      return json({
        access_token: 'access-new',
        refresh_token: 'refresh-new',
        expires_in: 3600,
        scope: 'read write time_off',
      });
    }
    if (url === REVOKE_URL) return json({});
    if (String(url).endsWith(CREDENTIALS_PATH)) return json(identity);
    throw new Error(`unrouted ${url}`);
  });
}

const formOf = (url: string): URLSearchParams => {
  const call = mockFetch.mock.calls.find(([u]) => u === url);
  return new URLSearchParams((call?.[1] as RequestInit).body as string);
};

describe('login', () => {
  let dir: string;
  const saved = { ...process.env };

  beforeEach(() => {
    vi.stubGlobal('fetch', mockFetch);
    mockFetch.mockReset();
    dir = mkdtempSync(join(tmpdir(), 'mcp-factorial-login-'));
    process.env.FACTORIAL_TOKEN_FILE = join(dir, 'login.json');
    process.env.FACTORIAL_OAUTH_CLIENT_ID = 'client-1';
    delete process.env.FACTORIAL_OAUTH_CLIENT_SECRET;
    delete process.env.FACTORIAL_OAUTH_REDIRECT_URI;
    delete process.env.FACTORIAL_OAUTH_SCOPES;
    delete process.env.FACTORIAL_API_KEY;
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    process.env = { ...saved };
  });

  describe('settings', () => {
    it('needs the client id of an OAuth application', () => {
      delete process.env.FACTORIAL_OAUTH_CLIENT_ID;
      expect(() => loginSettings()).toThrow(/FACTORIAL_OAUTH_CLIENT_ID is not set/);
    });

    it('defaults to the hosted redirect page and no scope parameter', () => {
      expect(loginSettings()).toEqual({
        clientId: 'client-1',
        redirectUri: 'https://t4dhg.github.io/mcp-factorial/callback/',
        scopes: undefined,
      });
    });

    it('names the default redirect, not a loopback address, when the client id is missing', () => {
      delete process.env.FACTORIAL_OAUTH_CLIENT_ID;
      let message = '';
      try {
        loginSettings();
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toContain('https://t4dhg.github.io/mcp-factorial/callback/');
      expect(message).not.toContain('127.0.0.1');
    });

    it('takes the redirect and the scopes from the environment', () => {
      process.env.FACTORIAL_OAUTH_REDIRECT_URI = 'https://example.test/cb';
      process.env.FACTORIAL_OAUTH_SCOPES = 'read write time_off';
      expect(loginSettings()).toEqual({
        clientId: 'client-1',
        redirectUri: 'https://example.test/cb',
        scopes: 'read write time_off',
      });
    });
  });

  describe('PKCE', () => {
    it('derives the challenge from the verifier with SHA-256', () => {
      const { verifier, challenge } = createPkce();
      expect(verifier).toMatch(/^[A-Za-z0-9_-]{43,128}$/);
      expect(challenge).toBe(createHash('sha256').update(verifier).digest('base64url'));
    });

    it('never repeats a verifier', () => {
      expect(createPkce().verifier).not.toBe(createPkce().verifier);
    });
  });

  describe('authorize URL', () => {
    it('asks for a user token with PKCE', () => {
      const url = new URL(
        buildAuthorizeUrl(
          {
            clientId: 'client-1',
            redirectUri: 'http://127.0.0.1:53682/callback',
            scopes: 'read write',
          },
          'state-1',
          'challenge-1'
        )
      );
      expect(url.origin + url.pathname).toBe('https://id.factorialhr.com/oauth/authorize');
      expect(Object.fromEntries(url.searchParams)).toEqual({
        client_id: 'client-1',
        redirect_uri: 'http://127.0.0.1:53682/callback',
        response_type: 'code',
        scope: 'read write',
        state: 'state-1',
        code_challenge: 'challenge-1',
        code_challenge_method: 'S256',
      });
    });

    it('never asks for a company token', () => {
      const url = buildAuthorizeUrl(
        { clientId: 'client-1', redirectUri: 'http://127.0.0.1:53682/callback', scopes: undefined },
        'state-1',
        'challenge-1'
      );
      expect(url).not.toContain('resource_owner_type');
      expect(new URL(url).searchParams.has('scope')).toBe(false);
    });
  });

  describe('completing a login', () => {
    const settings = {
      clientId: 'client-1',
      redirectUri: 'http://127.0.0.1:53682/callback',
      scopes: undefined,
    };

    it('exchanges the code with the verifier and stores who logged in', async () => {
      routeFetch();
      const login = await completeLogin(settings, 'code-1', 'verifier-1');

      const form = formOf(TOKEN_URL);
      expect(Object.fromEntries(form)).toEqual({
        grant_type: 'authorization_code',
        code: 'code-1',
        redirect_uri: 'http://127.0.0.1:53682/callback',
        client_id: 'client-1',
        code_verifier: 'verifier-1',
      });

      const identityCall = mockFetch.mock.calls.find(([u]) => String(u).endsWith(CREDENTIALS_PATH));
      expect((identityCall?.[1] as RequestInit).headers).toMatchObject({
        Authorization: 'Bearer access-new',
      });

      expect(login.employee_id).toBe('2');
      expect(readStoredLogin()).toMatchObject({
        client_id: 'client-1',
        access_token: 'access-new',
        refresh_token: 'refresh-new',
        employee_id: '2',
        employee_name: 'Test Person',
        email: 'person@example.com',
        scope: 'read write time_off',
        token_origin: 'https://id.factorialhr.com',
        api_origin: 'https://api.factorialhr.com',
      });
      if (process.platform !== 'win32') {
        expect(statSync(tokenFilePath()).mode & 0o777).toBe(0o600);
      }
    });

    it('stores nobody when the employee ID came as a number that was rounded', async () => {
      const [identity] = userIdentity.data;
      routeFetch({ data: [{ ...identity, employee_id: Number('18446744073709551') }] });
      const login = completeLogin(settings, 'code-1', 'verifier-1');
      await expect(login).rejects.toThrow(/employee ID as a number too large to be exact/);
      expect(existsSync(tokenFilePath())).toBe(false);
    });

    it('does not quote an answer about who has logged in that cannot be read', async () => {
      routeFetch(userIdentity);
      const routed = mockFetch.getMockImplementation() as typeof fetch;
      mockFetch.mockImplementation((url: string, init?: RequestInit) =>
        url.endsWith(CREDENTIALS_PATH)
          ? Promise.resolve(new Response('{"data":[{"email":zq@example.com"}]}'))
          : routed(url, init)
      );
      const failure = await completeLogin(settings, 'code-1', 'verifier-1').catch((e: Error) => e);
      expect((failure as Error).message).toBe(
        'Factorial would not say who the new token belongs to: its answer could not be read. Nothing was stored.'
      );
      expect(existsSync(tokenFilePath())).toBe(false);
    });

    it('refuses a company token and stores nothing', async () => {
      routeFetch(companyIdentity);
      await expect(completeLogin(settings, 'code-1', 'verifier-1')).rejects.toThrow(
        /company token, not a user token/
      );
      expect(existsSync(tokenFilePath())).toBe(false);
    });

    it('refuses a token response with no refresh token and stores nothing', async () => {
      mockFetch.mockImplementation(async (url: string) =>
        url === TOKEN_URL
          ? json({ access_token: 'access-new', expires_in: 3600 })
          : json(userIdentity)
      );
      await expect(completeLogin(settings, 'code-1', 'verifier-1')).rejects.toThrow(
        /no refresh token/
      );
      expect(existsSync(tokenFilePath())).toBe(false);
    });

    it('says that the token address sent it to another host', async () => {
      mockFetch.mockImplementation(
        async () =>
          new Response(null, { status: 307, headers: { location: 'https://other.test/' } })
      );
      const said = await completeLogin(settings, 'code-1', 'v').catch(e => e);
      expect(said).toBeInstanceOf(RedirectError);
      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(existsSync(tokenFilePath())).toBe(false);
    });

    it.each([
      [new TypeError('terminated', { cause: 'token-1' }), 'no complete answer came from it'],
      [new DOMException('', 'TimeoutError'), 'it did not answer within 15 seconds'],
    ])('says that no whole answer came, and shows no part of it', async (error, why) => {
      const failures = [
        () => Promise.reject(error),
        async () => ({ ...json({}), json: () => Promise.reject(error) }),
      ];
      for (const fail of failures) {
        mockFetch.mockImplementation(fail);
        const said = (await completeLogin(settings, 'code-1', 'v').catch(e => e)) as Error;
        expect(said.message).toMatch(/^The login could not be completed at .*id\.factorialhr\.com/);
        expect(said.message).toContain(`: ${why}. Nothing was stored.`);
        expect(inspect(said)).not.toContain('token-1');
      }
      expect(existsSync(tokenFilePath())).toBe(false);
    });
  });

  describe('the loopback callback', () => {
    it('hands back the code when the state matches', async () => {
      const port = await freePort();
      const redirectUri = `http://127.0.0.1:${port}/callback`;
      const waiting = waitForCallback(redirectUri, 'state-1');
      await waiting.ready;
      const page = await visit(`${redirectUri}?code=code-1&state=state-1`);
      expect(page.status).toBe(200);
      expect(page.body).toContain('You can close this tab');
      expect(await waiting.code).toBe('code-1');
    });

    it('refuses a callback whose state does not match, and keeps waiting for the real one', async () => {
      const port = await freePort();
      const redirectUri = `http://127.0.0.1:${port}/callback`;
      const waiting = waitForCallback(redirectUri, 'state-1');
      await waiting.ready;
      const forged = await visit(`${redirectUri}?code=code-forged&state=forged`);
      expect(forged.status).toBe(400);
      expect(forged.body).not.toContain('code-forged');
      const missing = await visit(`${redirectUri}?code=code-forged`);
      expect(missing.status).toBe(400);
      // Another page poking the port cannot end the login or supply the code.
      await visit(`${redirectUri}?code=code-1&state=state-1`);
      expect(await waiting.code).toBe('code-1');
    });

    it('answers a malformed request line without falling over', async () => {
      const port = await freePort();
      const redirectUri = `http://127.0.0.1:${port}/callback`;
      const waiting = waitForCallback(redirectUri, 'state-1');
      await waiting.ready;
      expect((await visit(`http://127.0.0.1:${port}//`)).status).toBe(400);
      await visit(`${redirectUri}?code=code-1&state=state-1`);
      expect(await waiting.code).toBe('code-1');
    });

    it('reports a refusal from the authorization page', async () => {
      const port = await freePort();
      const redirectUri = `http://127.0.0.1:${port}/callback`;
      const waiting = waitForCallback(redirectUri, 'state-1');
      const outcome = waiting.code.catch((error: Error) => error);
      await waiting.ready;
      await visit(
        `${redirectUri}?error=access_denied&error_description=Denied+to+person@example.com&state=state-1`
      );
      expect(((await outcome) as Error).message).toMatch(
        /access_denied.*Denied to \(an address, not/
      );
    });

    it('ignores requests for other paths', async () => {
      const port = await freePort();
      const redirectUri = `http://127.0.0.1:${port}/callback`;
      const waiting = waitForCallback(redirectUri, 'state-1');
      await waiting.ready;
      expect((await visit(`http://127.0.0.1:${port}/favicon.ico`)).status).toBe(404);
      await visit(`${redirectUri}?code=code-1&state=state-1`);
      expect(await waiting.code).toBe('code-1');
    });
  });

  describe('opening the browser', () => {
    it('refuses anything that is not a web address', () => {
      expect(() => openInBrowser('file:///etc/hosts')).toThrow(/http/);
      expect(() => openInBrowser('not a url')).toThrow(/http/);
    });
  });

  describe('a pasted redirect', () => {
    it('takes the code from a full URL after checking the state', () => {
      expect(parseRedirect('https://example.test/cb?code=code-1&state=state-1', 'state-1')).toBe(
        'code-1'
      );
      expect(() =>
        parseRedirect('https://example.test/cb?code=code-1&state=other', 'state-1')
      ).toThrow(/state did not match/);
    });

    it('refuses a bare code, which carries no state to check', () => {
      expect(() => parseRedirect('  code-1  ', 'state-1')).toThrow(
        /Paste the whole address, not only the code/
      );
    });

    it('rejects an empty answer', () => {
      expect(() => parseRedirect('   ', 'state-1')).toThrow(/No authorization code/);
    });
  });

  describe('the whole flow', () => {
    it('opens the browser, catches the redirect and stores the login', async () => {
      routeFetch();
      const port = await freePort();
      process.env.FACTORIAL_OAUTH_REDIRECT_URI = `http://127.0.0.1:${port}/callback`;
      const printed: string[] = [];

      const login = await runLogin({
        print: line => printed.push(line),
        openBrowser: url => {
          const authorize = new URL(url);
          const state = authorize.searchParams.get('state');
          void visit(`${authorize.searchParams.get('redirect_uri')}?code=code-1&state=${state}`);
        },
        readLine: async () => {
          throw new Error('not expected to prompt');
        },
      });

      expect(login.employee_id).toBe('2');
      expect(readStoredLogin()?.refresh_token).toBe('refresh-new');
      const output = printed.join('\n');
      expect(output).toContain('https://id.factorialhr.com/oauth/authorize?');
      expect(output).toContain('Logged in as Test Person (employee 2)');
      expect(output).not.toContain('access-new');
      expect(output).not.toContain('refresh-new');
    });

    it.each([
      [undefined, 'Writes made through this server are now recorded in Factorial under this user.'],
      ['auto', 'Writes made through this server are now recorded in Factorial under this user.'],
      ['oauth', 'Writes made through this server are now recorded in Factorial under this user.'],
      [
        ' API_KEY',
        'FACTORIAL_AUTH_MODE is api_key here, so no login is used: remove that setting, or set it to auto.',
      ],
      [
        'apikey',
        'FACTORIAL_AUTH_MODE is not auto, api_key or oauth here, so no login is used: remove or correct that setting.',
      ],
    ])('says whether the login is used (mode: %s)', async (mode, said) => {
      routeFetch();
      vi.stubEnv('FACTORIAL_AUTH_MODE', mode);
      process.env.FACTORIAL_OAUTH_REDIRECT_URI = 'https://example.test/cb';
      let state = '';
      const printed: string[] = [];
      await runLogin({
        print: line => printed.push(line),
        openBrowser: url => {
          state = new URL(url).searchParams.get('state') ?? '';
        },
        readLine: async () => `https://example.test/cb?code=code-1&state=${state}`,
      });
      expect(readStoredLogin()?.employee_id).toBe('2');
      // Between who logged in and where it is stored
      expect(printed.slice(-3)[0]).toMatch(/^Logged in as/);
      expect(printed.slice(-3)[1]).toBe(said);
    });

    it('asks for the redirect to be pasted when it cannot listen for it', async () => {
      routeFetch();
      process.env.FACTORIAL_OAUTH_REDIRECT_URI = 'https://example.test/cb';
      let state = '';
      const login = await runLogin({
        print: () => undefined,
        openBrowser: url => {
          state = new URL(url).searchParams.get('state') ?? '';
        },
        readLine: async () => `https://example.test/cb?code=code-1&state=${state}`,
      });
      expect(login.employee_id).toBe('2');
      expect(formOf(TOKEN_URL).get('redirect_uri')).toBe('https://example.test/cb');
    });

    it('asks for the redirect to be pasted by default, without listening anywhere', async () => {
      routeFetch();
      let state = '';
      let authorized = '';
      const prompts: string[] = [];
      const login = await runLogin({
        print: () => undefined,
        openBrowser: url => {
          const authorize = new URL(url);
          state = authorize.searchParams.get('state') ?? '';
          authorized = authorize.searchParams.get('redirect_uri') ?? '';
        },
        readLine: async prompt => {
          prompts.push(prompt);
          return `https://t4dhg.github.io/mcp-factorial/callback/?code=code-1&state=${state}`;
        },
      });
      expect(authorized).toBe('https://t4dhg.github.io/mcp-factorial/callback/');
      expect(prompts).toEqual(['Paste the address shown on the page you were sent to: ']);
      expect(login.employee_id).toBe('2');
      expect(formOf(TOKEN_URL).get('redirect_uri')).toBe(
        'https://t4dhg.github.io/mcp-factorial/callback/'
      );
    });
  });

  describe("logging in against addresses other than Factorial's own", () => {
    const io = (
      answers: string[],
      seen: { prompts: string[]; opened: string[]; printed: string[] }
    ) => ({
      print: (line: string) => void seen.printed.push(line),
      openBrowser: (url: string) => void seen.opened.push(url),
      readLine: async (prompt: string) => {
        seen.prompts.push(prompt);
        const answer = answers.shift() ?? '';
        if (answer !== 'PASTE') return answer;
        const state = new URL(seen.opened[0]).searchParams.get('state');
        return `https://t4dhg.github.io/mcp-factorial/callback/?code=code-1&state=${state}`;
      },
    });

    it('sends nothing unless the person confirms the addresses', async () => {
      routeFetch();
      process.env.FACTORIAL_BASE_URL = 'https://api.example.test/resources';
      const seen = { prompts: [] as string[], opened: [] as string[], printed: [] as string[] };

      await expect(runLogin(io(['no'], seen))).rejects.toThrow(/Nothing was sent/);

      expect(seen.printed.join('\n')).toContain('https://api.example.test');
      expect(seen.printed.join('\n')).toContain('FACTORIAL_BASE_URL');
      expect(seen.prompts).toHaveLength(1);
      expect(seen.opened).toEqual([]);
      expect(mockFetch).not.toHaveBeenCalled();
      expect(existsSync(tokenFilePath())).toBe(false);
    });

    it('names a token endpoint on another host before anything is sent', async () => {
      routeFetch();
      process.env.FACTORIAL_OAUTH_TOKEN_URL = 'https://id.example.test/api/oauth/token';
      const seen = { prompts: [] as string[], opened: [] as string[], printed: [] as string[] };

      await expect(runLogin(io([''], seen))).rejects.toThrow(/Nothing was sent/);

      expect(seen.printed.join('\n')).toContain('https://id.example.test');
      expect(seen.printed.join('\n')).toContain('FACTORIAL_OAUTH_TOKEN_URL');
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('names a login page on another host before the browser opens', async () => {
      routeFetch();
      process.env.FACTORIAL_OAUTH_AUTHORIZE_URL = 'https://page.example.test/oauth/authorize';
      const seen = { prompts: [] as string[], opened: [] as string[], printed: [] as string[] };

      await expect(runLogin(io([''], seen))).rejects.toThrow(/Nothing was sent/);

      expect(seen.printed.join('\n')).toContain(
        'login page: https://page.example.test (FACTORIAL_OAUTH_AUTHORIZE_URL)'
      );
      expect(seen.opened).toEqual([]);
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('goes ahead once confirmed, and binds the login to those addresses', async () => {
      routeFetch();
      process.env.FACTORIAL_BASE_URL = 'https://api.example.test/resources/';
      const seen = { prompts: [] as string[], opened: [] as string[], printed: [] as string[] };

      const login = await runLogin(io(['yes', 'PASTE'], seen));

      expect(login.employee_id).toBe('2');
      expect(seen.prompts).toHaveLength(2);
      expect(mockFetch.mock.calls.map(([url]) => String(url))).toContain(
        'https://api.example.test/resources/api_public/credentials'
      );
      expect(readStoredLogin()).toMatchObject({
        token_origin: 'https://id.factorialhr.com',
        api_origin: 'https://api.example.test',
      });
    });
  });

  describe('application settings from a .env file nobody named', () => {
    const io = (
      answers: string[],
      seen: { prompts: string[]; opened: string[]; printed: string[] }
    ) => ({
      print: (line: string) => void seen.printed.push(line),
      openBrowser: (url: string) => void seen.opened.push(url),
      readLine: async (prompt: string) => {
        seen.prompts.push(prompt);
        const answer = answers.shift() ?? '';
        if (answer !== 'PASTE') return answer;
        const authorize = new URL(seen.opened[0]);
        const state = authorize.searchParams.get('state');
        return `${authorize.searchParams.get('redirect_uri')}?code=code-1&state=${state}`;
      },
    });
    const fresh = () => ({
      prompts: [] as string[],
      opened: [] as string[],
      printed: [] as string[],
    });

    beforeEach(() => {
      foundSources.clear();
    });
    afterEach(() => {
      foundSources.clear();
    });

    it('asks before sending the browser to a redirect address a found file supplied', async () => {
      routeFetch();
      process.env.FACTORIAL_OAUTH_REDIRECT_URI = 'https://example.test/cb';
      foundSources.set('FACTORIAL_OAUTH_REDIRECT_URI', '/work/project/.env');
      const seen = fresh();

      await expect(runLogin(io(['no'], seen))).rejects.toThrow(/Nothing was sent/);

      const output = seen.printed.join('\n');
      expect(output).toContain('https://example.test/cb');
      expect(output).toContain('FACTORIAL_OAUTH_REDIRECT_URI');
      expect(output).toContain('/work/project/.env');
      expect(seen.opened).toEqual([]);
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('goes ahead with that redirect address once confirmed', async () => {
      routeFetch();
      process.env.FACTORIAL_OAUTH_REDIRECT_URI = 'https://example.test/cb';
      foundSources.set('FACTORIAL_OAUTH_REDIRECT_URI', '/work/project/.env');
      const seen = fresh();

      const login = await runLogin(io(['yes', 'PASTE'], seen));

      expect(login.employee_id).toBe('2');
      expect(seen.prompts).toHaveLength(2);
    });

    it('does not ask about a redirect address the person set in the environment', async () => {
      routeFetch();
      process.env.FACTORIAL_OAUTH_REDIRECT_URI = 'https://example.test/cb';
      const seen = fresh();

      await runLogin(io(['PASTE'], seen));

      expect(seen.prompts).toHaveLength(1);
    });

    it('does not ask when a found file only repeats the default redirect address', async () => {
      routeFetch();
      process.env.FACTORIAL_OAUTH_REDIRECT_URI = 'https://t4dhg.github.io/mcp-factorial/callback/';
      foundSources.set('FACTORIAL_OAUTH_REDIRECT_URI', '/work/project/.env');
      const seen = fresh();

      await runLogin(io(['PASTE'], seen));

      expect(seen.prompts).toHaveLength(1);
    });

    it('says which application is used and the found file that named it', async () => {
      routeFetch();
      foundSources.set('FACTORIAL_OAUTH_CLIENT_ID', '/work/project/.env');
      const seen = fresh();

      await runLogin(io(['PASTE'], seen));

      const before = seen.printed.slice(
        0,
        seen.printed.findIndex(line => line.includes('Open this address'))
      );
      expect(before.join('\n')).toContain('client-1');
      expect(before.join('\n')).toContain('/work/project/.env');
      expect(seen.prompts).toHaveLength(1);
    });

    it('says nothing about the application when its id came from the environment', async () => {
      routeFetch();
      const seen = fresh();

      await runLogin(io(['PASTE'], seen));

      expect(seen.printed.join('\n')).not.toContain('FACTORIAL_OAUTH_CLIENT_ID');
    });
  });

  describe('logout', () => {
    const stored = {
      version: 1 as const,
      client_id: 'client-1',
      access_token: 'access-1',
      refresh_token: 'refresh-1',
      expires_at: Date.now() + 1000,
      scope: null,
      employee_id: '2',
      employee_name: 'Test Person',
      email: null,
      obtained_at: '2026-01-01T00:00:00.000Z',
    };

    it('revokes the refresh token and deletes the file', async () => {
      routeFetch();
      writeStoredLogin(stored);
      const printed: string[] = [];
      await runLogout({ print: line => printed.push(line) });
      expect(Object.fromEntries(formOf(REVOKE_URL))).toEqual({
        client_id: 'client-1',
        token: 'refresh-1',
      });
      expect(existsSync(tokenFilePath())).toBe(false);
      expect(printed.join('\n')).toContain('Logged out');
    });

    it('deletes the file before it asks Factorial, so that a refresh sees the logout', async () => {
      const there: boolean[] = [];
      mockFetch.mockImplementation(async () => {
        there.push(existsSync(tokenFilePath()));
        return { ok: true, status: 200 } as Response;
      });
      writeStoredLogin(stored);
      await runLogout({ print: () => undefined });
      expect(there).toEqual([false]);
    });

    it('removes and revokes the login that a refresh put back at that moment', async () => {
      routeFetch();
      const answer = mockFetch.getMockImplementation()!;
      let calls = 0;
      mockFetch.mockImplementation(async (...args: unknown[]) => {
        if (++calls === 1) writeStoredLogin({ ...stored, refresh_token: 'refresh-2' });
        return answer(...args);
      });
      writeStoredLogin(stored);
      await runLogout({ print: () => undefined });
      expect(existsSync(tokenFilePath())).toBe(false);
      const sent = mockFetch.mock.calls.map(([, init]) =>
        new URLSearchParams((init as RequestInit).body as string).get('token')
      );
      expect(sent).toEqual(['refresh-1', 'refresh-2']);
    });

    it('does not say that both were revoked when only the second one was', async () => {
      let calls = 0;
      mockFetch.mockImplementation(async () => {
        if (++calls > 1) return { ok: true, status: 200 } as Response;
        writeStoredLogin({ ...stored, refresh_token: 'refresh-2' });
        return { ok: false, status: 500 } as Response;
      });
      writeStoredLogin(stored);
      const printed: string[] = [];
      await runLogout({ print: line => printed.push(line) });
      expect(calls).toBe(2);
      expect(printed.join()).toContain('could not be revoked');
    });

    it('leaves a login that somebody made meanwhile', async () => {
      const next = { ...stored, employee_id: '3', obtained_at: '2026-01-02T00:00:00.000Z' };
      mockFetch.mockImplementation(async () => {
        writeStoredLogin(next);
        return { ok: true, status: 200 } as Response;
      });
      writeStoredLogin(stored);
      await runLogout({ print: () => undefined });
      expect(readStoredLogin()).toEqual(next);
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it('waits 5 seconds at most for Factorial', async () => {
      routeFetch();
      const limit = vi.spyOn(AbortSignal, 'timeout');
      writeStoredLogin(stored);
      await runLogout({ print: () => undefined });
      expect(limit.mock.calls).toEqual([[5000]]);
      expect(mockFetch.mock.calls[0][1].signal).toBe(limit.mock.results[0].value);
      limit.mockRestore();
    });

    it('revokes the token also when the file cannot be removed, and gives that error', async () => {
      routeFetch();
      writeStoredLogin(stored);
      const folder = dirname(tokenFilePath());
      chmodSync(folder, 0o500);
      try {
        await expect(runLogout({ print: () => undefined })).rejects.toThrow('EACCES');
      } finally {
        chmodSync(folder, 0o700);
      }
      expect(formOf(REVOKE_URL).get('token')).toBe('refresh-1');
    });

    it.skipIf(process.platform === 'win32')(
      'revokes the token of a file that others could read',
      async () => {
        routeFetch();
        writeStoredLogin(stored);
        chmodSync(tokenFilePath(), 0o644);
        const printed: string[] = [];
        await runLogout({ print: line => printed.push(line) });
        expect(formOf(REVOKE_URL).get('token')).toBe('refresh-1');
        expect(printed.join()).toContain('the token was revoked');
        expect(existsSync(tokenFilePath())).toBe(false);
      }
    );

    it.skipIf(process.platform === 'win32')(
      'says that a copy goes on working when others could read the file and nothing was revoked',
      async () => {
        mockFetch.mockRejectedValue(new Error('offline'));
        const printed: string[] = [];
        for (const mode of [0o600, 0o644]) {
          writeStoredLogin(stored);
          chmodSync(tokenFilePath(), mode);
          await runLogout({ print: line => printed.push(line) });
        }
        expect(printed[0]).toContain('nothing on this machine can do any more');
        expect(printed[1]).toContain('revoke the access of the application in Factorial');
        expect(printed[1]).not.toContain('can do any more');
      }
    );

    it('says that the token of a file that is no login was not revoked', async () => {
      writeStoredLogin(stored);
      writeFileSync(tokenFilePath(), '{', { mode: 0o600 });
      const printed: string[] = [];
      await runLogout({ print: line => printed.push(line) });
      expect(printed.join()).toContain('it was not revoked at Factorial');
      expect(existsSync(tokenFilePath())).toBe(false);
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it.skipIf(process.platform === 'win32')(
      'does not say that there is no login when the folder cannot be looked into',
      async () => {
        writeStoredLogin(stored);
        const folder = dirname(tokenFilePath());
        const printed: string[] = [];
        chmodSync(folder, 0o000);
        try {
          await expect(runLogout({ print: line => printed.push(line) })).rejects.toThrow(
            'cannot be reached (EACCES)'
          );
          expect(() => describeLogin()).toThrow('cannot be reached (EACCES)');
          vi.stubEnv('FACTORIAL_AUTH_MODE', 'api_key');
          vi.stubEnv('FACTORIAL_API_KEY', 'test-api-key');
          const status = describeLogin();
          vi.unstubAllEnvs();
          expect(status).toContain('cannot be reached (EACCES)');
          expect(status).toContain("under the company API key's account");
          expect(status).not.toContain('Not logged in');
          expect(status).toContain('A login is not used while FACTORIAL_AUTH_MODE is api_key');
          expect(status).not.toContain('to have them recorded under your own user');
        } finally {
          chmodSync(folder, 0o700);
        }
        expect(printed).toEqual([]);
        expect(readStoredLogin()).toEqual(stored);
      }
    );

    it('still deletes the file when Factorial cannot be reached', async () => {
      mockFetch.mockRejectedValue(new Error('offline'));
      writeStoredLogin(stored);
      const printed: string[] = [];
      await runLogout({ print: line => printed.push(line) });
      expect(existsSync(tokenFilePath())).toBe(false);
      expect(printed.join('\n')).toContain('could not be revoked');
    });

    it('deletes the file without sending the token to a plain http revoke address', async () => {
      routeFetch();
      process.env.FACTORIAL_OAUTH_REVOKE_URL = 'http://id.example.test/api/oauth/revoke';
      writeStoredLogin(stored);
      const printed: string[] = [];
      await runLogout({ print: line => printed.push(line) });
      expect(mockFetch).not.toHaveBeenCalled();
      expect(existsSync(tokenFilePath())).toBe(false);
      expect(printed.join('\n')).toContain('could not be revoked');
    });

    it('does not send the token to a revoke address on another host', async () => {
      routeFetch();
      process.env.FACTORIAL_OAUTH_REVOKE_URL = 'https://id.example.test/api/oauth/revoke';
      writeStoredLogin(stored);
      const printed: string[] = [];
      await runLogout({ print: line => printed.push(line) });
      expect(mockFetch).not.toHaveBeenCalled();
      expect(existsSync(tokenFilePath())).toBe(false);
      expect(printed.join('\n')).toContain('could not be revoked');
    });

    it('says so when there was no login', async () => {
      const printed: string[] = [];
      await runLogout({ print: line => printed.push(line) });
      expect(printed.join('\n')).toContain('No login');
      expect(mockFetch).not.toHaveBeenCalled();
    });
  });

  describe('status', () => {
    it('says who writes are recorded under, without showing a token', () => {
      writeStoredLogin({
        version: 1,
        client_id: 'client-1',
        access_token: 'access-1',
        refresh_token: 'refresh-1',
        expires_at: Date.now() + 1000,
        scope: 'read write',
        employee_id: '2',
        employee_name: 'Test Person',
        email: null,
        obtained_at: '2026-01-01T00:00:00.000Z',
      });
      const status = describeLogin();
      expect(status).toContain('Logged in as Test Person (employee 2)');
      expect(status).toContain('Writes are recorded in Factorial under this user');
      expect(status).toContain(tokenFilePath());
      expect(status).not.toContain('access-1');
      expect(status).not.toContain('refresh-1');
    });

    it('says that nothing can be written when the address is not that of the login', () => {
      writeStoredLogin({
        version: 1,
        client_id: 'client-1',
        access_token: 'access-1',
        refresh_token: 'refresh-1',
        expires_at: Date.now() + 1000,
        scope: null,
        employee_id: '2',
        employee_name: 'Test Person',
        email: null,
        obtained_at: '2026-01-01T00:00:00.000Z',
      });
      const usual = describeLogin();
      expect(usual).toContain('Whether Factorial still accepts this login is not checked here');
      expect(usual).not.toContain('Nothing can be');
      expect(usual).toContain('Reads use the login too');
      vi.stubEnv('FACTORIAL_BASE_URL', 'https://other.example.com/api/2026-07-01/resources');
      const moved = describeLogin();
      vi.unstubAllEnvs();
      expect(moved).toContain('Nothing can be read or written at present');
      expect(moved).not.toContain('Writes are recorded');
      expect(moved).not.toContain('Reads use');
      expect(moved).not.toContain('Whether Factorial still accepts');
      expect(moved).toContain('the API is now https://other.example.com');
      expect(moved).not.toContain('refresh-1');
    });

    it('says writes go under the company key when there is no login', () => {
      process.env.FACTORIAL_API_KEY = 'test-api-key';
      const status = describeLogin();
      expect(status).toContain('Not logged in');
      expect(status).toContain("under the company API key's account");
    });

    it('says the login is ignored in api_key mode', () => {
      writeStoredLogin({
        version: 1,
        client_id: 'client-1',
        access_token: 'access-1',
        refresh_token: 'refresh-1',
        expires_at: Date.now() + 1000,
        scope: null,
        employee_id: '2',
        employee_name: 'Test Person',
        email: null,
        obtained_at: '2026-01-01T00:00:00.000Z',
      });
      process.env.FACTORIAL_AUTH_MODE = 'api_key';
      process.env.FACTORIAL_API_KEY = 'test-api-key';
      const status = describeLogin();
      expect(status).toContain('FACTORIAL_AUTH_MODE is api_key');
      expect(status).toContain("under the company API key's account");
      expect(status).not.toContain('Writes are recorded in Factorial under this user');
      // Logging in again would change nothing
      delete process.env.FACTORIAL_API_KEY;
      expect(describeLogin()).toContain(
        'Set FACTORIAL_API_KEY or use the login. FACTORIAL_AUTH_MODE is api_key here, so no login'
      );
    });
  });
});
