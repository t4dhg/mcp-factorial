/** What an action cannot do without, asked of every action through the server as a client sees it */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { server } from '../../../tools/index.js';
import { formatCategory, NOT_WORKING } from '../../../tools/shared.js';
import { TAKEN_ARGUMENTS } from '../../../tools/taken-arguments.js';
import { inventEmployees, standInFetch, type StandInRequest } from '../../helpers/stand-in.js';

const client = new Client({ name: 'test-client', version: '0.0.0' });

beforeAll(async () => {
  // Importing the server connects it to standard input and output
  await server.close();
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  vi.stubEnv('FACTORIAL_API_KEY', 'test-key');
  vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '1');
  vi.stubGlobal('fetch', standInFetch({ '/employees/employees': inventEmployees(2) }, requests));
});
afterAll(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await client.close();
});

const SEGMENTS = [{ clock_in: '09:00', clock_out: '17:00' }];
const VALUES: Record<string, unknown> = {
  start_on: '2026-03-02',
  finish_on: '2026-03-02',
  end_on: '2026-03-02',
  date: '2026-03-02',
  terminated_on: '2026-03-02',
  email: 'test@example.com',
  segments: SEGMENTS,
  days: [{ date: '2026-03-02', segments: SEGMENTS }],
};

/** Asked for only by the kind of request that is the default, so it is not always required */
const SOMETIMES = ['factorial_attendance create_edit_request date'];

/** What was refused for something else before anything was asked of Factorial */
const refused: string[] = [];
const requests: StandInRequest[] = [];

/** Adds what the refusal names until nothing is asked for any more */
async function askedFor(name: string, action: string): Promise<string[]> {
  const given: Record<string, unknown> = {};
  for (;;) {
    requests.length = 0;
    const result = await client.callTool({ name, arguments: { action, ...given } });
    const text = (result.content as Array<{ text: string }>).map(c => c.text).join('\n');
    const words = /^Error: (.*?) (?:is|are) required/.exec(text)?.[1].replace(/\([^)]*\)/g, '');
    const missing = (words?.match(/\w+/g) ?? []).filter(word =>
      TAKEN_ARGUMENTS[name][action].includes(word)
    );
    expect(
      missing.filter(one => one in given),
      `${name} ${action}: ${text}`
    ).toEqual([]);
    if (missing.length === 0) {
      if (/^(Error|MCP error)/.test(text) && requests.length === 0) {
        refused.push(`${name} ${action}: ${text}`);
      }
      return Object.keys(given)
        .filter(one => !SOMETIMES.includes(`${name} ${action} ${one}`))
        .sort();
    }
    for (const one of missing) given[one] = VALUES[one] ?? (/(^|_)id$/.test(one) ? 1 : 'xx');
  }
}

it('factorial_discover marks what each action refuses to go without', async () => {
  // The name of the person is read once and kept, so that it is no request of an action below
  await askedFor('factorial_attendance', 'create');
  refused.length = 0;
  const asked: string[] = [];
  const marked: string[] = [];
  for (const [name, actions] of Object.entries(TAKEN_ARGUMENTS)) {
    const text = formatCategory(name.replace('factorial_', ''));
    for (const action of Object.keys(actions)) {
      if (NOT_WORKING.has(`${name} ${action}`)) continue;
      const line = new RegExp(`^- ${action}(?:: (.*))?$`, 'm').exec(text);
      const required = [...(line?.[1] ?? '').matchAll(/(\w+)\*/g)].map(found => found[1]);
      marked.push(`${name} ${action}: ${required.sort().join(', ')}`);
      asked.push(`${name} ${action}: ${(await askedFor(name, action)).join(', ')}`);
    }
  }
  expect(marked).toEqual(asked);
  // An update takes any one of its fields, and these three something that no single parameter is
  expect(refused.filter(one => !/ update\w*: Error: nothing to update\. Give/.test(one))).toEqual([
    expect.stringMatching(/^factorial_attendance list: Error: .*without bounds/),
    expect.stringMatching(/^factorial_documents download_payslips: Error: .*requires OAuth2/),
    expect.stringMatching(/^factorial_projects create_time: Error: give attendance_shift_id, /),
  ]);
});
