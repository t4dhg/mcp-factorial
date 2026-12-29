/**
 * What reaches Factorial of each argument that a write takes.
 *
 * Every action that writes one record is called as a client calls it, with a
 * different value in each argument, and confirmed when it asks. Each value must be in the
 * request, under the name of the argument or the one given below. A handler that
 * drops a field, or puts it in the place of another, changes what is found.
 *
 * Not here: `log_range` and `log_days`, which write many shifts, and a clocking
 * at the present moment (attendance/tool.test.ts), the path of each request
 * (reference.test.ts), and whether Factorial knows a field that it is sent.
 */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { clearCache } from '../../../api.js';
import { server } from '../../../tools/index.js';
import { TAKEN_ARGUMENTS } from '../../../tools/taken-arguments.js';
import leaves from '../../fixtures/leaves.json' with { type: 'json' };
import openShifts from '../../fixtures/open-shifts.json' with { type: 'json' };
import shifts from '../../fixtures/shifts.json' with { type: 'json' };

interface Property {
  type?: string;
  enum?: string[];
  anyOf?: Property[];
  items?: Property;
}

const client = new Client({ name: 'test-client', version: '0.0.0' });
const schemas: Record<string, Record<string, Property>> = {};
let openShift: object[] = [];
let writes: Array<{ path: string; body: Record<string, unknown> }> = [];

beforeAll(async () => {
  // Importing the server connects it to standard input and output
  await server.close();
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  for (const tool of (await client.listTools()).tools)
    schemas[tool.name] = tool.inputSchema.properties as Record<string, Property>;
});
beforeEach(() => {
  clearCache();
  writes = [];
  vi.stubEnv('FACTORIAL_API_KEY', 'test-key');
  vi.stubEnv('FACTORIAL_ALLOW_COMPANY_KEY_APPROVALS', 'true');
  vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '900');
  vi.stubGlobal('fetch', (input: string | URL, init?: RequestInit) => {
    const path = new URL(input).pathname.replace(/^.*\/resources/, '');
    if (path.endsWith('/credentials'))
      return Promise.resolve(Response.json({ data: [{ id: '1', company_id: '900' }] }));
    const id = /\/(\d+)$/.exec(path)?.[1] ?? '500';
    const shape = path.includes('shifts')
      ? shifts.data[0]
      : path.includes('leaves')
        ? { ...leaves.data[0], approved: null }
        : { full_name: 'Person', status: 'active' };
    const record = { ...shape, id, employee_id: '7' };
    if ((init?.method ?? 'GET') !== 'GET') {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      writes.push({ path, body });
      return Promise.resolve(Response.json({ ...record, ...body }));
    }
    const list = {
      data: path.endsWith('/open_shifts') ? openShift : [],
      meta: { has_next_page: false },
    };
    return Promise.resolve(Response.json(/\/\d+$/.test(path) ? record : list));
  });
});
afterAll(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await client.close();
});

/** Values that Factorial or the tool takes only in one form */
const GIVEN: Record<string, unknown> = {
  clock_in: '08:11',
  clock_out: '16:22',
  email: 'person@example.com',
  confirm: true,
  time: '08:33',
  override_approver: true,
};

/** A value like no other in the call */
function valueFor(action: string, name: string, schema: Property, position: number): unknown {
  if (name in GIVEN) return GIVEN[name];
  if (schema.enum) return schema.enum.at(-1);
  if (schema.anyOf) return valueFor(action, name, schema.anyOf[0], position);
  if (schema.type === 'array') return [valueFor(action, name, schema.items ?? {}, position)];
  if (schema.type === 'boolean') return false;
  if (schema.type === 'integer' || schema.type === 'number') return 100 + position;
  if (/date|_on$|_at$/.test(name)) return `2026-03-${String(position + 1).padStart(2, '0')}`;
  if (name === 'status') return action.includes('task') ? 'done' : 'closed';
  return `the ${name}`;
}

/** Where the value of an argument is in what was sent */
function placeOf(name: string, value: unknown): string {
  const same = (sent: unknown) =>
    JSON.stringify([sent].flat().map(String)) === JSON.stringify([value].flat().map(String));
  if (
    name === 'id' &&
    writes.every(({ path, body }) => path.endsWith(`/${value}`) || same(body.id))
  )
    return 'id';
  // Under its own name a list must still be a list
  const kept = (sent: unknown) => same(sent) && Array.isArray(sent) === Array.isArray(value);
  if (name !== 'id' && writes.some(({ body }) => kept(body[name]))) return name;
  const fields = writes.flatMap(({ body }) => Object.entries(body));
  const [field] = fields.find(([sentName, sent]) => sentName !== name && same(sent)) ?? [];
  if (field) return field;
  const other = fields.find(([sentName]) => sentName === name)?.[1];
  return other === undefined ? 'nowhere' : `sent as ${String(other)}`;
}

const MOVES_NOTHING = Symbol('the action always answers with an error');

/** Arguments that are sent under another name, or on purpose not at all */
const ELSEWHERE: Record<string, Record<string, string> | typeof MOVES_NOTHING> = {
  'factorial_ats create_candidate': { phone: 'phone_number' },
  'factorial_ats update_candidate': { phone: 'phone_number' },
  'factorial_ats create_application': {
    candidate_id: 'ats_candidate_id',
    job_posting_id: 'ats_job_posting_id',
  },
  'factorial_ats update_application': MOVES_NOTHING,
  'factorial_ats advance_application': MOVES_NOTHING,
  'factorial_attendance clock_in': { time: 'clock_in' },
  // The person chooses the open shift that gets the end
  'factorial_attendance clock_out': { time: 'clock_out', employee_id: 'nowhere' },
  'factorial_locations create': {
    address_line_1: 'address_line_one',
    address_line_2: 'address_line_two',
  },
  'factorial_locations update': {
    address_line_1: 'address_line_one',
    address_line_2: 'address_line_two',
  },
  'factorial_projects create': { starts_on: 'start_date', ends_on: 'due_date' },
  'factorial_projects update': { starts_on: 'start_date', ends_on: 'due_date' },
  'factorial_projects create_task': { description: 'content', ends_on: 'due_on' },
  'factorial_projects update_task': { description: 'content', ends_on: 'due_on' },
  'factorial_projects delete_task': { id: 'ids' },
  'factorial_training unenroll': { id: 'ids' },
  'factorial_training create_session': { starts_on: 'starts_at', ends_on: 'ends_at' },
  'factorial_training update_session': { starts_on: 'starts_at', ends_on: 'ends_at' },
  'factorial_time_off create': { half_day: 'sent as end_of_day' },
  'factorial_time_off update': { half_day: 'sent as end_of_day' },
  // Kept in this server's own log of writes
  'factorial_time_off approve': { override_approver: 'nowhere', override_reason: 'nowhere' },
  'factorial_time_off reject': { override_approver: 'nowhere', override_reason: 'nowhere' },
};

const writesOneRecord = ([, action]: [string, string]) =>
  !/^(list|get|by|search|download|status$|gaps$|audit$|log_)/.test(action);
const actions = Object.entries(TAKEN_ARGUMENTS)
  .flatMap(([tool, byAction]) => Object.keys(byAction).map(a => [tool, a] as [string, string]))
  .filter(writesOneRecord);

it('knows only actions that exist', () => {
  const known = new Set(actions.map(([tool, action]) => `${tool} ${action}`));
  expect(Object.keys(ELSEWHERE).filter(name => !known.has(name))).toEqual([]);
  expect(actions.length).toBeGreaterThan(40);
});

it.each(actions)('%s %s sends every argument in its place', async (tool, action) => {
  const args = Object.fromEntries(
    TAKEN_ARGUMENTS[tool][action]
      .filter(name => name !== 'confirmation_token')
      .map((name, i) => [name, valueFor(action, name, schemas[tool][name], i)])
  );
  const { date, employee_id } = args;
  const open = { ...openShifts.data[0], date, employee_id: String(employee_id) };
  openShift = action === 'clock_out' ? [{ ...open, clock_in: '08:00' }] : [];
  const run = async (more: Record<string, unknown> = {}) => {
    const { content } = await client.callTool({
      name: tool,
      arguments: { action, ...args, ...more },
    });
    return (content as Array<{ text: string }>).map(({ text }) => text).join('\n');
  };
  let text = await run();
  const token = /confirmation_token: (\S+)/.exec(text)?.[1];
  if (token) {
    expect(writes).toEqual([]);
    text = await run({ confirmation_token: token });
  }

  const expected = ELSEWHERE[`${tool} ${action}`] ?? {};
  if (expected === MOVES_NOTHING) return expect(writes).toEqual([]);
  expect(writes, text).not.toEqual([]);
  delete args.confirm;
  const places = Object.entries(args).map(([name, value]) => [name, placeOf(name, value)]);
  expect(Object.fromEntries(places.filter(([name, place]) => name !== place))).toEqual(expected);
});
