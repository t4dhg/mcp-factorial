import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { PlannedWrite } from '../../../attendance/planner.js';
import { clearCache } from '../../../api.js';
import { auditLogger } from '../../../audit.js';
import { installAttribution } from '../../../auth/attribution.js';
import { writeStoredLogin } from '../../../auth/token-store.js';
import { executeBackfill, type BackfillResult } from '../../../attendance/backfill.js';
import { registerEmployeesTool } from '../../../tools/employees.js';
import { registerTeamsTool } from '../../../tools/teams.js';
import {
  callText,
  connect,
  inventEmployees,
  standInFetch,
  type StandInRequest,
} from '../../helpers/stand-in.js';

describe('a call that the client ended', () => {
  let requests: StandInRequest[];
  let client: Client;
  /** Lets the reads that wait go on */
  let release: () => void;

  beforeEach(async () => {
    clearCache();
    requests = [];
    vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
    const held = new Promise<void>(resolve => (release = resolve));
    const answer = standInFetch(
      { '/employees/employees': inventEmployees(3), '/teams/teams': [{ id: '1', name: 'One' }] },
      requests
    );
    vi.stubGlobal('fetch', async (...given: Parameters<typeof answer>) => {
      const response = await answer(...given);
      if (requests.at(-1)?.path === '/employees/employees') await held;
      return response;
    });
    client = await connect(installAttribution, registerEmployeesTool, registerTeamsTool);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  const create = {
    action: 'create',
    first_name: 'New',
    last_name: 'Person',
    email: 'n@example.com',
  };
  const writes = () => requests.filter(request => request.method !== 'GET');

  it('sends no write after its reads', async () => {
    const stop = new AbortController();
    const failures = () =>
      auditLogger
        .getRecentLogs(1000)
        .filter(entry => /already ended the call/.test(entry.error ?? ''));
    const before = failures().length;
    const call = client.callTool({ name: 'factorial_employees', arguments: create }, undefined, {
      signal: stop.signal,
    });
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    stop.abort('waited too long');
    await expect(call).rejects.toThrow();
    // The notice travels after the abort; another call is answered after it
    await callText(client, 'factorial_teams', { action: 'get', id: 1 });
    release();
    await vi.waitFor(() => expect(failures()).toHaveLength(before + 1));
    expect(writes()).toEqual([]);
  });

  it('is not one whose client still waits, also when another call was ended', async () => {
    const stop = new AbortController();
    const ended = client.callTool({ name: 'factorial_employees', arguments: create }, undefined, {
      signal: stop.signal,
    });
    const waiting = client.callTool({
      name: 'factorial_employees',
      arguments: { ...create, email: 'waiting@example.com' },
    });
    await vi.waitFor(() => expect(requests.length).toBeGreaterThan(0));
    stop.abort();
    await expect(ended).rejects.toThrow();
    await callText(client, 'factorial_teams', { action: 'get', id: 1 });
    release();
    await waiting;
    expect(writes().map(request => (request.body as { email: string }).email)).toEqual([
      'waiting@example.com',
    ]);
  });

  it('stops a bulk entry between two records', async () => {
    const stop = new AbortController();
    const shift = { segment: 1, clock_in: '09:00', clock_out: '10:00' };
    const days = ['2026-06-15', '2026-06-16', '2026-06-17'];
    let result: BackfillResult | undefined;
    const answer = fetch;
    vi.stubGlobal('fetch', async (...given: Parameters<typeof fetch>) => {
      const response = await answer(...given);
      if (writes().length === 1 && !stop.signal.aborted) {
        stop.abort();
        await callText(client, 'factorial_teams', { action: 'get', id: 1 });
      }
      return response;
    });
    client = await connect(installAttribution, registerTeamsTool, server =>
      server.registerTool('bulk', { inputSchema: { id: z.number() } }, async () => {
        result = await executeBackfill(
          1,
          days.map(date => ({ ...shift, date })) as unknown as PlannedWrite[]
        );
        return { content: [] };
      })
    );
    const call = client.callTool({ name: 'bulk', arguments: { id: 1 } }, undefined, {
      signal: stop.signal,
    });
    await expect(call).rejects.toThrow();
    await vi.waitFor(() => expect(result).toBeDefined());
    expect(writes()).toHaveLength(1);
    expect(result?.callEnded).toBe(true);
    expect(result?.notAttempted.map(({ date }) => date).slice(-2)).toEqual(days.slice(1));
    expect(result?.failed.map(({ error }) => error).join()).not.toContain('not sent');
  });
});

describe('a server that is told to stop', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('waits for the call that is writing, and for no other, and sends no other write', async () => {
    // Being told to stop is for good, so this module is one of its own
    vi.resetModules();
    const { installAttribution, finishWrites } = await import('../../../auth/attribution.js');
    const { factorialRequest } = await import('../../../http-client.js');
    vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
    const sent: string[] = [];
    const answers: Array<() => void> = [];
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
      sent.push(`${init.method} ${new URL(url).pathname.split('/').at(-1)}`);
      return new Promise<Response>(resolve =>
        answers.push(() => resolve(Response.json({ id: '1' })))
      );
    });
    const told: string[] = [];
    const client = await connect(installAttribution, server => {
      server.registerTool('write', { inputSchema: {} }, async () => {
        await factorialRequest('/teams/first', { method: 'POST', body: { name: 'a' } });
        told.push('first saved');
        await factorialRequest('/teams/second', { method: 'POST', body: { name: 'a' } }).catch(
          (e: Error) => told.push(e.message)
        );
        return { content: [] };
      });
      server.registerTool('read', { inputSchema: {} }, async () => {
        await factorialRequest('/teams/read');
        return { content: [] };
      });
    });
    void client.callTool({ name: 'write', arguments: {} }).catch(() => undefined);
    void client.callTool({ name: 'read', arguments: {} }).catch(() => undefined);
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    let over = false;
    const finished = finishWrites(60_000).then(() => (over = true));
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(over).toBe(false);
    answers[sent.indexOf('POST first')]();
    await finished;
    expect(told).toEqual([
      'first saved',
      expect.stringMatching(/^This change was not sent to Factorial: .* told to stop\.$/),
    ]);
    expect(sent.sort()).toEqual(['GET read', 'POST first']);
  });

  it('answers a call that has written while the login is renewed for its next write', async () => {
    vi.resetModules();
    const { installAttribution, finishWrites } = await import('../../../auth/attribution.js');
    const { finishRefreshes } = await import('../../../auth/user-token.js');
    const { factorialRequest } = await import('../../../http-client.js');
    const directory = mkdtempSync(join(tmpdir(), 'ended-'));
    vi.stubEnv('FACTORIAL_TOKEN_FILE', join(directory, 'login.json'));
    const login = {
      version: 1 as const,
      client_id: 'test-id',
      access_token: 'access-old',
      refresh_token: 'refresh-old',
      expires_at: Date.now() + 3_600_000,
      scope: null,
      employee_id: '1',
      employee_name: null,
      email: null,
      obtained_at: '2026-01-01T00:00:00.000Z',
    };
    writeStoredLogin(login);
    const sent: string[] = [];
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
      sent.push(`${init.method} ${new URL(url).pathname.split('/').at(-1)}`);
      // The token has run out when the first change is saved, and its renewal takes long
      if (url.includes('/oauth/token')) return new Promise(() => undefined);
      writeStoredLogin({ ...login, expires_at: 1 });
      return Promise.resolve(Response.json({ id: '1' }));
    });
    const told: unknown[] = [];
    const client = await connect(installAttribution, server => {
      server.registerTool('write', { inputSchema: {} }, async () => {
        await factorialRequest('/teams/first', { method: 'POST', body: { name: 'a' } });
        await factorialRequest('/teams/second', { method: 'POST', body: { name: 'a' } }).catch(
          (e: Error) => told.push(e.name)
        );
        // The same for a read that follows a change, which does not say that the change was not sent
        await factorialRequest('/teams/third').catch((e: Error) => told.push(e.message));
        return { content: [{ type: 'text', text: 'one of two' }] };
      });
      server.registerTool('read', { inputSchema: {} }, async () => {
        await factorialRequest('/teams/read');
        return { content: [] };
      });
    });
    const answered = client.callTool({ name: 'write', arguments: {} });
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    const read = vi.fn();
    void client.callTool({ name: 'read', arguments: {} }).then(read, read);
    await new Promise(resolve => setTimeout(resolve, 20));
    const began = performance.now();
    void finishRefreshes(5_000);
    await finishWrites(5_000);
    expect(performance.now() - began).toBeLessThan(1_000);
    expect((await answered).content).toEqual([
      { type: 'text', text: 'one of two' },
      { type: 'text', text: expect.stringContaining('recorded this action under employee 1') },
    ]);
    expect(told).toEqual([
      'CallEndedError',
      'This request was not sent, because this server was told to stop.',
    ]);
    expect(sent).toEqual(['POST first', 'POST token']);
    // One that has changed nothing is not answered, as before
    expect(read).not.toHaveBeenCalled();
    process.emit('exit', 0);
    rmSync(directory, { recursive: true });
  });

  it('waits no longer than it is given', async () => {
    vi.resetModules();
    const { installAttribution, finishWrites, noteWrite } =
      await import('../../../auth/attribution.js');
    const client = await connect(installAttribution, server =>
      server.registerTool('write', { inputSchema: {} }, () => {
        noteWrite();
        return new Promise(() => undefined);
      })
    );
    void client.callTool({ name: 'write', arguments: {} }).catch(() => undefined);
    await new Promise(resolve => setTimeout(resolve, 20));
    const began = performance.now();
    await finishWrites(50);
    expect(performance.now() - began).toBeGreaterThan(40);
  });
});
