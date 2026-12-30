import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { cache } from '../../../cache.js';
import { installAttribution } from '../../../auth/attribution.js';
import { registerAtsTool } from '../../../tools/ats.js';
import { registerEmployeesTool } from '../../../tools/employees.js';
import { registerTeamsTool } from '../../../tools/teams.js';
import { clearShown } from '../../../tools/questions.js';
import { callText, connect } from '../../helpers/stand-in.js';

/** The people of team 1 */
let members: string[];
let writes: string[];
/** What a read waits for */
let reading: Promise<void>;
/** Whether the team never answers */
let hangs: boolean;
let client: Client;

const people = ['1', '2', '3'].map(id => ({
  id,
  first_name: 'Person',
  last_name: id,
  full_name: `Person ${id}`,
  email: `person.${id}@example.com`,
  active: true,
}));

beforeEach(async () => {
  cache.clear();
  clearShown();
  [members, writes, hangs] = [['1', '2'], [], false];
  reading = Promise.resolve();
  vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const path = new URL(input).pathname.replace(/^.*\/resources/, '');
    const team = { id: '1', name: 'Team', employee_ids: members, lead_ids: ['1'] };
    const posting = { id: '1', title: 'Post', status: 'draft' };
    const one = /teams/.test(path) ? team : /job_postings/.test(path) ? posting : people[0];
    if ((init?.method ?? 'GET') !== 'GET') {
      writes.push(`${init!.method} ${path}`);
      return Response.json({ ...one, ...(JSON.parse(String(init!.body)) as object) });
    }
    if (hangs && /teams/.test(path)) return new Promise(() => {});
    await reading;
    if (/\/\d+$/.test(path)) return Response.json(one);
    const data = /employees/.test(path) ? people : [one];
    return Response.json({ data, meta: { has_next_page: false, total: data.length } });
  });
  // As the server does it: the order of the calls comes with the attribution
  client = await connect((server: McpServer) => {
    installAttribution(server);
    for (const register of [registerTeamsTool, registerEmployeesTool, registerAtsTool])
      register(server);
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const ASKS: Array<[tool: string, args: Record<string, unknown>]> = [
  ['factorial_teams', { action: 'update', id: 1, employee_ids: [] }],
  ['factorial_teams', { action: 'update', id: 1, lead_ids: [2] }],
  ['factorial_teams', { action: 'delete', id: 1 }],
  ['factorial_employees', { action: 'terminate', id: 1, terminated_on: '2026-03-31' }],
  ['factorial_employees', { action: 'update', id: 1, email: 'new@example.com' }],
  ['factorial_employees', { action: 'update', id: 1, manager_id: 2 }],
  [
    'factorial_employees',
    { action: 'create', first_name: 'Person', last_name: '1', email: 'person.1@example.com' },
  ],
  ['factorial_ats', { action: 'create_posting', title: 'Post', status: 'published' }],
  ['factorial_ats', { action: 'update_posting', id: 1, status: 'unlisted' }],
];

describe.each(ASKS)('%s %j', (tool, args) => {
  const confirmed = () => callText(client, tool, { ...args, confirm: true });

  it('writes nothing for confirmations that are sent at once, without a question', async () => {
    for (const text of await Promise.all([1, 2, 3].map(confirmed)))
      expect(text).toContain('Nothing has been changed.');
    expect(writes).toEqual([]);
  });

  it('writes once for confirmations that are sent at once, after the question', async () => {
    expect(await callText(client, tool, args)).toContain('Nothing has been changed.');
    const texts = await Promise.all([1, 2, 3].map(confirmed));
    expect(texts.filter(text => text.includes('Nothing has been changed.'))).toHaveLength(2);
    expect(writes).toHaveLength(1);
  });
});

it.each(ASKS.filter(([, { action }]) => action !== 'create_posting'))(
  '%s %j takes no confirmation of a question whose call was cancelled',
  async (tool, args) => {
    let answer = () => {};
    reading = new Promise(resolve => (answer = resolve));
    const cancel = new AbortController();
    const asking = client.callTool({ name: tool, arguments: args }, undefined, {
      signal: cancel.signal,
    });
    await new Promise(resolve => setTimeout(resolve, 5));
    cancel.abort();
    await expect(asking).rejects.toThrow();
    await new Promise(resolve => setTimeout(resolve, 5));
    answer();
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(await callText(client, tool, { ...args, confirm: true })).toContain(
      'Nothing has been changed.'
    );
    expect(writes).toEqual([]);
    await callText(client, tool, { ...args, confirm: true });
    expect(writes).toHaveLength(1);
  }
);

describe('the question about who is in a team', () => {
  const only1 = { action: 'update', id: 1, employee_ids: [1] };
  const ask = (more = {}) => callText(client, 'factorial_teams', { ...only1, ...more });

  it('is asked again when the team has other people by then', async () => {
    expect(await ask()).toContain('taken out: 2 "Person 2".');
    members = ['1', '3'];
    const again = await ask({ confirm: true });
    expect(again).toContain('taken out: 3 "Person 3".');
    expect(again).toContain('Nothing has been changed.');
    expect(writes).toEqual([]);
    expect(await ask({ confirm: true })).toContain('updated');
    expect(writes).toEqual(['PATCH /teams/teams/1']);
  });

  it('is the same one when Factorial gives the same people in another order', async () => {
    members = ['3', '1', '2'];
    await ask();
    members = ['2', '3', '1'];
    expect(await ask({ confirm: true })).toContain('updated');
  });

  it('comes before a client gives up, also when the team does not answer', async () => {
    hangs = true;
    vi.useFakeTimers();
    let text = '';
    void ask().then(came => (text = came));
    await vi.advanceTimersByTimeAsync(45_000);
    expect(text).toContain('who is taken out is not known');
  });
});

it.each([
  ['a b', 'a\nb'],
  ['a b', 'a\u202eb'],
  [undefined, ''],
])('does not take a confirmation with the reason %j for one with %j', async (asked, sent) => {
  const terminate = { action: 'terminate', id: 1, terminated_on: '2026-03-31' };
  const send = (more: object) => callText(client, 'factorial_employees', { ...terminate, ...more });
  await send({ termination_reason: asked });
  const text = await send({ termination_reason: sent, confirm: true });
  expect(text).toContain('Nothing has been changed.');
  expect(text).not.toMatch(/a\nb|\u202e/);
  expect(writes).toEqual([]);
});

it('does not take a confirmation without a description for one with an empty description', async () => {
  const create = { action: 'create_posting', title: 'Post', status: 'published' };
  await callText(client, 'factorial_ats', create);
  const more = { ...create, description: '', confirm: true };
  expect(await callText(client, 'factorial_ats', more)).toContain('Nothing has been changed.');
  expect(writes).toEqual([]);
});

it('lets each record of a long list be confirmed after all questions were asked', async () => {
  const ids = Array.from({ length: 150 }, (_, i) => i + 1);
  for (const id of ids) await callText(client, 'factorial_teams', { action: 'delete', id });
  for (const id of ids)
    await callText(client, 'factorial_teams', { action: 'delete', id, confirm: true });
  expect(writes).toHaveLength(150);
});
