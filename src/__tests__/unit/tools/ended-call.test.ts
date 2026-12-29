import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { PlannedWrite } from '../../../attendance/planner.js';
import { clearCache } from '../../../api.js';
import { auditLogger } from '../../../audit.js';
import { installAttribution } from '../../../auth/attribution.js';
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
    expect(result?.failed.slice(-2).map(({ error }) => error)).toEqual(
      Array(2).fill('This change was not sent to Factorial: the client had already ended the call.')
    );
  });
});
