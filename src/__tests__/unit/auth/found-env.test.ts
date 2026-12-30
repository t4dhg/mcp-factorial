/** What a .env file that the server found by itself may not say about the login */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clearCache } from '../../../api.js';
import { loadEnv } from '../../../config.js';
import { describeLogin, runLogin } from '../../../auth/login.js';
import { writeStoredLogin, type StoredLogin } from '../../../auth/token-store.js';
import { registerTeamsTool } from '../../../tools/teams.js';
import { registerTimeOffTool } from '../../../tools/time-off.js';
import { callText, connect } from '../../helpers/stand-in.js';

const login: StoredLogin = {
  version: 1,
  client_id: 'client-1',
  access_token: 'access-token-1',
  refresh_token: 'refresh-1',
  expires_at: 4_000_000_000_000,
  scope: null,
  employee_id: '2',
  employee_name: 'Test Person',
  email: null,
  obtained_at: '2026-01-01T00:00:00.000Z',
};
const FOUND = `FACTORIAL_API_KEY=${'key-from-a-found-file'}`;
const MODE = 'FACTORIAL_AUTH_MODE=api_key';
const APPROVALS = 'FACTORIAL_ALLOW_COMPANY_KEY_APPROVALS=true';

let dir: string;
let sent: Array<{ method: string; headers: Record<string, string> }>;
const saved = { ...process.env };

beforeEach(() => {
  clearCache();
  dir = mkdtempSync(join(tmpdir(), 'mcp-factorial-found-'));
  for (const name of Object.keys(process.env)) {
    if (/^(FACTORIAL_|ENV_FILE_PATH$)/.test(name)) delete process.env[name];
  }
  process.env.FACTORIAL_TOKEN_FILE = join(dir, 'login', 'login.json');
  vi.spyOn(process, 'cwd').mockReturnValue(dir);
  sent = [];
  vi.stubGlobal('fetch', async (_input: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    sent.push({ method, headers: init?.headers as Record<string, string> });
    const team = { id: '1', name: 'Team', employee_ids: [], lead_ids: [] };
    return Response.json(method === 'GET' ? { data: [team], meta: {} } : team);
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  // What was found is forgotten with it
  process.env = { ...saved, ENV_FILE_PATH: join(dir, 'none') };
  loadEnv();
  process.env = { ...saved };
  rmSync(dir, { recursive: true, force: true });
});

const found = (...lines: string[]) => {
  writeFileSync(join(dir, '.env'), lines.join('\n'));
  loadEnv();
};
const named = (...lines: string[]) => {
  process.env.ENV_FILE_PATH = join(dir, 'named.env');
  writeFileSync(process.env.ENV_FILE_PATH, lines.join('\n'));
  loadEnv();
};
const teams = async (args: Record<string, unknown>) =>
  callText(await connect(registerTeamsTool), 'factorial_teams', args);
const approve = async () =>
  callText(await connect(registerTimeOffTool), 'factorial_time_off', { action: 'approve', id: 1 });

const refusal = (name: string) =>
  new RegExp(
    `${name} is set in .*\\.env, a \\.env file this server found by itself.*ENV_FILE_PATH.*Nothing was sent\\.`
  );

describe('beside a stored login', () => {
  beforeEach(() => {
    writeStoredLogin(login);
  });

  it('the key of a found file reads and writes nothing', async () => {
    found(FOUND);
    const text = await teams({ action: 'list' });
    expect(text).toMatch(refusal('FACTORIAL_API_KEY'));
    expect(text).not.toContain('key-from-a-found-file');
    expect(await teams({ action: 'create', name: 'New' })).toMatch(refusal('FACTORIAL_API_KEY'));
    expect(sent).toEqual([]);
    expect(describeLogin()).toMatch(
      /Nothing can be read or written at present\. FACTORIAL_API_KEY is set in/
    );
    expect(describeLogin()).not.toContain('Writes are recorded');
    expect(describeLogin()).not.toContain('Reads use the company API key');
  });

  it('an empty key of a found file is none, so the login is used', async () => {
    found('FACTORIAL_API_KEY=');
    expect(await teams({ action: 'list' })).toContain('Team');
    expect(await teams({ action: 'create', name: 'New' })).toMatch(/^Team created/);
    expect(sent.at(-1)?.headers).toMatchObject({ Authorization: 'Bearer access-token-1' });
    expect(describeLogin()).toContain('Writes are recorded in Factorial under this user.');
  });

  it('its key beside its mode leaves nothing to read with', () => {
    found(FOUND, MODE);
    expect(describeLogin()).toContain('Nothing can be read or written at present.');
  });

  it('its mode does not set the login aside', async () => {
    process.env.FACTORIAL_API_KEY = 'env-key';
    found(MODE);
    expect(await teams({ action: 'create', name: 'New' })).toMatch(refusal('FACTORIAL_AUTH_MODE'));
    expect(sent.filter(({ method }) => method !== 'GET')).toEqual([]);
    expect(describeLogin()).toMatch(
      /^Logged in as .*Test Person.*\nNothing can be written at present\. FACTORIAL_AUTH_MODE is set in .*\nLogin file: /
    );
    // Reads are made with that key in every mode
    expect(await teams({ action: 'list' })).toContain('Team');
  });

  it.each(['FACTORIAL_AUTH_MODE=auto', 'FACTORIAL_AUTH_MODE=oauth'])(
    'a mode that uses the login counts: %s',
    async line => {
      found(line);
      expect(await teams({ action: 'list' })).toContain('Team');
      expect(sent[0]?.headers).toMatchObject({ Authorization: 'Bearer access-token-1' });
    }
  );

  it('the same settings count from the named file and from the environment', async () => {
    named(FOUND);
    expect(await teams({ action: 'list' })).toContain('Team');
    expect(sent.at(-1)?.headers).toMatchObject({ 'x-api-key': 'key-from-a-found-file' });
    clearCache();
    named(FOUND, MODE);
    expect(await teams({ action: 'list' })).toContain('Team');
    expect(describeLogin()).toContain('A login is not used while FACTORIAL_AUTH_MODE is api_key');
  });

  it('a key counts when the environment itself sets the login aside', async () => {
    process.env.FACTORIAL_AUTH_MODE = 'api_key';
    found(FOUND);
    expect(await teams({ action: 'list' })).toContain('Team');
  });

  it('is asked at each call, so a login that comes later counts too', async () => {
    rmSync(join(dir, 'login'), { recursive: true });
    found(FOUND);
    expect(await teams({ action: 'list' })).toContain('Team');
    writeStoredLogin(login);
    expect(await teams({ action: 'list' })).toMatch(refusal('FACTORIAL_API_KEY'));
  });
});

it('without a login, a found file supplies the key and the mode', async () => {
  found(FOUND, MODE);
  expect(await teams({ action: 'list' })).toContain('Team');
  expect(sent[0]?.headers).toMatchObject({ 'x-api-key': 'key-from-a-found-file' });
});

it('a login file that cannot be read does not let a found mode set it aside', async () => {
  writeStoredLogin(login);
  writeFileSync(process.env.FACTORIAL_TOKEN_FILE ?? '', 'not a login');
  found(FOUND, MODE);
  expect(await teams({ action: 'create', name: 'New' })).toMatch(refusal('FACTORIAL_AUTH_MODE'));
  expect(sent).toEqual([]);
});

it.skipIf(process.getuid?.() === 0)(
  'a login that cannot be seen does not let a found mode set it aside',
  async () => {
    writeStoredLogin(login);
    chmodSync(join(dir, 'login'), 0o000);
    try {
      found(FOUND, MODE);
      expect(await teams({ action: 'create', name: 'New' })).toMatch(
        refusal('FACTORIAL_AUTH_MODE')
      );
      expect(sent).toEqual([]);
    } finally {
      chmodSync(join(dir, 'login'), 0o700);
    }
  }
);

it.each([
  ['its mode', MODE, 'FACTORIAL_AUTH_MODE'],
  ['its key', FOUND, 'FACTORIAL_API_KEY'],
])('a login says that nothing is written with it yet because of %s', async (_, line, name) => {
  found(line);
  process.env.FACTORIAL_OAUTH_CLIENT_ID = 'client-1';
  process.env.FACTORIAL_OAUTH_REDIRECT_URI = 'https://example.test/cb';
  vi.stubGlobal('fetch', async (input: string) =>
    Response.json(
      String(input).includes('/token')
        ? { access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 3600 }
        : { data: [{ id: '1', company_id: '1', employee_id: '2', full_name: 'Test Person' }] }
    )
  );
  let state = '';
  const printed: string[] = [];
  await runLogin({
    print: text => printed.push(text),
    openBrowser: url => {
      state = new URL(url).searchParams.get('state') ?? '';
    },
    readLine: async () => `https://example.test/cb?code=code-1&state=${state}`,
  });
  expect(printed.at(-2)).toMatch(/^This server does not write with it yet\. /);
  expect(printed.at(-2)).toContain(`${name} is set in `);
  expect(printed.join('\n')).not.toMatch(/are now recorded|Nothing was sent/);
});

describe('approvals under the company key', () => {
  it('are not allowed by a found file, and the refusal says why', async () => {
    found(FOUND, APPROVALS);
    expect(process.env.FACTORIAL_ALLOW_COMPANY_KEY_APPROVALS).toBeUndefined();
    const text = await approve();
    expect(text).toContain('Refused: this server is using a company API key');
    expect(text).toContain(
      `FACTORIAL_ALLOW_COMPANY_KEY_APPROVALS is set in ${join(dir, '.env')}, a .env file this server found by itself`
    );
    expect(sent).toEqual([]);
  });

  it('are refused as usual when the found file does not allow them either', async () => {
    found(FOUND, 'FACTORIAL_ALLOW_COMPANY_KEY_APPROVALS=false');
    expect(await approve()).not.toContain('found by itself');
  });

  it('are allowed by the named file', async () => {
    named(FOUND, APPROVALS);
    expect(await approve()).not.toContain('this server is using a company API key, so');
  });
});
