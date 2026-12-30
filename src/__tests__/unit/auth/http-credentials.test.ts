import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  deleteStoredLogin,
  readStoredLogin,
  tokenFilePath,
  writeStoredLogin,
  type StoredLogin,
} from '../../../auth/token-store.js';
import { LoginRequiredError } from '../../../auth/mode.js';
import { installAttribution } from '../../../auth/attribution.js';
import { factorialRequest, postAction } from '../../../http-client.js';
import { createShift } from '../../../api/attendance.js';
import { getDocumentDownloadUrls } from '../../../api/documents.js';
import { getConfiguredEmployeeId } from '../../../attendance/identity.js';
import {
  AuthenticationError,
  AuthorizationError,
  ConfigurationError,
  WriteOutcomeUnknownError,
} from '../../../errors.js';

const mockFetch = vi.fn();
const TOKEN_URL = 'https://id.factorialhr.com/api/oauth/token';

function loginWith(overrides: Partial<StoredLogin> = {}): StoredLogin {
  return {
    version: 1,
    client_id: 'client-1',
    access_token: 'access-old',
    refresh_token: 'refresh-old',
    expires_at: Date.now() + 30 * 60 * 1000,
    scope: 'time_off',
    employee_id: '2',
    employee_name: 'Test Person',
    email: null,
    obtained_at: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

const json = (body: unknown, status = 200) =>
  ({
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(),
    json: async () => body,
    text: async () => JSON.stringify(body),
  }) as Response;

/** Headers of every request sent to the resource API, in order */
function apiCalls(): Array<{ url: string; method: string; headers: Record<string, string> }> {
  return mockFetch.mock.calls
    .filter(([url]) => String(url) !== TOKEN_URL)
    .map(([url, init]) => ({
      url: String(url),
      method: (init as RequestInit).method ?? 'GET',
      headers: (init as RequestInit).headers as Record<string, string>,
    }));
}

describe('which credential a request carries', () => {
  let dir: string;
  const saved = { ...process.env };

  beforeEach(() => {
    vi.stubGlobal('fetch', mockFetch);
    mockFetch.mockReset();
    dir = mkdtempSync(join(tmpdir(), 'mcp-factorial-http-'));
    process.env.FACTORIAL_TOKEN_FILE = join(dir, 'login.json');
    process.env.FACTORIAL_API_KEY = 'test-api-key';
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    process.env = { ...saved };
  });

  describe('with only a company API key', () => {
    it('reads and writes with the key', async () => {
      mockFetch.mockResolvedValue(json({ id: '1' }));
      await factorialRequest('/teams/teams');
      await postAction('/timeoff/leaves/approve', { id: 1 });
      const calls = apiCalls();
      expect(calls.map(c => c.headers['x-api-key'])).toEqual(['test-api-key', 'test-api-key']);
      expect(calls.every(c => !('Authorization' in c.headers))).toBe(true);
    });
  });

  it.each([
    ['whose token has run out', -1000, []],
    ['whose token is refused', 30 * 60 * 1000, ['access-old']],
  ])('renews no login %s for a write that is not sent', async (_which, left, sent) => {
    writeStoredLogin(loginWith({ expires_at: Date.now() + left }));
    const stop = new AbortController();
    if (sent.length === 0) stop.abort();
    mockFetch.mockImplementation(async () => {
      stop.abort();
      return json({ error: 'refused' }, 401);
    });
    let call: (extra: unknown) => Promise<unknown>;
    const server = {
      registerTool: (_name: string, _config: unknown, fn: typeof call) => {
        call = fn;
      },
    };
    installAttribution(server);
    server.registerTool('write', {}, () =>
      factorialRequest('/teams/teams', { method: 'POST', body: { name: 'a' } })
    );
    await expect(call!({ signal: stop.signal })).rejects.toMatchObject({
      name: 'CallEndedError',
    });
    expect(mockFetch.mock.calls.map(([url]) => String(url))).not.toContain(TOKEN_URL);
    expect(apiCalls().map(({ headers }) => headers.Authorization)).toEqual(
      sent.map(token => `Bearer ${token}`)
    );
  });

  it('does not repeat a read as the next person after a wait', async () => {
    delete process.env.FACTORIAL_API_KEY;
    writeStoredLogin(loginWith());
    mockFetch.mockImplementation(async () => {
      writeStoredLogin(
        loginWith({
          employee_id: '3',
          access_token: 'access-next',
          obtained_at: '2026-01-02T00:00:00.000Z',
        })
      );
      return json({}, 503);
    });
    await expect(factorialRequest('/teams/teams')).rejects.toThrow('It was not carried out');
    expect(apiCalls().map(c => c.headers.Authorization)).toEqual(['Bearer access-old']);
  });

  it('says that the login changed when a read is repeated after a logout', async () => {
    delete process.env.FACTORIAL_API_KEY;
    writeStoredLogin(loginWith());
    mockFetch.mockImplementation(async () => {
      deleteStoredLogin();
      return json({}, 503);
    });
    await expect(factorialRequest('/teams/teams')).rejects.toThrow('It was not carried out');
  });

  describe('with a user login and an API key', () => {
    beforeEach(() => writeStoredLogin(loginWith()));

    it('writes as the user and never sends the key with a write', async () => {
      mockFetch.mockResolvedValue(json({ id: '1' }));
      await postAction('/timeoff/leaves/approve', { id: 1 });
      const [call] = apiCalls();
      expect(call.method).toBe('POST');
      expect(call.headers.Authorization).toBe('Bearer access-old');
      expect('x-api-key' in call.headers).toBe(false);
    });

    it('writes nothing, also not with the key, when it cannot see whether there is a login', async () => {
      // A folder on the way that is a link to itself: an error that is not "not there"
      const loop = join(dir, 'loop');
      symlinkSync(loop, loop);
      process.env.FACTORIAL_TOKEN_FILE = join(loop, 'login.json');
      const write = () => postAction('/timeoff/leaves/approve', { id: 1 });
      await expect(write()).rejects.toThrow('cannot be reached (ELOOP)');
      await expect(write()).rejects.toThrow('set FACTORIAL_AUTH_MODE=api_key');
      process.env.FACTORIAL_AUTH_MODE = 'oauth';
      await expect(write()).rejects.toThrow(/Nothing was written(?!.*api_key)/);
      expect(mockFetch).not.toHaveBeenCalled();

      // A read with the key is the same read, whoever has logged in
      delete process.env.FACTORIAL_AUTH_MODE;
      mockFetch.mockResolvedValue(json({ data: [] }));
      await factorialRequest('/teams/teams');
      expect(getConfiguredEmployeeId()).toBeUndefined();
      expect(apiCalls()[0].headers['x-api-key']).toBe('test-api-key');
      await expect(getDocumentDownloadUrls(['1'])).rejects.toThrow('cannot be reached (ELOOP)');
      // Without one it would be made with a login, if there is any
      delete process.env.FACTORIAL_API_KEY;
      await expect(factorialRequest('/teams/teams')).rejects.toThrow('cannot be reached (ELOOP)');

      process.env.FACTORIAL_API_KEY = 'test-api-key';
      process.env.FACTORIAL_AUTH_MODE = 'api_key';
      mockFetch.mockResolvedValue(json({ id: '1' }));
      await write();
      await expect(getDocumentDownloadUrls(['1'])).rejects.toThrow('requires OAuth2');
      expect(apiCalls()).toHaveLength(2);
    });

    it.each(['PUT', 'PATCH', 'DELETE'] as const)('writes %s as the user', async method => {
      mockFetch.mockResolvedValue(json({ id: '1' }));
      await factorialRequest('/teams/teams/1', { method, body: { name: 'x' } });
      expect(apiCalls()[0].headers.Authorization).toBe('Bearer access-old');
      expect('x-api-key' in apiCalls()[0].headers).toBe(false);
    });

    it('sends no credential when the API has moved to another host since the login', async () => {
      process.env.FACTORIAL_BASE_URL = 'https://api.example.test/resources';
      mockFetch.mockResolvedValue(json({ id: '1' }));
      await expect(postAction('/timeoff/leaves/approve', { id: 1 })).rejects.toThrow(
        ConfigurationError
      );
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('keeps reading with the key, so nothing readable today disappears', async () => {
      mockFetch.mockResolvedValue(json({ data: [] }));
      await factorialRequest('/employees/employees');
      const [call] = apiCalls();
      expect(call.headers['x-api-key']).toBe('test-api-key');
      expect('Authorization' in call.headers).toBe(false);
    });

    it('ignores the login in api_key mode', async () => {
      process.env.FACTORIAL_AUTH_MODE = 'api_key';
      mockFetch.mockResolvedValue(json({ id: '1' }));
      await postAction('/timeoff/leaves/approve', { id: 1 });
      expect(apiCalls()[0].headers['x-api-key']).toBe('test-api-key');
      expect('Authorization' in apiCalls()[0].headers).toBe(false);
    });
  });

  describe('with a user login and no API key', () => {
    beforeEach(() => {
      delete process.env.FACTORIAL_API_KEY;
      writeStoredLogin(loginWith());
    });

    it('reads as the user', async () => {
      mockFetch.mockResolvedValue(json({ data: [] }));
      await factorialRequest('/employees/employees');
      expect(apiCalls()[0].headers.Authorization).toBe('Bearer access-old');
      expect('x-api-key' in apiCalls()[0].headers).toBe(false);
    });
  });

  describe('with no credential at all', () => {
    it('names both ways to supply one', async () => {
      delete process.env.FACTORIAL_API_KEY;
      await expect(factorialRequest('/employees/employees')).rejects.toThrow(
        /FACTORIAL_API_KEY is not set.*npx -y @t4dhg\/mcp-factorial login/s
      );
      expect(mockFetch).not.toHaveBeenCalled();
    });
  });

  describe('oauth mode without a login', () => {
    it('refuses the write instead of falling back to the key', async () => {
      process.env.FACTORIAL_AUTH_MODE = 'oauth';
      await expect(postAction('/timeoff/leaves/approve', { id: 1 })).rejects.toThrow(
        LoginRequiredError
      );
      expect(mockFetch).not.toHaveBeenCalled();
    });
  });

  describe('an expired login', () => {
    it('refreshes first, then writes with the new token', async () => {
      writeStoredLogin(loginWith({ expires_at: Date.now() - 1 }));
      mockFetch.mockImplementation(async (url: string) =>
        url === TOKEN_URL
          ? json({ access_token: 'access-new', refresh_token: 'refresh-new', expires_in: 3600 })
          : json({ id: '1' })
      );
      await postAction('/timeoff/leaves/approve', { id: 1 });
      expect(apiCalls().map(c => c.headers.Authorization)).toEqual(['Bearer access-new']);
      expect(readStoredLogin()?.refresh_token).toBe('refresh-new');
    });

    it('never falls back to the API key for a write when the refresh is refused', async () => {
      writeStoredLogin(loginWith({ expires_at: Date.now() - 1 }));
      mockFetch.mockImplementation(async (url: string) =>
        url === TOKEN_URL ? json({ error: 'invalid_grant' }, 400) : json({ id: '1' })
      );
      const error = await postAction('/timeoff/leaves/approve', { id: 1 }).catch(e => e);
      expect(error).toBeInstanceOf(LoginRequiredError);
      expect(error.message).toContain('expired or was revoked');
      // Nothing reached the resource API under any credential.
      expect(apiCalls()).toEqual([]);
    });
  });

  describe('a 401 on a user token', () => {
    it('refreshes once and retries once, even for a write', async () => {
      writeStoredLogin(loginWith());
      let apiAttempts = 0;
      mockFetch.mockImplementation(async (url: string) => {
        if (url === TOKEN_URL) {
          return json({
            access_token: 'access-new',
            refresh_token: 'refresh-new',
            expires_in: 3600,
          });
        }
        apiAttempts += 1;
        return apiAttempts === 1 ? json({}, 401) : json({ id: '1' });
      });
      await postAction('/timeoff/leaves/approve', { id: 1 });
      expect(apiCalls().map(c => c.headers.Authorization)).toEqual([
        'Bearer access-old',
        'Bearer access-new',
      ]);
    });

    it('asks for a new login when the fresh token is rejected too', async () => {
      writeStoredLogin(loginWith());
      mockFetch.mockImplementation(async (url: string) =>
        url === TOKEN_URL
          ? json({ access_token: 'access-new', refresh_token: 'refresh-new', expires_in: 3600 })
          : json({}, 401)
      );
      const error = await postAction('/timeoff/leaves/approve', { id: 1 }).catch(e => e);
      expect(error).toBeInstanceOf(LoginRequiredError);
      expect(error.message).toContain('npx -y @t4dhg/mcp-factorial login');
      expect(apiCalls()).toHaveLength(2);
      expect(apiCalls().every(c => !('x-api-key' in c.headers))).toBe(true);
    });

    it('leaves a 401 on the API key as it was', async () => {
      mockFetch.mockResolvedValue(json({}, 401));
      await expect(factorialRequest('/employees/employees')).rejects.toThrow(AuthenticationError);
      expect(apiCalls()).toHaveLength(1);
    });
  });

  describe('a 403 on a user token', () => {
    it('points at the user’s permissions and the application’s scopes, not at an API key', async () => {
      writeStoredLogin(loginWith());
      mockFetch.mockResolvedValue(json({ message: 'Forbidden' }, 403));
      const error = await postAction('/timeoff/leaves/approve', { id: 1 }).catch(e => e);
      expect(error).toBeInstanceOf(AuthorizationError);
      expect(error.message).toContain('Factorial said: Forbidden');
      expect(error.message).toContain('permission group');
      expect(error.message).toContain('scope');
    });
  });

  describe('reporting company-key writes', () => {
    type Result = { content: Array<{ type: 'text'; text: string }> };
    function run(work: () => Promise<unknown>): Promise<Result> {
      let handler!: (args: unknown) => Promise<Result>;
      const server = {
        registerTool(_n: string, _c: object, h: (args: unknown) => Promise<Result>) {
          handler = h;
        },
      };
      installAttribution(server);
      server.registerTool('factorial_teams', {}, async () => {
        await work();
        return { content: [{ type: 'text', text: 'done' }] };
      });
      return handler({});
    }

    it('flags a write made with the key', async () => {
      mockFetch.mockResolvedValue(json({ id: '1' }));
      const result = await run(() => postAction('/timeoff/leaves/approve', { id: 1 }));
      expect(result.content).toHaveLength(2);
      expect(result.content[1].text).toContain("under the company API key's account");
    });

    it('does not flag a read made with the key', async () => {
      mockFetch.mockResolvedValue(json({ data: [] }));
      const result = await run(() => factorialRequest('/employees/employees'));
      expect(result.content).toEqual([{ type: 'text', text: 'done' }]);
    });

    describe('when the login changes during a call', () => {
      const second = () => postAction('/timeoff/leaves/approve', { id: 2 });
      const next = () =>
        writeStoredLogin(
          loginWith({ access_token: 'access-next', obtained_at: '2026-01-02T00:00:00.000Z' })
        );

      beforeEach(() => mockFetch.mockImplementation(async () => json({ id: '1' })));

      it.each([
        ['another login', true, next],
        ['a logout, which would leave the company key', true, () => deleteStoredLogin()],
        ['a first login', false, next],
      ])('does not go on after %s', async (_, before, change) => {
        if (before) writeStoredLogin(loginWith());
        await expect(
          run(async () => {
            await postAction('/timeoff/leaves/approve', { id: 1 });
            change();
            await second();
          })
        ).rejects.toThrow('It was not carried out');
        expect(apiCalls()).toHaveLength(1);
      });

      it('does not write what was checked for the login before, though nothing was sent yet', async () => {
        writeStoredLogin(loginWith());
        await expect(
          run(async () => {
            deleteStoredLogin();
            await second();
          })
        ).rejects.toThrow('It was not carried out');
        expect(apiCalls()).toHaveLength(0);
      });

      it('says so also for a read that uses the login, and when no write is allowed without one', async () => {
        delete process.env.FACTORIAL_API_KEY;
        process.env.FACTORIAL_AUTH_MODE = 'oauth';
        for (const work of [() => factorialRequest('/teams/teams'), second]) {
          writeStoredLogin(loginWith());
          await expect(
            run(async () => {
              await work();
              deleteStoredLogin();
              await work();
            })
          ).rejects.toThrow('It was not carried out');
        }
        expect(apiCalls()).toHaveLength(2);
      });

      it('still reads with the API key', async () => {
        writeStoredLogin(loginWith());
        await run(async () => {
          await second();
          deleteStoredLogin();
          await factorialRequest('/teams/teams');
        });
        expect(apiCalls()).toHaveLength(2);
      });

      it('holds the first login that can be read when none could at the start', async () => {
        writeFileSync(tokenFilePath(), 'garbled');
        await expect(
          run(async () => {
            writeStoredLogin(loginWith());
            await second();
            next();
            await second();
          })
        ).rejects.toThrow('It was not carried out');
        expect(apiCalls()).toHaveLength(1);
      });

      it('goes on when only the token of the login is a new one', async () => {
        writeStoredLogin(loginWith());
        await run(async () => {
          await postAction('/timeoff/leaves/approve', { id: 1 });
          writeStoredLogin(loginWith({ access_token: 'access-new' }));
          await second();
        });
        expect(apiCalls().map(c => c.headers.Authorization)).toEqual([
          'Bearer access-old',
          'Bearer access-new',
        ]);
      });

      it('goes on with the next call as the next login', async () => {
        writeStoredLogin(loginWith());
        await run(second);
        next();
        await run(second);
        expect(apiCalls()[1].headers.Authorization).toBe('Bearer access-next');
      });
    });

    it('names the user after a write made as the user', async () => {
      writeStoredLogin(loginWith());
      mockFetch.mockResolvedValue(json({ id: '1' }));
      const result = await run(() => postAction('/timeoff/leaves/approve', { id: 1 }));
      expect(result.content.slice(1).map((c: { text: string }) => c.text)).toEqual([
        'Attribution: Factorial recorded this action under Test Person (employee 2), whose login this server uses.',
      ]);
    });

    it('counts a write whose result is not known apart from those that were made', async () => {
      mockFetch
        .mockResolvedValueOnce(json({ id: '1' }))
        .mockResolvedValueOnce(json({ message: 'boom' }, 500))
        // Made, but not in the shape of a shift
        .mockResolvedValueOnce(json({ id: '3' }))
        // Accepted, but without the new record, and with an error inside
        .mockResolvedValueOnce(json({}))
        .mockResolvedValueOnce(json({ errors: ['Not ready'] }));
      const input = { employee_id: 1, date: '2026-03-02', clock_in: '09:00', clock_out: '10:00' };
      const unknown: unknown[] = [];
      const result = await run(async () => {
        await postAction('/timeoff/leaves/approve', { id: 1 });
        for (let i = 0; i < 4; i++)
          await createShift(input).catch((error: unknown) => unknown.push(error));
      });
      expect(unknown).toHaveLength(4);
      for (const error of unknown) expect(error).toBeInstanceOf(WriteOutcomeUnknownError);
      expect(result.content[1].text).toContain('Factorial recorded this action under');
      expect(result.content[1].text).toContain('for 4 more, if Factorial made them');
    });

    it('names the user after a write whose result is not known', async () => {
      writeStoredLogin(loginWith());
      mockFetch.mockResolvedValue(json({ message: 'boom' }, 500));
      const result = await run(() => postAction('/x', { id: 1 }).catch(() => undefined));
      expect(result.content.slice(1).map((c: { text: string }) => c.text)).toEqual([
        'Attribution: Factorial records whatever this call changed under Test Person (employee 2), whose login this server uses.',
      ]);
    });

    it('does not flag a write that failed', async () => {
      mockFetch.mockResolvedValue(json({ message: 'no' }, 422));
      const result = await run(() =>
        postAction('/timeoff/leaves/approve', { id: 1 }).catch(() => undefined)
      );
      expect(result.content).toEqual([{ type: 'text', text: 'done' }]);
    });
  });
});
