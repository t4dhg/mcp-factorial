import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installAttribution } from '../../../auth/attribution.js';
import {
  deleteStoredLogin,
  writeStoredLogin,
  type StoredLogin,
} from '../../../auth/token-store.js';
import { clearCache } from '../../../api/index.js';
import { factorialRequest } from '../../../http-client.js';
import { registerTimeOffPrompts } from '../../../prompts/time-off.js';
import { registerEmployeeResources } from '../../../resources/employees.js';
import { connect, inventEmployees, standInFetch } from '../../helpers/stand-in.js';

const login = (employee: string): StoredLogin => ({
  version: 1,
  client_id: 'client-1',
  access_token: `access-${employee}`,
  refresh_token: `refresh-${employee}`,
  expires_at: 4_000_000_000_000,
  scope: null,
  employee_id: employee,
  employee_name: `Person ${employee}`,
  email: null,
  obtained_at: '2026-01-01T00:00:00.000Z',
});

describe('a prompt or a resource, and the login that it began with', () => {
  let dir: string;
  /** What happens at the first request */
  let meanwhile: () => void;
  let tokens: Array<string | null>;
  const held = (register: (server: McpServer) => void) =>
    connect(server => {
      installAttribution(server);
      register(server);
    });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mcp-factorial-prompt-login-'));
    vi.stubEnv('FACTORIAL_TOKEN_FILE', join(dir, 'login.json'));
    vi.stubEnv('FACTORIAL_API_KEY', 'test-key');
    clearCache();
    writeStoredLogin(login('2'));
    meanwhile = () => {};
    tokens = [];
    const answer = standInFetch({
      '/employees/employees': inventEmployees(230),
      '/timeoff/leaves': [],
    });
    vi.stubGlobal('fetch', (...asked: Parameters<typeof answer>) => {
      tokens.push(new Headers(asked[1]?.headers).get('authorization'));
      meanwhile();
      meanwhile = () => {};
      return answer(...asked);
    });
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it.each<[string, () => void, boolean]>([
    ['another person logs in', () => writeStoredLogin(login('3')), false],
    ['the person logs out', () => deleteStoredLogin(), false],
    ['the token is renewed', () => writeStoredLogin({ ...login('2'), access_token: 'new' }), true],
  ])('a prompt when %s meanwhile', async (_, change, given) => {
    const client = await held(registerTimeOffPrompts);
    const ask = () =>
      client.getPrompt({ name: 'time_off_report', arguments: { employee_id: '2' } });
    meanwhile = change;
    if (given) expect((await ask()).messages).toHaveLength(1);
    else await expect(ask()).rejects.toThrow('login of this server changed');
    // The next one is for the login of now
    expect((await ask()).messages).toHaveLength(1);
  });

  it.each([
    ['at its start', true],
    ['at its end', false],
  ])('a prompt when the login could not be read %s', async (_, first) => {
    const unreadable = () => writeFileSync(join(dir, 'login.json'), '{broken');
    if (first) unreadable();
    meanwhile = first ? () => writeStoredLogin(login('2')) : unreadable;
    const client = await held(registerTimeOffPrompts);
    const asked = { name: 'time_off_report', arguments: { employee_id: '2' } };
    expect((await client.getPrompt(asked)).messages).toHaveLength(1);
  });

  it('a list of employees among the resources is not of two logins', async () => {
    vi.stubEnv('FACTORIAL_API_KEY', '');
    const client = await held(registerEmployeeResources);
    const listed = async () =>
      (await client.listResources()).resources.filter(r => /employees/.test(r.uri)).length;
    meanwhile = () => writeStoredLogin(login('3'));
    expect(await listed()).toBe(0);
    expect(await listed()).toBe(230);
    expect(tokens.slice(0, 2)).toEqual(['Bearer access-2', 'Bearer access-3']);
  });

  it('a resource sends nothing more with another login, and with the key it is the same read', async () => {
    let read: () => Promise<unknown> = async () => {};
    const client = await held(server =>
      server.registerResource('two', 'test://two', {}, async uri => {
        await read();
        await read();
        return { contents: [{ uri: uri.href, text: 'read' }] };
      })
    );
    const ask = () => client.readResource({ uri: 'test://two' });
    read = () => factorialRequest('/employees/employees');
    meanwhile = () => writeStoredLogin(login('3'));
    expect((await ask()).contents).toHaveLength(1);
    vi.stubEnv('FACTORIAL_API_KEY', '');
    meanwhile = () => writeStoredLogin(login('2'));
    await expect(ask()).rejects.toThrow('login of this server changed');
    // Also when nothing was sent yet
    clearCache();
    let changed = false;
    read = () => {
      if (!changed) writeStoredLogin(login('3'));
      changed = true;
      return factorialRequest('/employees/employees');
    };
    await expect(ask()).rejects.toThrow('login of this server changed');
  });

  it('leaves the registered resources and prompts readable, templates included', async () => {
    const client = await held(server => {
      registerEmployeeResources(server);
      registerTimeOffPrompts(server);
    });
    expect((await client.listPrompts()).prompts.length).toBeGreaterThan(0);
    const { contents } = await client.readResource({ uri: 'factorial://employees/2' });
    expect(JSON.stringify(contents)).toContain('Person 2');
  });
});
