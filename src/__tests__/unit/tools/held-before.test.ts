/** What an update replaced, and a time record that joins two people */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import shiftsFixture from '../../fixtures/shifts.json' with { type: 'json' };
import { clearCache, getEmployee, getTeam } from '../../../api/index.js';
import { registerEmployeesTool } from '../../../tools/employees.js';
import { registerProjectsTool } from '../../../tools/projects.js';
import { registerTeamsTool } from '../../../tools/teams.js';
import { callText, connect } from '../../helpers/stand-in.js';

let records: Record<string, Record<string, unknown>>;
let log: string[];
let unreadable: RegExp;
let slow: RegExp;

beforeEach(() => {
  clearCache();
  vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
  log = [];
  unreadable = /^$/;
  slow = /^$/;
  records = {
    '/teams/teams/1': {
      id: '1',
      name: 'Old "team"\nx',
      description: null,
      employee_ids: ['1', '2', '3'],
      lead_ids: [],
    },
    '/employees/employees/5': { id: '5', first_name: 'Old', email: 'old@example.com' },
    '/project_management/project_workers/7': { id: '7', employee_id: '2' },
    '/attendance/shifts/8': { ...shiftsFixture.data[0], id: '8', employee_id: '3' },
  };
  vi.stubGlobal('fetch', async (address: string, init: RequestInit = {}) => {
    const path = new URL(address).pathname.replace(/^.*\/resources/, '');
    const method = init.method ?? 'GET';
    log.push(`${method} ${path}`);
    if (method === 'GET') {
      if (slow.test(path)) await new Promise(() => {});
      if (unreadable.test(path)) return Response.json({}, { status: 403 });
      return Response.json(records[path] ?? {}, { status: records[path] ? 200 : 404 });
    }
    const sent = JSON.parse(init.body as string) as object;
    records[path] = { id: '9', ...records[path], ...sent };
    return Response.json(records[path]);
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const teams = async (args: object) =>
  callText(await connect(registerTeamsTool), 'factorial_teams', {
    action: 'update',
    id: 1,
    ...args,
  });

it('names who an update takes out of a team, and what it replaced', async () => {
  const text = await teams({
    employee_ids: [3, 4],
    name: 'New',
    description: 'Said',
    lead_ids: [4],
  });
  expect(text.split('\n')[0]).toBe(
    'Team updated. Before: name "Old \\"team\\" x"; description empty; lead_ids empty; employee_ids 1, 2, 3 (no longer there: 1, 2).'
  );
});

it('says so when nobody left, when all was as asked, and when it was only in part', async () => {
  expect(await teams({ employee_ids: [1, 2, 3, 4] })).toMatch(
    /^Team updated\. Before: employee_ids 1, 2, 3\.\n/
  );
  expect(await teams({ employee_ids: [4, 3, 2, 1] })).toMatch(
    /^Team updated\. It held these values before as well\.\n/
  );
  const real = globalThis.fetch;
  vi.stubGlobal('fetch', async (address: string, init?: RequestInit) =>
    init?.method === 'PATCH'
      ? Response.json({ id: '1', name: 'Newer', employee_ids: ['1'] })
      : real(address, init)
  );
  expect(await teams({ employee_ids: [2], name: 'Newer' })).toMatch(
    /^Team updated in part\. .*employee_ids\. .* Before: name .*; employee_ids 4, 3, 2, 1 \(no longer there: 4, 3, 2\)\.\n/
  );
});

it('reads the record again, before the write, and writes also when it cannot', async () => {
  await getTeam(1);
  await getEmployee(5);
  records['/teams/teams/1'].name = 'Changed meanwhile';
  records['/employees/employees/5'].first_name = 'Changed meanwhile';
  log = [];
  expect(await teams({ name: 'New' })).toContain('Before: name "Changed meanwhile".');
  const client = await connect(registerEmployeesTool);
  const employee = (first_name: string) =>
    callText(client, 'factorial_employees', { action: 'update', id: 5, first_name });
  expect(await employee('New')).toContain('Before: first_name "Changed meanwhile".');
  expect(log).toEqual([
    'GET /teams/teams/1',
    'PATCH /teams/teams/1',
    'GET /employees/employees/5',
    'PATCH /employees/employees/5',
  ]);
  unreadable = /./;
  expect(await employee('Newer')).toMatch(
    /^Employee updated\. What it held before could not be read\./
  );
  expect(records['/employees/employees/5'].first_name).toBe('Newer');
});

it('names nobody as gone when the answer keeps them or shows no list', async () => {
  const real = globalThis.fetch;
  for (const answer of [{ employee_ids: ['1', '2', '3'] }, {}]) {
    vi.stubGlobal('fetch', async (address: string, init?: RequestInit) =>
      init?.method === 'PATCH'
        ? Response.json({ id: '1', name: 'Newer', ...answer })
        : real(address, init)
    );
    const text = await teams({ employee_ids: [3] });
    expect(text).toContain('Nothing shows that the team was updated.');
    expect(text).toMatch(/Before: employee_ids 1, 2, 3\.$/);
  }
});

it('compares to the letter, and says what the record does not show', async () => {
  records['/teams/teams/1'].description = 'line one\n\nline two';
  expect(await teams({ description: 'line one line two' })).toContain('Before: description "');
  delete records['/teams/teams/1'].description;
  expect(await teams({ description: 'x' })).toContain('Before: description not shown.');
});

it('says it also when nobody knows what became of the write', async () => {
  const real = globalThis.fetch;
  vi.stubGlobal('fetch', async (address: string, init?: RequestInit) =>
    (init?.method ?? 'GET') === 'GET' ? real(address, init) : Response.json({}, { status: 502 })
  );
  const text = await teams({ name: 'New', employee_ids: [3] });
  expect(text).toContain('Do not repeat it before');
  expect(text).toMatch(/Before: name "Old .*"; employee_ids 1, 2, 3\.$/);
  const time = { action: 'create_time', project_worker_id: 7, attendance_shift_id: 8 };
  const client = await connect(registerProjectsTool);
  expect(await callText(client, 'factorial_projects', time)).toMatch(/Do not repeat.*CHECK THIS/s);
  // One that was refused changed nothing
  vi.stubGlobal('fetch', async (address: string, init?: RequestInit) =>
    (init?.method ?? 'GET') === 'GET' ? real(address, init) : Response.json({}, { status: 403 })
  );
  expect(await teams({ name: 'New' })).not.toContain('Before');
});

it('waits five seconds for what was there, and then writes', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  slow = /./;
  const call = teams({ name: 'New' });
  await vi.waitFor(() => expect(log).toEqual(['GET /teams/teams/1']));
  await vi.advanceTimersByTimeAsync(4_900);
  expect(log).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(200);
  expect(await call).toContain('What it held before could not be read.');
  expect(log).toEqual(['GET /teams/teams/1', 'PATCH /teams/teams/1']);
  vi.useRealTimers();
});

it('says when the project worker and the shift are of two people', async () => {
  const client = await connect(registerProjectsTool);
  const create = () =>
    callText(client, 'factorial_projects', {
      action: 'create_time',
      project_worker_id: 7,
      attendance_shift_id: 8,
    });
  expect(await create()).toContain(
    'CHECK THIS: project worker 7 is employee 2, but shift 8 is of employee 3.'
  );
  unreadable = /shifts/;
  expect(await create()).toContain('are of the same person could not be read.');
  unreadable = /^$/;
  delete records['/project_management/project_workers/7'].employee_id;
  expect(await create()).toContain('are of the same person could not be read.');
  // An ID that comes as a number is read as well
  Object.assign(records['/project_management/project_workers/7'], { employee_id: 2 });
  expect(await create()).toContain('worker 7 is employee 2, but shift 8 is of employee 3.');
  records['/project_management/project_workers/7'].employee_id = '2';
  records['/attendance/shifts/8'].employee_id = '2';
  const right = await create();
  expect(right).toMatch(/^Time record created:/);
  expect(log.filter(line => line.startsWith('POST'))).toHaveLength(5);
});
