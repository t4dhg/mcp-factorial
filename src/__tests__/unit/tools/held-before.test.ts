/** What an update replaced, and a time record that joins two people */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import employeesFixture from '../../fixtures/employees.json' with { type: 'json' };
import shiftsFixture from '../../fixtures/shifts.json' with { type: 'json' };
import { clearCache, getEmployee, getTeam } from '../../../api/index.js';
import { registerAtsTool } from '../../../tools/ats.js';
import { registerEmployeesTool } from '../../../tools/employees.js';
import { registerLocationsTool } from '../../../tools/locations.js';
import { registerProjectsTool } from '../../../tools/projects.js';
import { registerTeamsTool } from '../../../tools/teams.js';
import { registerTrainingTool } from '../../../tools/training.js';
import { registerWorkAreasTool } from '../../../tools/work-areas.js';
import { callAnswered, callText, connect } from '../../helpers/stand-in.js';

let records: Record<string, Record<string, unknown>>;
let people: object[];
let log: string[];
let unreadable: RegExp;
let slow: RegExp;

beforeEach(() => {
  clearCache();
  vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
  log = [];
  people = [];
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
      if (path === '/employees/employees' && people.length > 0)
        return Response.json({ data: people });
      if (path.endsWith('/time_records')) return Response.json({ data: [] });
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
  callAnswered(await connect(registerTeamsTool), 'factorial_teams', {
    action: 'update',
    id: 1,
    confirm: true,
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
    'Team updated. Before: name "Old \\"team\\"\\nx"; description empty; lead_ids empty (new: 4); employee_ids 1, 2, 3 (no longer there: 1, 2; new: 4).'
  );
});

it('gives the names of who is no longer in a team, when they can be read', async () => {
  records['/employees/employees'] = {
    data: [
      { ...employeesFixture.data[0], id: '1', full_name: 'Ana "A"\nLópez' },
      { ...employeesFixture.data[0], id: '3', full_name: 'Bo Three' },
    ],
  };
  expect((await teams({ employee_ids: [3] })).split('\n')[0]).toBe(
    'Team updated. Before: employee_ids 1, 2, 3 (no longer there: 1 "Ana \\"A\\" López", 2).'
  );
  expect((await teams({ employee_ids: [3, 4, 1] })).split('\n')[0]).toBe(
    'Team updated. Not in the list of employees, so check the ID: 4. Before: employee_ids 3 (new: 4, 1 "Ana \\"A\\" López").'
  );
  log = [];
  await teams({ name: 'Only the name' });
  expect(log).not.toContain('GET /employees/employees');
});

it('reads the names while it reads the team', async () => {
  const real = globalThis.fetch;
  let go = () => {};
  const held = new Promise<void>(done => (go = done));
  vi.stubGlobal('fetch', async (address: string, init?: RequestInit) => {
    const answer = await real(address, init);
    await held;
    return answer;
  });
  const update = teams({ lead_ids: [3] });
  try {
    await vi.waitFor(() =>
      expect(log).toEqual(
        expect.arrayContaining(['GET /teams/teams/1', 'GET /employees/employees'])
      )
    );
  } finally {
    go();
    await update;
  }
});

it('says whose time record was changed, before what it replaced', async () => {
  records['/project_management/time_records/5'] = {
    id: '5',
    project_worker_id: '7',
    imputed_minutes: 45,
    date: '2026-01-01',
  };
  records['/project_management/project_workers/7'] = { id: '7', employee_id: '2', project_id: '4' };
  records['/employees/employees/2'] = { id: '2', full_name: 'Bo Two' };
  records['/project_management/projects/4'] = { id: '4', name: 'Bridge' };
  const client = await connect(registerProjectsTool);
  const update = async () =>
    (
      await callText(client, 'factorial_projects', {
        action: 'update_time',
        id: 5,
        date: '2026-01-02',
      })
    ).split('\n')[0];
  expect(await update()).toMatch(
    /^Time record updated\. It is of employee "Bo Two" \(ID 2\), project "Bridge" \(ID 4\)\. Before: date "2026-01-01"\.$/
  );
  // A question about its removal says nothing about an update
  await callText(client, 'factorial_projects', { action: 'delete_time', id: 5 });
  records['/project_management/time_records/5'].date = '2026-01-03';
  clearCache();
  expect(await update()).not.toContain('question');
  clearCache();
  const real = globalThis.fetch;
  vi.stubGlobal('fetch', async (address: string, init?: RequestInit) =>
    init?.method === 'PATCH' ? new Response('', { status: 502 }) : real(address, init)
  );
  expect(await update()).toMatch(/^Error: .* It is of employee "Bo Two" /);
  vi.stubGlobal('fetch', real);
  clearCache();
  unreadable = /time_records/;
  expect(await update()).toMatch(
    /^Time record updated\. Whose it is could not be read\. What it held before could not be read\.$/
  );
});

it('says so when nobody left, when all was as asked, and when it was only in part', async () => {
  expect(await teams({ employee_ids: [1, 2, 3, 4] })).toMatch(
    /^Team updated\. Before: employee_ids 1, 2, 3 \(new: 4\)\.\n/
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

it('does not take a value that was held already for a sign that anything was saved', async () => {
  const real = globalThis.fetch;
  vi.stubGlobal('fetch', async (address: string, init?: RequestInit) =>
    init?.method === 'PATCH' ? Response.json(records['/teams/teams/1']) : real(address, init)
  );
  const name = 'Old "team"\nx';
  expect(await teams({ name, employee_ids: [1, 2] })).toMatch(
    /^Error: Nothing shows that the team was updated\. .* of: employee_ids\. /
  );
  expect(await teams({ name })).toMatch(/^Team updated\. It held these values before as well\./);
  // What it held is not known, so the name may be what changed
  unreadable = /teams/;
  expect(await teams({ name, employee_ids: [1, 2] })).toMatch(/^Team updated in part\. /);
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
  delete records['/teams/teams/1'].description;
  expect(await teams({ description: '' })).toContain('Before: description not shown.');
  // The whole of it, on one line and in its order, so that it can be put back
  const long = 'word '.repeat(2_000);
  records['/teams/teams/1'].description = `${long}\u2028end\u202e`;
  expect((await teams({ description: 'x' })).split('\n')[0]).toBe(
    `Team updated. Before: description "${long} end ".`
  );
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
  await callText(client, 'factorial_projects', time);
  expect(await callText(client, 'factorial_projects', { ...time, confirm: true })).toMatch(
    /Do not repeat.*As confirmed: project worker 7/s
  );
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

it('does not wait longer to know whose time record it is', async () => {
  records['/project_management/time_records/5'] = { id: '5', project_worker_id: '7' };
  const client = await connect(registerProjectsTool);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  slow = /employees/;
  const change = { action: 'update_time', id: 5, minutes: 30 };
  const call = callText(client, 'factorial_projects', change);
  await vi.waitFor(() => expect(log).toContain('GET /employees/employees/2'));
  await vi.advanceTimersByTimeAsync(5_100);
  const sent = log.at(-1);
  await vi.advanceTimersByTimeAsync(60_000);
  vi.useRealTimers();
  expect(await call).toContain('Whose it is could not be read.');
  expect(sent).toBe('PATCH /project_management/time_records/5');
});

it('asks when the project worker and the shift are of two people', async () => {
  const client = await connect(registerProjectsTool);
  const writes = () => log.filter(line => line.startsWith('POST')).length;
  const create = (more = {}) =>
    callText(client, 'factorial_projects', {
      ...more,
      action: 'create_time',
      project_worker_id: 7,
      attendance_shift_id: 8,
    });
  const differ = 'project worker 7 is employee 2, but shift 8 is of employee 3.';
  people = [
    { id: '2', full_name: 'Person 2', active: true },
    { id: '3', full_name: 'Person 3', active: false },
  ];
  // Not on the first call, also when it says so
  for (const more of [{ confirm: true }, {}]) {
    const question = await create(more);
    expect(question).toContain(`CHECK THIS: ${differ}\nAsked: project_worker_id`);
    expect(question).toContain('Employee 2 is "Person 2". Employee 3 is "Person 3", who');
  }
  // The answer is for the same values, once
  expect(await create({ confirm: true, description: 'Other' })).toContain('CHECK THIS');
  expect(writes()).toBe(0);
  expect(await create({ confirm: true })).toContain(`As confirmed: ${differ} If that is not meant`);
  expect(writes()).toBe(1);
  expect(await create({ confirm: true })).toContain('CHECK THIS');
  unreadable = /shifts/;
  expect(await create()).toContain('are of the same person could not be read.');
  unreadable = /^$/;
  delete records['/project_management/project_workers/7'].employee_id;
  expect(await create()).toContain('are of the same person could not be read.');
  // An ID that comes as a number is read as well
  Object.assign(records['/project_management/project_workers/7'], { employee_id: 2 });
  expect(await create()).toContain(`CHECK THIS: ${differ}`);
  records['/project_management/project_workers/7'].employee_id = '2';
  records['/attendance/shifts/8'].employee_id = '2';
  const right = await create();
  expect(right).toMatch(/^Time record created:/);
  expect(writes()).toBe(4);
});

const TOOLS = {
  ats: registerAtsTool,
  locations: registerLocationsTool,
  projects: registerProjectsTool,
  training: registerTrainingTool,
  work_areas: registerWorkAreasTool,
};

/** A tool, its action, the path, what the record holds, what is asked, what the answer says */
const UPDATES: Array<[keyof typeof TOOLS, string, string, object, object, string]> = [
  [
    'ats',
    'update_posting',
    '/ats/job_postings/5',
    { title: 'Pilot', description: '<p>One</p>\n<p>Two</p>', status: 'draft' },
    { title: 'Captain', description: 'New', status: 'archived' },
    'title "Pilot"; description "<p>One</p>\\n<p>Two</p>"; status "draft".',
  ],
  [
    'ats',
    'update_candidate',
    '/ats/candidates/5',
    { email: 'old@example.com', phone_number: '1' },
    { email: 'new@example.com', phone: '2' },
    'email "old@example.com"; phone "1".',
  ],
  [
    'locations',
    'update',
    '/locations/locations/5',
    { name: 'Old', city: null },
    { name: 'New', city: 'Porto' },
    'name "Old"; city empty.',
  ],
  [
    'work_areas',
    'update',
    '/locations/work_areas/5',
    { name: 'Old' },
    { name: 'New' },
    'name "Old".',
  ],
  [
    'projects',
    'update',
    '/project_management/projects/5',
    { name: 'Old', start_date: '2026-01-01', due_date: null },
    { name: 'New', starts_on: '2026-02-01', ends_on: '2026-03-01' },
    'name "Old"; starts_on "2026-01-01"; ends_on empty.',
  ],
  [
    'projects',
    'update_time',
    '/project_management/time_records/5',
    { imputed_minutes: 45, observations: 'Old', date: '2026-01-01' },
    { minutes: 60, description: 'New', date: '2026-01-02' },
    'minutes 45; date "2026-01-01"; description "Old".',
  ],
  ['training', 'update', '/trainings/trainings/5', { name: 'Old' }, { name: 'New' }, 'name "Old".'],
  [
    'training',
    'update_session',
    '/trainings/sessions/5',
    { name: 'Old', starts_at: '2026-01-01T09:00:00Z', ends_at: null },
    { name: 'New', starts_on: '2026-01-02T09:00:00Z' },
    'name "Old"; starts_on "2026-01-01T09:00:00Z".',
  ],
];

it.each(UPDATES)('%s %s says what it replaced', async (tool, action, path, holds, asked, said) => {
  records[path] = { id: '5', name: 'Cached', title: 'Cached' };
  const client = await connect(TOOLS[tool]);
  const call = (args: object) => callText(client, `factorial_${tool}`, { id: 5, ...args });
  // A read from some minutes ago must not pass for what is there now
  await call({ action: action.replace('update', 'get') });
  records[path] = { id: '5', ...holds };
  log = [];
  const text = await call({ action, ...asked });
  expect(text.split('\n')[0]).toMatch(/^[\w ]+ updated(?:\.| in part\.) /);
  expect(text.split('\n')[0].replace(/^.*?(?=Before: )/, '')).toBe(`Before: ${said}`);
  expect(log.map(line => line.split(' ')[0])).toEqual(['GET', expect.not.stringMatching('GET')]);
});

it('says it for a project whose status was refused after the other changes', async () => {
  const path = '/project_management/projects/5';
  records[path] = { id: '5', name: 'Old', status: 'active' };
  const real = globalThis.fetch;
  vi.stubGlobal('fetch', async (address: string, init?: RequestInit) =>
    address.includes('change_status') ? Response.json({}, { status: 403 }) : real(address, init)
  );
  const client = await connect(registerProjectsTool);
  const text = await callText(client, 'factorial_projects', {
    action: 'update',
    id: 5,
    name: 'New',
    status: 'closed',
  });
  expect(text).toMatch(/what was saved\. Before: name "Old"; status "active"\.$/);
});

it.each([
  [{ status: 'closed' }, true],
  [{}, false],
])(
  'says that the status was not sent after a change nobody knows about: %j',
  async (more, said) => {
    const path = '/project_management/projects/5';
    records[path] = { id: '5', name: 'Old', status: 'active' };
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', async (address: string, init: RequestInit = {}) =>
      (init.method ?? 'GET') === 'GET' ? real(address, init) : Response.json({}, { status: 500 })
    );
    const client = await connect(registerProjectsTool);
    const change = { action: 'update', id: 5, name: 'New', ...more };
    const text = await callText(client, 'factorial_projects', change);
    expect(text).toContain('Factorial may have made this change all the same');
    expect(text.includes('The change of the status was not sent.')).toBe(said);
    expect(text.match(/Before: name "Old"/g)).toHaveLength(1);
  }
);

it('does not blame the ID when a record that was just read is not found by its change', async () => {
  const path = '/project_management/time_records/5';
  records[path] = { id: '5', project_worker_id: '7', imputed_minutes: 45 };
  const real = globalThis.fetch;
  vi.stubGlobal('fetch', (address: string, init: RequestInit = {}) =>
    init.method === 'PATCH'
      ? Promise.resolve(Response.json({ errors: ['Worker 9 is not there'] }, { status: 404 }))
      : real(address, init)
  );
  const client = await connect(registerProjectsTool);
  const change = { action: 'update_time', id: 5, minutes: 30 };
  const text = await callText(client, 'factorial_projects', change);
  expect(text).toContain('was read just before, so the ID of the time record is right');
  expect(text).toContain('Do not look for another ID for the time record.');
  expect(text).toContain('If the change names another record');
  expect(text).toContain('Worker 9 is not there');
  expect(text).toContain('Nothing was changed.');
  expect(text).not.toContain('may not exist');

  // Not read before: the ID may well be wrong
  delete records[path];
  const unknown = await callText(client, 'factorial_projects', change);
  expect(unknown).toContain('The requested record may not exist.');
  expect(unknown).not.toContain('is right');
});

it('says of a refused change that the ID may be wrong only when the record was not read', async () => {
  const refuse = () => Response.json({ errors: [{ error: 'It went wrong' }] }, { status: 400 });
  const real = globalThis.fetch;
  let there = false;
  vi.stubGlobal('fetch', async (address: string, init: RequestInit = {}) =>
    init.method === 'PUT' || init.method === 'PATCH' || !there ? refuse() : real(address, init)
  );
  records['/locations/locations/9'] = { id: '9', name: 'Old' };
  const client = await connect(registerLocationsTool);
  const change = { action: 'update', id: 9, name: 'New' };
  const said = 'The location could not be read before the change either, so check its ID.';
  const unread = await callText(client, 'factorial_locations', change);
  expect(unread).toContain(said);
  expect(unread).toContain('It went wrong');
  there = true;
  const read = await callText(client, 'factorial_locations', change);
  expect(read).toContain('It went wrong');
  expect(read).not.toContain('check its ID');
});
