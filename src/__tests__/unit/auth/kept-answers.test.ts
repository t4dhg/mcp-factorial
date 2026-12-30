/**
 * What was read with one login may not answer for another one: the second
 * person may be allowed to see less.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getEmployee, listAllEmployees } from '../../../api/employees.js';
import { clearResolvedNames, resolveEmployeeName } from '../../../attendance/identity.js';
import {
  deleteStoredLogin,
  writeStoredLogin,
  type StoredLogin,
} from '../../../auth/token-store.js';
import { readerKey } from '../../../auth/mode.js';
import { clockOf } from '../../../attendance/zone.js';
import { cache } from '../../../cache.js';
import { clearShown } from '../../../tools/questions.js';
import { aboutTarget, whatItWas } from '../../../tools/targets.js';

const loginOf = (employee: string, overrides: Partial<StoredLogin> = {}): StoredLogin => ({
  version: 1,
  client_id: 'client-1',
  access_token: `access-of-${employee}`,
  refresh_token: `refresh-of-${employee}`,
  expires_at: Date.now() + 30 * 60 * 1000,
  scope: null,
  employee_id: employee,
  employee_name: null,
  email: null,
  obtained_at: '2026-01-01T00:00:00.000Z',
  ...overrides,
});

const answer = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });

/** Each token sees another name, so that an answer shows whose it is */
const seenBy = (token: string | null) => ({
  id: '9',
  company_id: '1',
  full_name: `Seen by ${token}`,
  name: `Seen by ${token}`,
  employee_ids: [],
  lead_ids: [],
});

describe('answers that are kept', () => {
  let dir: string;
  const saved = { ...process.env };
  const sent = vi.fn();
  const authorization = (init?: RequestInit) => new Headers(init?.headers).get('Authorization');

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mcp-factorial-kept-'));
    process.env.FACTORIAL_TOKEN_FILE = join(dir, 'login.json');
    delete process.env.FACTORIAL_API_KEY;
    sent.mockImplementation(async (_url: unknown, init?: RequestInit) =>
      answer(seenBy(authorization(init)))
    );
    vi.stubGlobal('fetch', sent);
    cache.clear();
    clearResolvedNames();
    clearShown();
    writeStoredLogin(loginOf('2'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    process.env = { ...saved };
    vi.unstubAllGlobals();
  });

  it('answer the same login again without a request', async () => {
    await getEmployee(9);
    await getEmployee(9);
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it('are still there after the token of the login was refreshed', async () => {
    await getEmployee(9);
    writeStoredLogin(loginOf('2', { access_token: 'access-new', refresh_token: 'refresh-new' }));
    await getEmployee(9);
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it('are not given to the next person', async () => {
    await getEmployee(9);
    writeStoredLogin(loginOf('3'));
    expect((await getEmployee(9)).full_name).toBe('Seen by Bearer access-of-3');
  });

  it('are not given when the login is removed', async () => {
    await getEmployee(9);
    deleteStoredLogin();
    await expect(getEmployee(9)).rejects.toThrow('FACTORIAL_API_KEY is not set');
  });

  it('are not given when the same person logs in again, which can allow less', async () => {
    await getEmployee(9);
    writeStoredLogin(loginOf('2', { obtained_at: '2026-02-01T00:00:00.000Z' }));
    await getEmployee(9);
    expect(sent).toHaveBeenCalledTimes(2);
  });

  it('are not given while the login cannot be read', async () => {
    await getEmployee(9);
    process.env.FACTORIAL_AUTH_MODE = 'nonsense';
    await expect(getEmployee(9)).rejects.toThrow('FACTORIAL_AUTH_MODE must be');
  });

  it('are not kept when the login changes while the answer is on its way', async () => {
    let arrive = (_: Response): void => {};
    sent.mockImplementationOnce(() => new Promise<Response>(resolve => (arrive = resolve)));
    const first = getEmployee(9);
    await vi.waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
    writeStoredLogin(loginOf('3'));
    arrive(answer(seenBy('Bearer access-of-2')));
    await first;
    expect((await getEmployee(9)).full_name).toBe('Seen by Bearer access-of-3');
  });

  it('are not shared with the next person while the list is on its way', async () => {
    sent.mockImplementation(async (_url: unknown, init?: RequestInit) => {
      const body = answer([seenBy(authorization(init))]);
      await new Promise(resolve => setTimeout(resolve, 100));
      return body;
    });
    // The cache knows the first login already, as after any earlier read
    cache.get('anything');
    const names = async () => (await listAllEmployees()).map(one => one.full_name);
    const first = names();
    await vi.waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
    writeStoredLogin(loginOf('3'));
    expect(await names()).toEqual(['Seen by Bearer access-of-3']);
    expect(await first).toHaveLength(1);
  });

  it('stay when reads are made with the API key, whoever is logged in', async () => {
    process.env.FACTORIAL_API_KEY = 'test-key';
    cache.clear();
    await getEmployee(9);
    writeStoredLogin(loginOf('3'));
    await getEmployee(9);
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it('are not given when the login is for another address', async () => {
    await getEmployee(9);
    const before = readerKey();
    writeStoredLogin(loginOf('2', { api_origin: 'https://api.example.com' }));
    expect(readerKey()).not.toBe(before);
  });

  it('are forgotten when the login could not be read in between', async () => {
    await getEmployee(9);
    process.env.FACTORIAL_AUTH_MODE = 'nonsense';
    expect(readerKey()).toBe('unreadable');
    expect(cache.get('anything')).toBeUndefined();
    expect(cache.stats().size).toBe(0);
  });

  it('keep a zone for the same login', async () => {
    sent.mockImplementation(async (url: unknown) =>
      answer(
        String(url).includes('/locations/')
          ? { id: '5', timezone: 'Asia/Tokyo' }
          : { ...seenBy(null), location_id: '5' }
      )
    );
    await clockOf(9);
    expect((await clockOf(9)).zone).toContain('Asia/Tokyo');
    expect(sent.mock.calls.filter(([url]) => String(url).includes('/locations/'))).toHaveLength(1);
  });

  it.each([
    ['a zone', () => answer({ id: '5', timezone: 'America/Lima' })],
    ['no zone', () => new Response('{}', { status: 403 })],
  ])('hold for %s that was still being read', async (_, late) => {
    let arrive = (_response: Response): void => {};
    let zones = 0;
    sent.mockImplementation(async (url: unknown, init?: RequestInit) => {
      if (!String(url).includes('/locations/')) {
        return answer({ ...seenBy(authorization(init)), location_id: '5' });
      }
      zones += 1;
      if (zones === 1) return new Promise<Response>(resolve => (arrive = resolve));
      return answer({ id: '5', timezone: 'Asia/Tokyo' });
    });
    const first = clockOf(9);
    await vi.waitFor(() => expect(zones).toBe(1));
    writeStoredLogin(loginOf('3'));
    arrive(late());
    await first;
    expect((await clockOf(9)).zone).toContain('Asia/Tokyo');
  });

  it('hold for the names of attendance too', async () => {
    expect(await resolveEmployeeName(9)).toBe('Seen by Bearer access-of-2');
    writeStoredLogin(loginOf('3'));
    expect(await resolveEmployeeName(9)).toBe('Seen by Bearer access-of-3');
  });

  it('hold for what a question showed', async () => {
    expect(await aboutTarget('delete_team', 9, 'Sure?')).toContain('access-of-2');
    expect(await whatItWas('delete_team', 9)).not.toContain('The question showed');
    writeStoredLogin(loginOf('3'));
    const was = await whatItWas('delete_team', 9);
    expect(was).toContain('access-of-3');
    expect(was).not.toContain('access-of-2');
  });
});
