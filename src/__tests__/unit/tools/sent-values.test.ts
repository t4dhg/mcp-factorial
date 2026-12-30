/**
 * What reaches Factorial of each argument that a write takes.
 *
 * Every action that writes one record is called as a client calls it, with a
 * different value in each argument, and confirmed when it asks. Each value must be in the
 * request, under the name of the argument or the one given below. A handler that
 * drops a field, or puts it in the place of another, changes what is found.
 *
 * Not here: `log_range` and `log_days`, which write many shifts, and a clocking
 * at the present moment (attendance/tool.test.ts), and whether Factorial knows a field that it is sent.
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
let owner = '7';
let phase = '8';
let writes: Array<{ method: string; path: string; body: Record<string, unknown> }> = [];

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
        : path.includes('/ats/applications')
          ? { ats_job_posting_id: '70' }
          : { full_name: 'Person', status: 'active' };
    const record = { ...shape, id, employee_id: owner };
    const method = init?.method ?? 'GET';
    if (method !== 'GET') {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      writes.push({ method, path, body });
      return Promise.resolve(Response.json({ ...record, ...body }));
    }
    const list = {
      data: path.endsWith('/open_shifts')
        ? openShift
        : path.endsWith('/application_phases')
          ? [{ id: phase, ats_job_posting_id: '70' }]
          : [],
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
  clock_in: '08:00',
  clock_out: '16:00',
  email: 'person@example.com',
  confirm: true,
  time: '08:30',
  override_approver: true,
};

/** Above what a number holds, where Factorial starts the identifiers of a new database */
const LARGE = 18446744073709550n;
let large = false;

/** A value like no other in the call */
function valueFor(action: string, name: string, schema: Property, position: number): unknown {
  if (name in GIVEN) return GIVEN[name];
  if (large && /(^|_)ids?$/.test(name) && schema.type !== 'array')
    return `${LARGE + BigInt(position)}`;
  // Factorial has no closed posting: it is only in the filter of the list
  if (schema.enum) return schema.enum.filter(value => value !== 'closed').at(-1);
  if (schema.anyOf) return valueFor(action, name, schema.anyOf[0], position);
  if (schema.type === 'array') return [valueFor(action, name, schema.items ?? {}, position)];
  if (schema.type === 'boolean') return false;
  if (schema.type === 'integer' || schema.type === 'number') return 100 + position;
  // An end comes after its start
  const day = position + (/^(finish|ends|due)/.test(name) ? 10 : 1);
  if (/date|_on$|_at$/.test(name)) return `2026-03-${String(day).padStart(2, '0')}`;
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
  'factorial_ats move_application': { phase_id: 'ats_application_phase_id' },
  'factorial_ats update_application': MOVES_NOTHING,
  'factorial_ats advance_application': MOVES_NOTHING,
  'factorial_attendance clock_in': { time: 'clock_in' },
  // The person chooses the open shift that gets the end
  'factorial_attendance clock_out': { time: 'clock_out', employee_id: 'nowhere' },
  // Compared with the owner of the shift
  'factorial_attendance update': { employee_id: 'nowhere' },
  'factorial_attendance delete': { employee_id: 'nowhere' },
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
  'factorial_projects create_time': { minutes: 'imputed_minutes' },
  'factorial_projects update_time': { minutes: 'imputed_minutes' },
  'factorial_training unenroll': { id: 'ids' },
  'factorial_training create_session': { starts_on: 'starts_at', ends_on: 'ends_at' },
  'factorial_training update_session': { starts_on: 'starts_at', ends_on: 'ends_at' },
  'factorial_time_off create': { half_day: 'sent as end_of_day' },
  'factorial_time_off update': { half_day: 'sent as end_of_day' },
  // Kept in this server's own log of writes
  'factorial_time_off approve': { override_approver: 'nowhere', override_reason: 'nowhere' },
  'factorial_time_off reject': { override_approver: 'nowhere', override_reason: 'nowhere' },
};

/** Where each write goes. The reference has no such request for three of them. */
const ADDRESSES: Record<string, string> = {
  'factorial_ats create_posting': 'POST /ats/job_postings',
  'factorial_ats update_posting': 'PATCH /ats/job_postings/{id}',
  'factorial_ats delete_posting': 'DELETE /ats/job_postings/{id}',
  'factorial_ats create_candidate': 'POST /ats/candidates',
  'factorial_ats update_candidate': 'PATCH /ats/candidates/{id}',
  'factorial_ats delete_candidate': 'DELETE /ats/candidates/{id}',
  'factorial_ats create_application': 'POST /ats/applications',
  'factorial_ats move_application': 'POST /ats/applications/move_to_phase',
  'factorial_ats delete_application': 'DELETE /ats/applications/{id}',
  'factorial_attendance create': 'POST /attendance/shifts',
  'factorial_attendance update': 'PATCH /attendance/shifts/{id}',
  'factorial_attendance delete': 'DELETE /attendance/shifts/{id}',
  'factorial_attendance clock_in': 'POST /attendance/shifts',
  'factorial_attendance clock_out': 'PATCH /attendance/shifts/{id}',
  'factorial_attendance create_edit_request': 'POST /attendance/edit_timesheet_requests',
  // Not in the reference
  'factorial_employees create': 'POST /employees/employees',
  'factorial_employees update': 'PATCH /employees/employees/{id}',
  'factorial_employees terminate': 'POST /employees/employees/terminate',
  'factorial_locations create': 'POST /locations/locations',
  'factorial_locations update': 'PATCH /locations/locations/{id}',
  'factorial_locations delete': 'DELETE /locations/locations/{id}',
  'factorial_projects create': 'POST /project_management/projects',
  'factorial_projects update':
    'PATCH /project_management/projects/{id}, POST /project_management/projects/change_status',
  'factorial_projects delete': 'POST /project_management/projects/soft_delete',
  'factorial_projects create_task': 'POST /project_management/project_tasks',
  'factorial_projects update_task': 'PATCH /project_management/project_tasks/{id}',
  'factorial_projects delete_task': 'POST /project_management/project_tasks/bulk_destroy',
  'factorial_projects assign_worker': 'POST /project_management/project_workers',
  'factorial_projects remove_worker': 'POST /project_management/project_workers/unassign',
  'factorial_projects create_time': 'POST /project_management/time_records',
  // Not in the reference
  'factorial_projects update_time': 'PATCH /project_management/time_records/{id}',
  'factorial_projects delete_time': 'DELETE /project_management/time_records/{id}',
  'factorial_teams create': 'POST /teams/teams',
  'factorial_teams update': 'PATCH /teams/teams/{id}',
  'factorial_teams delete': 'DELETE /teams/teams/{id}',
  'factorial_time_off create': 'POST /timeoff/leaves',
  'factorial_time_off update': 'PATCH /timeoff/leaves/{id}',
  'factorial_time_off cancel': 'DELETE /timeoff/leaves/{id}',
  'factorial_time_off approve': 'POST /timeoff/leaves/approve',
  'factorial_time_off reject': 'POST /timeoff/leaves/reject',
  'factorial_training create': 'POST /trainings/trainings',
  'factorial_training update': 'PATCH /trainings/trainings/{id}',
  'factorial_training delete': 'DELETE /trainings/trainings/{id}',
  'factorial_training create_session': 'POST /trainings/sessions',
  'factorial_training update_session': 'PATCH /trainings/sessions/{id}',
  'factorial_training delete_session': 'DELETE /trainings/sessions/{id}',
  // Not in the reference; answers 404
  'factorial_training enroll': 'POST /trainings/memberships',
  'factorial_training unenroll': 'POST /trainings/training_memberships/bulk_destroy',
  'factorial_work_areas create': 'POST /locations/work_areas',
  'factorial_work_areas update': 'PATCH /locations/work_areas/{id}',
  'factorial_work_areas archive': 'POST /locations/work_areas/archive',
  'factorial_work_areas unarchive': 'POST /locations/work_areas/unarchive',
};

const writesOneRecord = ([, action]: [string, string]) =>
  !/^(list|get|by|search|download|status$|gaps$|audit$|log_)/.test(action);
const actions = Object.entries(TAKEN_ARGUMENTS)
  .flatMap(([tool, byAction]) => Object.keys(byAction).map(a => [tool, a] as [string, string]))
  .filter(writesOneRecord);

it('knows only actions that exist', () => {
  const known = new Set(actions.map(([tool, action]) => `${tool} ${action}`));
  expect(Object.keys(ELSEWHERE).filter(name => !known.has(name))).toEqual([]);
  const moving = [...known].filter(name => ELSEWHERE[name] !== MOVES_NOTHING);
  expect(Object.keys(ADDRESSES).sort()).toEqual(moving.sort());
  expect(actions.length).toBeGreaterThan(40);
});

const bothSizes = actions.flatMap(([tool, action]) => [
  [tool, action, 'a usual ID'],
  [tool, action, 'an ID too large for a number'],
]);

it.each(bothSizes)('%s %s sends every argument in its place, with %s', async (tool, action, id) => {
  large = id !== 'a usual ID';
  const args = Object.fromEntries(
    TAKEN_ARGUMENTS[tool][action]
      .filter(name => name !== 'confirmation_token')
      .map((name, i) => [name, valueFor(action, name, schemas[tool][name], i)])
  );
  phase = String(args.phase_id);
  const { date, employee_id } = args;
  const open = { ...openShifts.data[0], date, employee_id: String(employee_id) };
  // A shift is changed only when it is of the person whom the call names
  owner =
    tool === 'factorial_attendance' && /^(update|delete)$/.test(action) ? String(employee_id) : '7';
  openShift = action === 'clock_out' ? [{ ...open, clock_in: '08:00' }] : [];
  const run = async (more: Record<string, unknown> = {}) => {
    const { content } = await client.callTool({
      name: tool,
      arguments: { action, ...args, ...more },
    });
    return (content as Array<{ text: string }>).map(({ text }) => text).join('\n');
  };
  let text = await run({ confirm: undefined });
  if (text.includes('`confirm: true`')) {
    expect(writes).toEqual([]);
    text = await run();
  }
  const token = /confirmation_token: (\S+)/.exec(text)?.[1];
  if (token) {
    expect(writes).toEqual([]);
    text = await run({ confirmation_token: token });
  }

  const expected = ELSEWHERE[`${tool} ${action}`] ?? {};
  if (expected === MOVES_NOTHING) return expect(writes).toEqual([]);
  expect(writes, text).not.toEqual([]);
  const addresses = writes.map(({ method, path }) => `${method} ${path.replace(/\d+/, '{id}')}`);
  expect(addresses.join(', ')).toBe(ADDRESSES[`${tool} ${action}`]);
  delete args.confirm;
  const places = Object.entries(args).map(([name, value]) => [name, placeOf(name, value)]);
  expect(Object.fromEntries(places.filter(([name, place]) => name !== place))).toEqual(expected);
});
