import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
  readFileSync,
  symlinkSync,
} from 'node:fs';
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
import { ConfigurationError } from '../../../errors.js';
import { getUserAccessToken, oauthEndpoints, OAuthTokenError } from '../../../auth/user-token.js';

const mockFetch = vi.fn();

const NOW = 1_800_000_000_000;

function loginWith(overrides: Partial<StoredLogin> = {}): StoredLogin {
  return {
    version: 1,
    client_id: 'client-1',
    access_token: 'access-old',
    refresh_token: 'refresh-old',
    expires_at: NOW + 30 * 60 * 1000,
    scope: 'time_off',
    employee_id: '2',
    employee_name: 'Test Person',
    email: null,
    obtained_at: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function tokenResponse(body: Record<string, unknown>, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as Response;
}

/** The form fields of the n-th token request */
function formOf(call: number): URLSearchParams {
  const init = mockFetch.mock.calls[call][1] as RequestInit;
  return new URLSearchParams(init.body as string);
}

describe('user access token', () => {
  let dir: string;
  const saved = { ...process.env };

  beforeEach(() => {
    vi.stubGlobal('fetch', mockFetch);
    mockFetch.mockReset();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    dir = mkdtempSync(join(tmpdir(), 'mcp-factorial-token-'));
    process.env.FACTORIAL_TOKEN_FILE = join(dir, 'login.json');
    delete process.env.FACTORIAL_OAUTH_CLIENT_SECRET;
    delete process.env.FACTORIAL_OAUTH_TOKEN_URL;
    delete process.env.FACTORIAL_OAUTH_AUTHORIZE_URL;
    delete process.env.FACTORIAL_OAUTH_REVOKE_URL;
    delete process.env.FACTORIAL_BASE_URL;
  });

  afterEach(() => {
    vi.useRealTimers();
    rmSync(dir, { recursive: true, force: true });
    process.env = { ...saved };
  });

  it('uses the Factorial ID endpoints unless overridden', () => {
    expect(oauthEndpoints()).toEqual({
      authorize: 'https://id.factorialhr.com/oauth/authorize',
      token: 'https://id.factorialhr.com/api/oauth/token',
      revoke: 'https://id.factorialhr.com/api/oauth/revoke',
    });
    process.env.FACTORIAL_OAUTH_TOKEN_URL = 'https://id.example.test/api/oauth/token';
    expect(oauthEndpoints().token).toBe('https://id.example.test/api/oauth/token');
  });

  it('asks for a login when there is none', async () => {
    await expect(getUserAccessToken()).rejects.toThrow(LoginRequiredError);
    await expect(getUserAccessToken()).rejects.toThrow(/npx -y @t4dhg\/mcp-factorial login/);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('returns a token that is still valid without touching the network', async () => {
    writeStoredLogin(loginWith());
    expect(await getUserAccessToken()).toBe('access-old');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('refreshes an expired token and stores the rotated refresh token', async () => {
    writeStoredLogin(loginWith({ expires_at: NOW - 1 }));
    mockFetch.mockResolvedValueOnce(
      tokenResponse({
        access_token: 'access-new',
        refresh_token: 'refresh-new',
        expires_in: 3600,
        scope: 'time_off',
      })
    );

    expect(await getUserAccessToken()).toBe('access-new');

    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch.mock.calls[0][0]).toBe('https://id.factorialhr.com/api/oauth/token');
    const form = formOf(0);
    expect(form.get('grant_type')).toBe('refresh_token');
    expect(form.get('refresh_token')).toBe('refresh-old');
    expect(form.get('client_id')).toBe('client-1');
    // A public client has no secret to send.
    expect(form.has('client_secret')).toBe(false);

    const stored = readStoredLogin();
    expect(stored?.access_token).toBe('access-new');
    expect(stored?.refresh_token).toBe('refresh-new');
    expect(stored?.expires_at).toBe(NOW + 3600 * 1000);
    expect(stored?.employee_id).toBe('2');
  });

  it('refreshes a token that is about to expire', async () => {
    writeStoredLogin(loginWith({ expires_at: NOW + 30 * 1000 }));
    mockFetch.mockResolvedValueOnce(
      tokenResponse({ access_token: 'access-new', refresh_token: 'refresh-new', expires_in: 3600 })
    );
    expect(await getUserAccessToken()).toBe('access-new');
  });

  it('sends the client secret of a confidential client', async () => {
    process.env.FACTORIAL_OAUTH_CLIENT_SECRET = 'placeholder-secret';
    writeStoredLogin(loginWith({ expires_at: NOW - 1 }));
    mockFetch.mockResolvedValueOnce(
      tokenResponse({ access_token: 'access-new', refresh_token: 'refresh-new', expires_in: 3600 })
    );
    await getUserAccessToken();
    expect(formOf(0).get('client_secret')).toBe('placeholder-secret');
  });

  it('keeps the old refresh token when the response carries none', async () => {
    writeStoredLogin(loginWith({ expires_at: NOW - 1 }));
    mockFetch.mockResolvedValueOnce(tokenResponse({ access_token: 'access-new', expires_in: 60 }));
    await getUserAccessToken();
    expect(readStoredLogin()?.refresh_token).toBe('refresh-old');
    expect(readStoredLogin()?.expires_at).toBe(NOW + 60 * 1000);
  });

  it('makes one refresh request for concurrent callers', async () => {
    writeStoredLogin(loginWith({ expires_at: NOW - 1 }));
    mockFetch.mockResolvedValue(
      tokenResponse({ access_token: 'access-new', refresh_token: 'refresh-new', expires_in: 3600 })
    );
    const tokens = await Promise.all([
      getUserAccessToken(),
      getUserAccessToken(),
      getUserAccessToken(),
    ]);
    expect(tokens).toEqual(['access-new', 'access-new', 'access-new']);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('says to log in again when the refresh token is no longer valid', async () => {
    writeStoredLogin(loginWith({ expires_at: NOW - 1 }));
    mockFetch.mockResolvedValue(
      tokenResponse({ error: 'invalid_grant', error_description: 'revoked' }, 400)
    );
    let error: unknown;
    try {
      await getUserAccessToken();
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(LoginRequiredError);
    const message = (error as Error).message;
    expect(message).toContain('expired or was revoked');
    expect(message).toContain('npx -y @t4dhg/mcp-factorial login');
    expect(message).not.toContain('refresh-old');
    expect(message).not.toContain('access-old');
  });

  it('names the client secret, not the login, when the application is refused', async () => {
    writeStoredLogin(loginWith({ expires_at: NOW - 1 }));
    mockFetch.mockResolvedValue(tokenResponse({ error: 'invalid_client' }, 401));
    const error = await getUserAccessToken().catch((caught: unknown) => caught as Error);
    expect(error).not.toBeInstanceOf(LoginRequiredError);
    expect((error as Error).message).toContain('FACTORIAL_OAUTH_CLIENT_SECRET');
    expect((error as Error).message).not.toContain('expired or was revoked');
    expect(readStoredLogin()?.refresh_token).toBe('refresh-old');
  });

  it.each([
    ['refreshed', { ...loginWith(), access_token: 'access-2', refresh_token: 'refresh-2' }],
    ['changed to another person', { ...loginWith(), employee_id: '3', refresh_token: 'refresh-3' }],
  ])('looks first whether the login was %s when the application is refused', async (how, now) => {
    writeStoredLogin(loginWith({ expires_at: NOW - 1 }));
    mockFetch.mockImplementation(async () => {
      writeStoredLogin(now);
      return tokenResponse({ error: 'invalid_client' }, 401);
    });
    if (how === 'refreshed') expect(await getUserAccessToken()).toBe('access-2');
    else
      await expect(getUserAccessToken()).rejects.toThrow(
        'The Factorial login of this server changed'
      );
  });

  it('does not revoke a login whose file cannot be seen when the new token comes', async () => {
    process.env.FACTORIAL_API_KEY = 'test-api-key';
    writeStoredLogin(loginWith({ expires_at: NOW - 1 }));
    mockFetch.mockImplementation(async () => {
      // A folder on the way that is a link to itself: an error that is not "not there"
      const loop = join(dir, 'loop');
      symlinkSync(loop, loop);
      process.env.FACTORIAL_TOKEN_FILE = join(loop, 'login.json');
      return tokenResponse({ access_token: 'access-new', refresh_token: 'refresh-new' });
    });
    const error = await getUserAccessToken().catch((caught: unknown) => caught as Error);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(LoginRequiredError);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('keeps what a refusal says short', () => {
    const long = 'x'.repeat(5000);
    expect(new OAuthTokenError(400, long, long).message.length).toBeLessThan(1100);
  });

  it('does not call a server failure an expired login', async () => {
    writeStoredLogin(loginWith({ expires_at: NOW - 1 }));
    mockFetch.mockResolvedValue(tokenResponse({ error: 'server_error' }, 503));
    let error: unknown;
    try {
      await getUserAccessToken();
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(LoginRequiredError);
    expect((error as Error).message).toContain('503');
    // The login is still there to try again with.
    expect(readStoredLogin()?.refresh_token).toBe('refresh-old');
  });

  it.skipIf(process.platform === 'win32')('keeps its lock file to itself', async () => {
    writeStoredLogin(loginWith({ expires_at: NOW - 1 }));
    let mode = 0;
    mockFetch.mockImplementationOnce(async () => {
      mode = statSync(`${tokenFilePath()}.lock`).mode & 0o777;
      return tokenResponse({ access_token: 'a', refresh_token: 'r', expires_in: 3600 });
    });
    await getUserAccessToken();
    expect(mode).toBe(0o600);
  });

  it('releases the refresh lock after a failure', async () => {
    writeStoredLogin(loginWith({ expires_at: NOW - 1 }));
    mockFetch.mockResolvedValueOnce(tokenResponse({ error: 'server_error' }, 503));
    await expect(getUserAccessToken()).rejects.toThrow();
    expect(existsSync(`${tokenFilePath()}.lock`)).toBe(false);
    mockFetch.mockResolvedValueOnce(
      tokenResponse({ access_token: 'access-new', refresh_token: 'refresh-new', expires_in: 3600 })
    );
    expect(await getUserAccessToken()).toBe('access-new');
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'fails instead of spinning when the lock cannot be created',
    async () => {
      writeStoredLogin(loginWith({ expires_at: NOW - 1 }));
      chmodSync(dir, 0o500);
      try {
        await expect(getUserAccessToken()).rejects.toThrow(/EACCES|EPERM|EROFS/);
        expect(mockFetch).not.toHaveBeenCalled();
      } finally {
        chmodSync(dir, 0o700);
      }
    }
  );

  it('takes over a lock a dead process left behind', async () => {
    writeStoredLogin(loginWith({ expires_at: NOW - 1 }));
    const lock = `${tokenFilePath()}.lock`;
    writeFileSync(lock, 'someone-else');
    utimesSync(lock, new Date(NOW - 60_000), new Date(NOW - 60_000));
    mockFetch.mockResolvedValueOnce(
      tokenResponse({ access_token: 'access-new', refresh_token: 'refresh-new', expires_in: 3600 })
    );
    expect(await getUserAccessToken()).toBe('access-new');
    expect(existsSync(lock)).toBe(false);
  });

  it('takes a lock of a later time only from a holder that it saw for as long as one can take', async () => {
    writeStoredLogin(loginWith({ expires_at: NOW - 1 }));
    const lock = `${tokenFilePath()}.lock`;
    const hold = (owner: string) => {
      writeFileSync(lock, owner);
      utimesSync(lock, new Date(NOW + 3_600_000), new Date(NOW + 3_600_000));
    };
    hold('first');
    let elapsed = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => elapsed);
    mockFetch.mockResolvedValue(
      tokenResponse({ access_token: 'access-new', refresh_token: 'refresh-new', expires_in: 3600 })
    );
    const at = async (ms: number) => {
      elapsed = ms;
      await new Promise(resolve => setTimeout(resolve, 150));
    };
    // Two holders that are alive, one after the other
    const waiting = getUserAccessToken().catch((error: Error) => error.message);
    await at(20_000);
    hold('second');
    await at(21_000);
    await at(26_000);
    expect(readFileSync(lock, 'utf8')).toBe('second');
    await at(27_500);
    expect(await waiting).toContain('for too long');
    expect(mockFetch).not.toHaveBeenCalled();
    // The second one has ended
    const token = getUserAccessToken();
    await at(52_000);
    expect(mockFetch).not.toHaveBeenCalled();
    await at(53_000);
    expect(await token).toBe('access-new');
    expect(existsSync(lock)).toBe(false);
    vi.mocked(performance.now).mockRestore();
  });

  it.each([-3_600_000, 3_600_000])(
    'gives up on a lock that cannot be read, with a time %i ms from now',
    async away => {
      writeStoredLogin(loginWith({ expires_at: NOW - 1 }));
      const lock = `${tokenFilePath()}.lock`;
      mkdirSync(lock);
      utimesSync(lock, new Date(NOW + away), new Date(NOW + away));
      let elapsed = 0;
      vi.spyOn(performance, 'now').mockImplementation(() => (elapsed += 5_000));
      await expect(getUserAccessToken()).rejects.toThrow('for too long');
      expect(mockFetch).not.toHaveBeenCalled();
      vi.mocked(performance.now).mockRestore();
    }
  );

  it('takes over a lock that is left behind while it waits, in the same call', async () => {
    writeStoredLogin(loginWith({ expires_at: NOW - 1 }));
    const lock = `${tokenFilePath()}.lock`;
    writeFileSync(lock, 'ended');
    utimesSync(lock, new Date(NOW), new Date(NOW));
    let elapsed = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => elapsed);
    mockFetch.mockResolvedValueOnce(
      tokenResponse({ access_token: 'access-new', refresh_token: 'refresh-new', expires_in: 3600 })
    );
    const token = getUserAccessToken();
    // As long as a holder can take with both of its requests, it is left alone
    elapsed = 20_000;
    vi.setSystemTime(NOW + elapsed);
    await new Promise(resolve => setTimeout(resolve, 150));
    expect(mockFetch).not.toHaveBeenCalled();
    elapsed = 25_500;
    vi.setSystemTime(NOW + elapsed);
    expect(await token).toBe('access-new');
    vi.mocked(performance.now).mockRestore();
  });

  it('says that the login could not be renewed when the token address does not answer', async () => {
    writeStoredLogin(loginWith({ expires_at: NOW - 1 }));
    mockFetch.mockRejectedValueOnce(new TypeError('fetch failed'));
    await expect(getUserAccessToken()).rejects.toThrow(
      /login could not be renewed at .*id\.factorialhr\.com.*no complete answer came from it\. The request that needed it was not carried out/
    );
    mockFetch.mockRejectedValueOnce(new DOMException('aborted', 'TimeoutError'));
    await expect(getUserAccessToken()).rejects.toThrow('did not answer within 15 seconds');
    // The answer began and stopped in the middle
    const stalled = {
      ...tokenResponse({}),
      json: () => Promise.reject(new DOMException('', 'TimeoutError')),
    };
    mockFetch.mockResolvedValueOnce(stalled);
    await expect(getUserAccessToken()).rejects.toThrow('did not answer within 15 seconds');
    const broken = {
      ...tokenResponse({}),
      json: () => Promise.reject(new SyntaxError('{"access')),
    };
    mockFetch.mockResolvedValueOnce(broken);
    await expect(getUserAccessToken()).rejects.toThrow('without an access token');
    expect(readStoredLogin()?.refresh_token).toBe('refresh-old');
  });

  describe('when the process is told to end', () => {
    // It ends for good, so each case has a module of its own
    const fresh = () => {
      vi.resetModules();
      return import('../../../auth/user-token.js');
    };
    const later = <T>(ms: number, value: T) =>
      new Promise<T>(resolve => setTimeout(() => resolve(value), ms));
    const pair = { access_token: 'access-new', refresh_token: 'refresh-new', expires_in: 3600 };

    it('saves the login that is being refreshed, and lets no request go on with it', async () => {
      writeStoredLogin(loginWith({ expires_at: NOW - 1 }));
      const { getUserAccessToken: get, finishRefreshes } = await fresh();
      mockFetch.mockImplementationOnce(() => later(50, tokenResponse(pair)));
      const given = vi.fn();
      void get().then(given, given);
      await later(10, null);
      await finishRefreshes(5_000);
      expect(readStoredLogin()?.refresh_token).toBe('refresh-new');
      expect(existsSync(`${tokenFilePath()}.lock`)).toBe(false);
      void get().then(given, given);
      await later(20, null);
      expect(given).not.toHaveBeenCalled();
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it('begins no refresh, also not one that waited for the lock', async () => {
      writeStoredLogin(loginWith({ expires_at: NOW - 1 }));
      const lock = `${tokenFilePath()}.lock`;
      writeFileSync(lock, 'another process');
      utimesSync(lock, new Date(NOW), new Date(NOW));
      const { getUserAccessToken: get, finishRefreshes } = await fresh();
      void get();
      // There is nothing to save, so it does not wait either
      const asked = performance.now();
      await finishRefreshes(5_000);
      expect(performance.now() - asked).toBeLessThan(1_000);
      rmSync(lock);
      void get();
      await later(250, null);
      expect(mockFetch).not.toHaveBeenCalled();
      process.emit('exit', 0);
      expect(existsSync(lock)).toBe(false);
    });

    it('does not wait longer than it may, and leaves no lock', async () => {
      writeStoredLogin(loginWith({ expires_at: NOW - 1 }));
      const { getUserAccessToken: get, finishRefreshes } = await fresh();
      mockFetch.mockImplementationOnce(() => new Promise(() => undefined));
      void get();
      await finishRefreshes(20);
      const lock = `${tokenFilePath()}.lock`;
      expect(existsSync(lock)).toBe(true);
      process.emit('exit', 0);
      expect(existsSync(lock)).toBe(false);
    });

    it('ends at once when nothing is refreshed', async () => {
      const { finishRefreshes } = await fresh();
      const began = performance.now();
      await finishRefreshes(5_000);
      expect(performance.now() - began).toBeLessThan(1_000);
    });
  });

  it('uses the pair another process stored when its own refresh token was already spent', async () => {
    writeStoredLogin(loginWith({ expires_at: NOW - 1 }));
    mockFetch.mockImplementationOnce(async () => {
      // The other process won the race and has already written its result.
      writeStoredLogin(
        loginWith({ access_token: 'access-elsewhere', refresh_token: 'refresh-elsewhere' })
      );
      return tokenResponse({ error: 'invalid_grant' }, 400);
    });
    expect(await getUserAccessToken()).toBe('access-elsewhere');
  });

  describe('when somebody logs in or out while a token is refreshed', () => {
    const next = () =>
      loginWith({
        employee_id: '3',
        access_token: 'access-next',
        refresh_token: 'refresh-next',
        obtained_at: '2026-01-02T00:00:00.000Z',
      });
    const refreshed = () =>
      tokenResponse({ access_token: 'access-new', refresh_token: 'refresh-new', expires_in: 3600 });

    it.each([
      ['a refresh that works', refreshed],
      ['one that is refused', () => tokenResponse({ error: 'invalid_grant' }, 400)],
    ])('keeps the new login and does not lend it to the old request, after %s', async (_, then) => {
      writeStoredLogin(loginWith({ expires_at: NOW - 1 }));
      mockFetch.mockImplementationOnce(async () => {
        writeStoredLogin(next());
        return then();
      });
      await expect(getUserAccessToken()).rejects.toThrow('It was not carried out');
      expect(readStoredLogin()).toEqual(next());
      expect(await getUserAccessToken()).toBe('access-next');
    });

    it('counts a new login of the same person as another one', async () => {
      writeStoredLogin(loginWith({ expires_at: NOW - 1 }));
      const again = loginWith({
        access_token: 'access-2',
        obtained_at: '2026-01-02T00:00:00.000Z',
      });
      mockFetch.mockImplementationOnce(async () => {
        writeStoredLogin(again);
        return refreshed();
      });
      await expect(getUserAccessToken()).rejects.toThrow('It was not carried out');
      expect(readStoredLogin()).toEqual(again);
      // Not revoked: whether that would end the new login too is not known
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it('does not wait for the lock as one person and go on as the next', async () => {
      writeStoredLogin(loginWith({ expires_at: NOW - 1 }));
      const lock = `${tokenFilePath()}.lock`;
      writeFileSync(lock, 'another process');
      utimesSync(lock, new Date(NOW), new Date(NOW));
      const waiting = expect(getUserAccessToken()).rejects.toThrow('It was not carried out');
      writeStoredLogin(next());
      rmSync(lock);
      await waiting;
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('takes the token that another process got while this one waited', async () => {
      writeStoredLogin(loginWith({ expires_at: NOW - 1 }));
      const lock = `${tokenFilePath()}.lock`;
      writeFileSync(lock, 'another process');
      utimesSync(lock, new Date(NOW), new Date(NOW));
      const waiting = getUserAccessToken();
      writeStoredLogin(loginWith({ access_token: 'access-theirs', refresh_token: 'theirs' }));
      rmSync(lock);
      expect(await waiting).toBe('access-theirs');
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('does not repeat as the next person with a token that was refreshed', async () => {
      writeStoredLogin(loginWith({ expires_at: NOW - 1 }));
      mockFetch.mockResolvedValueOnce(refreshed());
      const token = await getUserAccessToken();
      writeStoredLogin(next());
      await expect(getUserAccessToken({ after: token })).rejects.toThrow('It was not carried out');
      await expect(getUserAccessToken({ rejected: token })).rejects.toThrow('not carried out');
    });

    it('keeps the new pair when the file cannot be read for a moment', async () => {
      writeStoredLogin(loginWith({ expires_at: NOW - 1 }));
      mockFetch.mockImplementationOnce(async () => {
        writeFileSync(tokenFilePath(), 'garbled');
        return refreshed();
      });
      expect(await getUserAccessToken()).toBe('access-new');
      expect(readStoredLogin()).toMatchObject({ employee_id: '2', refresh_token: 'refresh-new' });
    });

    it('does not bring back a login that was removed', async () => {
      writeStoredLogin(loginWith({ expires_at: NOW - 1 }));
      mockFetch.mockImplementationOnce(async () => {
        deleteStoredLogin();
        return refreshed();
      });
      await expect(getUserAccessToken()).rejects.toThrow(LoginRequiredError);
      expect(readStoredLogin()).toBeUndefined();
      const [url, init] = mockFetch.mock.calls[1] as [string, RequestInit];
      expect(url).toBe(oauthEndpoints().revoke);
      expect(new URLSearchParams(init.body as string).get('token')).toBe('refresh-new');
    });

    it('does not hand the token of the old refresh to a request of the new login', async () => {
      writeStoredLogin(loginWith({ expires_at: NOW - 1 }));
      let arrive = (_: Response): void => {};
      mockFetch.mockImplementationOnce(() => new Promise<Response>(resolve => (arrive = resolve)));
      const old = getUserAccessToken();
      const refused = expect(old).rejects.toThrow('It was not carried out');
      await vi.waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(1));
      writeStoredLogin({ ...next(), expires_at: NOW - 1 });
      mockFetch.mockResolvedValueOnce(
        tokenResponse({ access_token: 'access-3', refresh_token: 'refresh-3', expires_in: 3600 })
      );
      const young = getUserAccessToken();
      arrive(refreshed());
      await refused;
      expect(await young).toBe('access-3');
      expect(formOf(1).get('refresh_token')).toBe('refresh-next');
      expect(readStoredLogin()?.employee_id).toBe('3');
    });
  });

  it('does not repeat as the next person what was refused with a 401', async () => {
    writeStoredLogin(loginWith());
    const token = await getUserAccessToken();
    writeStoredLogin(
      loginWith({
        employee_id: '3',
        access_token: 'access-next',
        obtained_at: '2026-01-02T00:00:00.000Z',
      })
    );
    await expect(getUserAccessToken({ rejected: token })).rejects.toThrow('It was not carried out');
    expect(mockFetch).not.toHaveBeenCalled();
    expect(await getUserAccessToken()).toBe('access-next');
  });

  it('gives the token request a time limit', async () => {
    writeStoredLogin(loginWith({ expires_at: NOW - 1 }));
    mockFetch.mockResolvedValueOnce(
      tokenResponse({ access_token: 'access-new', refresh_token: 'refresh-new', expires_in: 3600 })
    );
    await getUserAccessToken();
    expect((mockFetch.mock.calls[0][1] as RequestInit).signal).toBeInstanceOf(AbortSignal);
  });

  it('forces a refresh when the API rejected a token that looked valid', async () => {
    writeStoredLogin(loginWith());
    mockFetch.mockResolvedValueOnce(
      tokenResponse({ access_token: 'access-new', refresh_token: 'refresh-new', expires_in: 3600 })
    );
    expect(await getUserAccessToken({ rejected: 'access-old' })).toBe('access-new');
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('uses the token another process already refreshed instead of refreshing again', async () => {
    // This process was rejected with access-old; meanwhile the file moved on.
    writeStoredLogin(
      loginWith({ access_token: 'access-elsewhere', refresh_token: 'refresh-elsewhere' })
    );
    expect(await getUserAccessToken({ rejected: 'access-old' })).toBe('access-elsewhere');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  describe('a login stays with the hosts it was issued for', () => {
    it('never sends the refresh token to a token endpoint on another host', async () => {
      writeStoredLogin(loginWith({ expires_at: NOW - 1 }));
      process.env.FACTORIAL_OAUTH_TOKEN_URL = 'https://id.example.test/api/oauth/token';

      await expect(getUserAccessToken()).rejects.toThrow(ConfigurationError);
      await expect(getUserAccessToken()).rejects.toThrow(/FACTORIAL_OAUTH_TOKEN_URL/);
      await expect(getUserAccessToken()).rejects.toThrow(/https:\/\/id\.example\.test/);
      expect(mockFetch).not.toHaveBeenCalled();
      expect(readStoredLogin()?.refresh_token).toBe('refresh-old');
    });

    it('never hands out the access token for an API on another host', async () => {
      writeStoredLogin(loginWith());
      process.env.FACTORIAL_BASE_URL = 'https://api.example.test/api/2026-07-01/resources';

      await expect(getUserAccessToken()).rejects.toThrow(ConfigurationError);
      await expect(getUserAccessToken()).rejects.toThrow(/FACTORIAL_BASE_URL/);
      await expect(getUserAccessToken()).rejects.toThrow(/npx -y @t4dhg\/mcp-factorial login/);
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it.each([
      'https://api.factorialhr.com.@api.example.test/resources',
      'https://api.factorialhr.com./resources',
      'https://api.factorialhr.com:8443/resources',
      'https://api.factorialhr.com.example.test/resources',
    ])('is not fooled by a lookalike of the API host: %s', async url => {
      writeStoredLogin(loginWith());
      process.env.FACTORIAL_BASE_URL = url;
      await expect(getUserAccessToken()).rejects.toThrow(ConfigurationError);
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('treats case and the default port as the same host', async () => {
      writeStoredLogin(loginWith());
      process.env.FACTORIAL_BASE_URL = 'https://API.FactorialHR.com:443/api/2026-07-01/resources';
      expect(await getUserAccessToken()).toBe('access-old');
    });

    it('keeps working when only the path of the API changes on the same host', async () => {
      writeStoredLogin(loginWith());
      process.env.FACTORIAL_BASE_URL = 'https://api.factorialhr.com/api/2027-01-01/resources';
      expect(await getUserAccessToken()).toBe('access-old');
    });

    it('refreshes a login made under overrides against those same hosts', async () => {
      process.env.FACTORIAL_OAUTH_TOKEN_URL = 'https://id.example.test/api/oauth/token';
      process.env.FACTORIAL_BASE_URL = 'https://api.example.test/resources';
      writeStoredLogin(
        loginWith({
          expires_at: NOW - 1,
          token_origin: 'https://id.example.test',
          api_origin: 'https://api.example.test',
        })
      );
      mockFetch.mockResolvedValueOnce(
        tokenResponse({ access_token: 'access-new', refresh_token: 'refresh-new' })
      );

      expect(await getUserAccessToken()).toBe('access-new');
      expect(mockFetch.mock.calls[0][0]).toBe('https://id.example.test/api/oauth/token');
      // The binding survives the refresh.
      expect(readStoredLogin()).toMatchObject({
        token_origin: 'https://id.example.test',
        api_origin: 'https://api.example.test',
      });
    });

    it('refuses a login made under overrides once they are gone', async () => {
      writeStoredLogin(
        loginWith({
          token_origin: 'https://id.example.test',
          api_origin: 'https://api.example.test',
        })
      );
      await expect(getUserAccessToken()).rejects.toThrow(ConfigurationError);
      expect(mockFetch).not.toHaveBeenCalled();
    });
  });

  describe('endpoint overrides', () => {
    it.each([
      ['FACTORIAL_OAUTH_TOKEN_URL', 'http://id.example.test/api/oauth/token'],
      ['FACTORIAL_OAUTH_AUTHORIZE_URL', 'http://id.example.test/oauth/authorize'],
      ['FACTORIAL_OAUTH_REVOKE_URL', 'http://id.example.test/api/oauth/revoke'],
    ])('refuses %s over plain http', (name, value) => {
      process.env[name] = value;
      expect(() => oauthEndpoints()).toThrow(ConfigurationError);
      expect(() => oauthEndpoints()).toThrow(new RegExp(name));
    });

    it('accepts plain http on a loopback address', () => {
      process.env.FACTORIAL_OAUTH_TOKEN_URL = 'http://127.0.0.1:4000/token';
      expect(oauthEndpoints().token).toBe('http://127.0.0.1:4000/token');
    });

    it('sends nothing when the token endpoint is plain http', async () => {
      writeStoredLogin(loginWith({ expires_at: NOW - 1, token_origin: 'http://id.example.test' }));
      process.env.FACTORIAL_OAUTH_TOKEN_URL = 'http://id.example.test/api/oauth/token';
      await expect(getUserAccessToken()).rejects.toThrow(ConfigurationError);
      expect(mockFetch).not.toHaveBeenCalled();
    });
  });
});
