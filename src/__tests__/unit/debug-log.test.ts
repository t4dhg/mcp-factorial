import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  clearCache,
  createEmployee,
  downloadDocument,
  downloadEmployeePayslips,
  listTeams,
  terminateEmployee,
} from '../../api.js';
import { auditLogger } from '../../audit.js';
import { readStoredLogin, writeStoredLogin } from '../../auth/token-store.js';
import { requestToken } from '../../auth/user-token.js';
import { debug, getApiKey } from '../../config.js';
import { clearOAuth2Cache, getOAuth2AccessToken } from '../../oauth.js';

/** Everything a person typed or Factorial holds about them in these tests */
const PRIVATE = /invented|1990-02-03/i;

describe('the debug log', () => {
  let answer: () => Response;
  let written: string[];

  beforeEach(() => {
    clearCache();
    auditLogger.clear();
    written = [];
    vi.stubEnv('DEBUG', 'true');
    vi.stubEnv('FACTORIAL_API_KEY', 'test-key');
    vi.stubEnv('FACTORIAL_MAX_RETRIES', '2');
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      written.push(args.map(String).join(' '));
    });
    for (const stream of [process.stderr, process.stdout]) {
      vi.spyOn(stream, 'write').mockImplementation((chunk: unknown) => {
        written.push(String(chunk));
        return true;
      });
    }
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => answer())
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const json =
    (body: unknown, status = 200) =>
    () =>
      new Response(JSON.stringify(body), { status });

  const person = {
    first_name: 'Invented',
    last_name: 'Invented-Name',
    email: 'invented@example.com',
    birthday_on: '1990-02-03',
  };

  it('names the fields of a new employee, without their values', async () => {
    answer = json({ id: '2', full_name: 'Invented Name', ...person });
    await createEmployee(person);

    const log = written.join('\n');
    expect(log).toContain('[AUDIT] SUCCESS CREATE employee');
    for (const field of Object.keys(person)) expect(log).toContain(`"${field}"`);
    expect(log).not.toMatch(PRIVATE);
  });

  it('names the fields Factorial refused, without its text', async () => {
    answer = json(
      { errors: { email: ['is taken'], base: ['invented@example.com is taken'] } },
      422
    );
    await expect(createEmployee(person)).rejects.toThrow('invented@example.com is taken');

    const log = written.join('\n');
    expect(log).toContain('API error (422)');
    const audit = written.find(line => line.includes('[AUDIT] FAILED CREATE employee'));
    expect(audit).toContain('"email"');
    expect(log).not.toMatch(PRIVATE);
  });

  it('does not hold the reason of a termination', async () => {
    answer = json({ id: '2', full_name: 'Invented Name', terminated_on: '2026-03-31' });
    await terminateEmployee(2, '2026-03-31', 'Invented reason');

    const log = written.join('\n');
    expect(log).toContain('[AUDIT] SUCCESS TERMINATE employee #2');
    expect(log).toContain('"reason"');
    expect(log).not.toMatch(PRIVATE);
  });

  it('does not hold the name of a downloaded document', async () => {
    const folder = mkdtempSync(path.join(tmpdir(), 'debug-log-'));
    vi.stubEnv('FACTORIAL_OAUTH_CLIENT_ID', 'client');
    vi.stubEnv('FACTORIAL_OAUTH_CLIENT_SECRET', 'secret');
    vi.stubEnv('FACTORIAL_OAUTH_REFRESH_TOKEN', 'refresh');
    vi.mocked(fetch).mockImplementation(async input => {
      const url = String(input);
      if (url.includes('/oauth/token')) {
        return json({ access_token: 'access', refresh_token: 'refresh', expires_in: 3600 })();
      }
      if (url.includes('download_urls')) {
        return json([{ id: '7', url: 'https://files.example.com/signed-invented' }])();
      }
      return new Response('%PDF');
    });
    try {
      await downloadDocument({ id: 7, filename: 'Invented Name.pdf' } as never, folder);
      expect(readdirSync(folder)).toEqual(['Invented Name.pdf']);
    } finally {
      rmSync(folder, { recursive: true });
    }

    const log = written.join('\n');
    expect(log).toContain('Downloaded document 7');
    expect(log).not.toMatch(PRIVATE);
    expect(log).not.toContain(folder);
  });

  it('says why it tries again, without the text of the answer', async () => {
    vi.useFakeTimers();
    answer = () => new Response('Invented Name could not be read', { status: 500 });
    const reading = expect(listTeams()).rejects.toThrow();
    await vi.runAllTimersAsync();
    await reading;

    const log = written.join('\n');
    expect(log).toMatch(/Retry attempt 1\/2 .*ServerError/s);
    expect(log).not.toMatch(PRIVATE);
  });

  it('keeps the values and the error in memory, where nothing outside the process reads them', async () => {
    answer = json(
      { errors: { email: ['is taken'], base: ['invented@example.com is taken'] } },
      422
    );
    await expect(createEmployee(person)).rejects.toThrow();

    const [entry] = auditLogger.getRecentLogs(1);
    expect(entry.changes?.email).toEqual({ to: 'invented@example.com' });
    expect(entry.error).toContain('invented@example.com is taken');
    expect(entry.errorType).toBe('UnprocessableEntityError');
  });

  it('does not hold the reason a payslip could not be downloaded', async () => {
    const folder = mkdtempSync(path.join(tmpdir(), 'debug-log-'));
    vi.stubEnv('FACTORIAL_OAUTH_CLIENT_ID', 'client');
    vi.stubEnv('FACTORIAL_OAUTH_CLIENT_SECRET', 'secret');
    vi.stubEnv('FACTORIAL_OAUTH_REFRESH_TOKEN', 'refresh');
    const payslip = (id: string) => ({
      id,
      folder_id: '1',
      employee_id: '2',
      filename: `Invented payslip ${id}.pdf`,
      content_type: 'application/pdf',
      is_payslip: true,
    });
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('/oauth/token')) {
        return json({ access_token: 'access', refresh_token: 'refresh', expires_in: 3600 })();
      }
      if (url.includes('download_urls')) {
        return String(init?.body).includes('"7"')
          ? json([{ id: '7', url: 'https://files.example.com/signed-invented' }])()
          : json({ errors: ['Invented Name has no access'] }, 422)();
      }
      if (url.includes('files.example.com')) return new Response('%PDF');
      if (url.includes('/documents/folders')) {
        return json({
          data: [{ id: '1', name: 'Nómina', parent_folder_id: null }],
          meta: { has_next_page: false },
        })();
      }
      return json({ data: [payslip('7'), payslip('8')], meta: { has_next_page: false } })();
    });
    try {
      const { downloaded, failures } = await downloadEmployeePayslips(2, folder);
      expect(downloaded).toHaveLength(1);
      expect(failures.join()).toContain('Invented Name has no access');
    } finally {
      rmSync(folder, { recursive: true });
    }

    const log = written.join('\n');
    expect(log).toContain('Failed to download payslip 8');
    expect(log).toContain('Partial payslip download');
    expect(log).not.toMatch(PRIVATE);
  });

  it('holds no key, token, secret or signed address of a read, a write, two refreshes and a download', async () => {
    const folder = mkdtempSync(path.join(tmpdir(), 'debug-log-'));
    vi.stubEnv('FACTORIAL_API_KEY', 'sentinel-api-key');
    vi.stubEnv('FACTORIAL_OAUTH_CLIENT_ID', 'client');
    vi.stubEnv('FACTORIAL_OAUTH_CLIENT_SECRET', 'sentinel-client-secret');
    vi.stubEnv('FACTORIAL_OAUTH_REFRESH_TOKEN', 'sentinel-first-refresh');
    vi.stubEnv('FACTORIAL_TOKEN_FILE', path.join(folder, 'login.json'));
    const sent: string[] = [];
    let refreshes = 0;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      const headers = [...new Headers(init?.headers).values()];
      sent.push([url, ...headers, String(init?.body ?? '')].join(' '));
      if (url.includes('/oauth/token')) {
        refreshes += 1;
        return json({
          access_token: `sentinel-access-${refreshes}`,
          refresh_token: `sentinel-refresh-${refreshes}`,
          expires_in: 3600,
          scope: 'documents',
        })();
      }
      if (url.includes('download_urls')) {
        return json([{ id: '7', url: 'https://files.example.com/a?sentinel-signature' }])();
      }
      if (url.includes('files.example.com')) return new Response('%PDF');
      return init?.method === 'POST'
        ? json({ id: '2', full_name: 'Invented Name', ...person })()
        : json({ data: [], meta: { has_next_page: false } })();
    });
    const file = { id: 7, filename: 'a.pdf' } as never;
    try {
      // Under the key alone, with the older route for downloads
      clearOAuth2Cache();
      await listTeams();
      await createEmployee(person);
      await downloadDocument(file, folder);
      // As the person who logged in, whose token has run out
      writeStoredLogin({
        version: 1,
        client_id: 'client',
        access_token: 'sentinel-old-access',
        refresh_token: 'sentinel-old-refresh',
        expires_at: Date.now() - 1,
        scope: null,
        employee_id: '2',
        employee_name: null,
        email: null,
        obtained_at: '2026-01-01T00:00:00Z',
      });
      await createEmployee(person);
      await downloadDocument(file, folder);
    } finally {
      clearOAuth2Cache();
      rmSync(folder, { recursive: true });
    }

    // Each was in use, or its absence from the log would say nothing
    const used = sent.join('\n');
    for (const secret of [
      'api-key',
      'client-secret',
      'first-refresh',
      'access-1',
      'old-refresh',
      'access-2',
      'signature',
    ]) {
      expect(used).toContain(`sentinel-${secret}`);
    }
    const log = written.join('\n');
    expect(log).toContain('OAuth2 access token refreshed');
    expect(log).toContain('Refreshing the user access token');
    expect(log).toContain('Downloaded document 7');
    expect(log).not.toContain('sentinel');
  });

  it('takes a credential out of a line that holds one by mistake, before it is even sent', () => {
    const folder = mkdtempSync(path.join(tmpdir(), 'debug-log-'));
    vi.stubEnv('FACTORIAL_API_KEY', 'mistake-api-key');
    vi.stubEnv('FACTORIAL_TOKEN_FILE', path.join(folder, 'login.json'));
    try {
      writeStoredLogin({
        version: 1,
        client_id: 'client',
        access_token: 'mistake-access',
        refresh_token: 'mistake-refresh',
        expires_at: Date.now() + 3_600_000,
        scope: null,
        employee_id: '2',
        employee_name: null,
        email: null,
        obtained_at: '2026-01-01T00:00:00Z',
      });
      debug(`GET with ${getApiKey()}`, { headers: { 'x-api-key': getApiKey() } });
      debug('The login', readStoredLogin());
    } finally {
      rmSync(folder, { recursive: true });
    }
    const log = written.join('\n');
    expect(log).toContain('GET with [credential]');
    expect(log).toContain('"access_token": "[credential]"');
    expect(log).toContain('"client_id": "client"');
    expect(log).not.toContain('mistake-');
  });

  it('does not fail on data that JSON cannot hold', () => {
    vi.stubEnv('FACTORIAL_API_KEY', 'mistake-api-key');
    getApiKey();
    expect(() => debug('A function', () => 1)).not.toThrow();
    expect(written.join()).toContain('A function');
  });

  it('takes out a token that was only received', async () => {
    const tokens = { access_token: 'received-access', refresh_token: 'received-refresh' };
    answer = json({ ...tokens, expires_in: 3600 });
    debug('Before', tokens);
    expect(written.join()).toContain('received-access');
    written = [];
    await requestToken({ grant_type: 'authorization_code', code: 'received-code' });
    debug('After', { ...tokens, code: 'received-code' });
    expect(written.join()).toContain('After');
    expect(written.join()).not.toContain('received-');
  });

  it('takes out a token of the older route that was only received', async () => {
    vi.stubEnv('FACTORIAL_OAUTH_CLIENT_ID', 'client');
    vi.stubEnv('FACTORIAL_OAUTH_CLIENT_SECRET', 'client-secret');
    vi.stubEnv('FACTORIAL_OAUTH_REFRESH_TOKEN', 'first-refresh');
    clearOAuth2Cache();
    const tokens = { access_token: 'older-access', refresh_token: 'older-refresh' };
    answer = json({ ...tokens, expires_in: 3600 });
    await getOAuth2AccessToken();
    clearOAuth2Cache();
    debug('After', tokens);
    expect(written.join()).toContain('After');
    expect(written.join()).not.toContain('older-');
  });

  it('is the only thing that prints, apart from the commands and an error at the start', () => {
    const src = path.resolve(import.meta.dirname, '../..');
    const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter(
      file => file.endsWith('.ts') && !file.includes('__tests__')
    );
    expect(files.length).toBeGreaterThan(50);
    const prints = files.flatMap(file =>
      readFileSync(path.join(src, file), 'utf8')
        .split('\n')
        .filter(line =>
          /\bconsole\b|\bstd(out|err)\b|\bwriteSync\(\s*[12]\b|util.*(debuglog|inspect)/.test(line)
        )
        .filter(line => !/^\s*(\/\/|\/?\*)/.test(line))
        .map(line => `${file.replaceAll(path.sep, '/')}: ${line.trim()}`)
    );
    expect(prints.sort()).toEqual([
      'cli.ts: output: Writable = process.stdout',
      'cli.ts: process.stdout.write(`${line}\\n`);',
      'config.ts: console.error(...parts.map(withoutCredentials));',
      // Turns what dotenv prints to the other output, for as long as it reads a file
      'config.ts: console.log = console.error;',
      'config.ts: console.log = log;',
      'config.ts: const { log } = console;',
      'tools/index.ts: console.error(`Fatal error: ${withoutCredentials(reason)}`);',
      // Prints nothing: the client can no longer read
      "tools/index.ts: process.stdout.on('error', shutDown);",
      "tools/index.ts: process.stdout.write('', () => process.exit(code));",
      "tools/index.ts: setImmediate(() => process.stdout.write('', exit))",
    ]);
  });

  it.each([
    ['is not https', 'http://files.example.com/a?signed-address'],
    ['cannot be reached', 'https://files.example.com/a?signed-address'],
  ])('holds no signed address that %s', async (_, url) => {
    const folder = mkdtempSync(path.join(tmpdir(), 'debug-log-'));
    vi.stubEnv('FACTORIAL_OAUTH_CLIENT_ID', 'client');
    vi.stubEnv('FACTORIAL_OAUTH_CLIENT_SECRET', 'client-secret');
    vi.stubEnv('FACTORIAL_OAUTH_REFRESH_TOKEN', 'first-refresh');
    clearOAuth2Cache();
    vi.mocked(fetch).mockImplementation(async input => {
      if (String(input).includes('/oauth/token'))
        return json({ access_token: 'access', refresh_token: 'refresh', expires_in: 3600 })();
      if (String(input).includes('download_urls')) return json([{ id: '7', url }])();
      throw new TypeError(`fetch failed: ${String(input)}`);
    });
    try {
      const file = { id: 7, filename: 'a.pdf' } as never;
      const failed = await downloadDocument(file, folder).catch((error: Error) => error.message);
      expect(failed).toEqual(expect.any(String));
      expect(failed).not.toContain('signed-address');
    } finally {
      clearOAuth2Cache();
      rmSync(folder, { recursive: true });
    }
    expect(written.join('\n')).toContain('download URLs retrieved');
    expect(written.join('\n')).not.toContain('signed-address');
  });

  describe('when requests are refused', () => {
    let folder: string;
    let sent: string[];
    let refreshes: number;
    /** What a request other than a refresh is answered with */
    let respond: (url: string, headers: string) => Response;
    let refresh: () => Response;
    const file = { id: 7, filename: 'a.pdf' } as never;
    const fresh = () => {
      refreshes += 1;
      return json({
        access_token: `sentinel-access-${refreshes}`,
        refresh_token: `sentinel-refresh-${refreshes}`,
        expires_in: 3600,
      })();
    };
    const login = (expires_at: number) =>
      writeStoredLogin({
        version: 1,
        client_id: 'client',
        access_token: 'sentinel-old-access',
        refresh_token: 'sentinel-old-refresh',
        expires_at,
        scope: null,
        employee_id: '2',
        employee_name: null,
        email: null,
        obtained_at: '2026-01-01T00:00:00Z',
      });
    const unused = () => Date.now() + 3_600_000;

    beforeEach(() => {
      folder = mkdtempSync(path.join(tmpdir(), 'debug-log-'));
      sent = [];
      refreshes = 0;
      refresh = fresh;
      clearOAuth2Cache();
      vi.stubEnv('FACTORIAL_API_KEY', 'sentinel-api-key');
      vi.stubEnv('FACTORIAL_OAUTH_CLIENT_ID', 'client');
      vi.stubEnv('FACTORIAL_OAUTH_CLIENT_SECRET', 'sentinel-client-secret');
      vi.stubEnv('FACTORIAL_OAUTH_REFRESH_TOKEN', 'sentinel-first-refresh');
      vi.stubEnv('FACTORIAL_TOKEN_FILE', path.join(folder, 'login.json'));
      vi.mocked(fetch).mockImplementation(async (input, init) => {
        const url = String(input);
        const headers = [...new Headers(init?.headers).values()].join(' ');
        sent.push([url, headers, String(init?.body ?? '')].join(' '));
        return url.includes('/oauth/token') ? refresh() : respond(url, headers);
      });
    });
    afterEach(() => {
      clearOAuth2Cache();
      rmSync(folder, { recursive: true });
    });

    /** Each secret was in use, and none is in the log, which holds `says` */
    const expectSilence = (secrets: string[], says: string) => {
      for (const secret of secrets) expect(sent.join('\n')).toContain(`sentinel-${secret}`);
      const log = written.join('\n');
      expect(log).toContain(says);
      expect(log).not.toContain('sentinel');
    };

    it('holds no token of a write or a download that is repeated with a fresh one', async () => {
      login(unused());
      respond = (url, headers) => {
        if (headers.includes('old-access') || (refreshes === 1 && url.includes('download_urls')))
          return json({ errors: ['sent sentinel-old-access'] }, 401)();
        if (url.includes('download_urls'))
          return json([{ id: '7', url: 'https://files.example.com/a?sentinel-signature' }])();
        if (url.includes('files.example.com')) return new Response('%PDF');
        return json({ id: '2', full_name: 'Invented Name', ...person })();
      };
      await createEmployee(person);
      await downloadDocument(file, folder);
      expectSilence(
        ['old-access', 'old-refresh', 'access-1', 'refresh-1', 'access-2', 'signature'],
        'Refreshing the user access token'
      );
    });

    it.each([
      ['refused', () => json({ error: 'invalid_grant', error_description: 'sentinel-x' }, 400)()],
      ['down', () => new Response('sentinel-x', { status: 500 })],
      ['unreadable', () => new Response('{"access_token":"sentinel-x"')],
    ])('holds no token of a refresh that is %s', async (_, answered) => {
      refresh = answered;
      await expect(downloadDocument(file, folder)).rejects.toThrow();
      expectSilence(['first-refresh', 'client-secret'], 'Refreshing OAuth2 access token');
      written = [];
      login(Date.now() - 1);
      await expect(createEmployee(person)).rejects.toThrow();
      expectSilence(['old-refresh', 'client-secret'], 'Refreshing the user access token');
    });

    it('holds no token that is used twice, and no address of a file that moved or is gone', async () => {
      respond = url => {
        if (url.includes('download_urls'))
          return json([{ id: '7', url: 'https://files.example.com/a?sentinel-signature' }])();
        return url.includes('/a?')
          ? new Response(null, { status: 302, headers: { location: '/b?sentinel-moved' } })
          : new Response('sentinel-gone', { status: 410 });
      };
      for (let i = 0; i < 2; i += 1) {
        await expect(downloadDocument(file, folder)).rejects.toThrow('HTTP 410');
      }
      expect(refreshes).toBe(1);
      expectSilence(['access-1', 'signature', 'moved'], 'Using cached OAuth2 access token');
    });

    it('holds no key of a list that is read twice', async () => {
      respond = json({ data: [], meta: { has_next_page: false } });
      await listTeams();
      await listTeams();
      expect(sent).toHaveLength(1);
      expectSilence(['api-key'], 'Cache hit');
    });
  });

  it('does not hold what was read', async () => {
    answer = json({ data: [{ id: '1', name: 'Invented team' }], meta: { has_next_page: false } });
    expect((await listTeams()).data).toHaveLength(1);

    expect(written.join('\n')).toContain('Cache set');
    expect(written.join('\n')).not.toMatch(PRIVATE);
  });
});
