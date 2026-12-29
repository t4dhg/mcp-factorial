import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { installAttribution } from '../../auth/attribution.js';
import { deleteOne, patchOne, postOne, putOne } from '../../http-client.js';
import { connect } from '../helpers/stand-in.js';

const login = vi.hoisted(() => ({
  on: false,
  token: (): Promise<string> => Promise.resolve('first'),
}));
vi.mock('../../auth/mode.js', async original => ({
  ...(await original<typeof import('../../auth/mode.js')>()),
  getUserLogin: () => (login.on ? { employee_id: '1' } : undefined),
  writeActor: () =>
    login.on ? { kind: 'user', login: { employee_id: '1' } } : { kind: 'company' },
}));
vi.mock('../../auth/user-token.js', () => ({ getUserAccessToken: () => login.token() }));

describe('a write of a call that ends', () => {
  const stop = { now: () => Promise.resolve() };
  let sent: string[];
  let status: number;
  let client: Client;
  let call: Promise<unknown>;
  let outcome: unknown;

  beforeEach(() => {
    sent = [];
    status = 200;
    login.on = false;
    login.token = () => Promise.resolve('first');
    outcome = undefined;
    vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
    vi.stubGlobal('fetch', async (_: string, init?: RequestInit) => {
      sent.push(init?.method ?? 'GET');
      if (status === 401) await stop.now();
      return Response.json({ id: '1' }, { status });
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  /** Run the write inside a call; `stop.now()` resolves when the server knows that the call ended */
  async function run(write: () => Promise<unknown>) {
    const controller = new AbortController();
    client = await connect(installAttribution, server =>
      server.registerTool('write', { inputSchema: { id: z.number() } }, async (_, { signal }) => {
        stop.now = () =>
          new Promise(resolve => {
            signal.addEventListener('abort', () => resolve(), { once: true });
            controller.abort();
          });
        outcome = await write().catch((error: Error) => error.message);
        return { content: [] };
      })
    );
    call = client.callTool({ name: 'write', arguments: { id: 1 } }, undefined, {
      signal: controller.signal,
    });
    await expect(call).rejects.toThrow();
    await vi.waitFor(() => expect(outcome).toBeDefined());
  }

  it.each([
    ['POST', () => postOne('/x', {})],
    ['PUT', () => putOne('/x', 1, {})],
    ['PATCH', () => patchOne('/x', 1, {})],
    ['DELETE', () => deleteOne('/x', 1)],
  ])('is not sent with %s', async (_, write) => {
    await run(async () => {
      await stop.now();
      return write();
    });
    expect(outcome).toContain('This change was not sent to Factorial');
    expect(sent).toEqual([]);
  });

  it('is not sent when the call ends while the login is renewed', async () => {
    login.on = true;
    login.token = async () => {
      await stop.now();
      return 'first';
    };
    await run(() => postOne('/x', {}));
    expect(outcome).toContain('This change was not sent to Factorial');
    expect(sent).toEqual([]);
  });

  it('is not repeated with a new token after a 401', async () => {
    login.on = true;
    status = 401;
    await run(() => postOne('/x', {}));
    expect(outcome).toContain('This change was not sent to Factorial');
    expect(sent).toEqual(['POST']);
  });
});
