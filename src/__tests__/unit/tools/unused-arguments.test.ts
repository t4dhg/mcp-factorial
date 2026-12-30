/** Arguments an action does not use, called through the server as a client sees it */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { clearCache } from '../../../api.js';
import { server } from '../../../tools/index.js';
import { TAKEN_ARGUMENTS } from '../../../tools/taken-arguments.js';
import { takenInSource } from '../../helpers/taken-arguments.js';
import { inventEmployees, standInFetch, type StandInRequest } from '../../helpers/stand-in.js';

const client = new Client({ name: 'test-client', version: '0.0.0' });
const requests: StandInRequest[] = [];

beforeAll(async () => {
  // Importing the server connects it to standard input and output
  await server.close();
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  vi.stubEnv('FACTORIAL_API_KEY', 'test-key');
  const projects = ['active', 'closed'].map((status, i) => ({
    id: String(i + 1),
    name: `Project ${i + 1}`,
    status,
  }));
  vi.stubGlobal(
    'fetch',
    standInFetch(
      {
        '/project_management/projects': projects,
        '/employees/employees': inventEmployees(4),
        ...Object.fromEntries(
          ['shifts', 'worked_times', 'estimated_times', 'reviews', 'edit_timesheet_requests'].map(
            name => [`/attendance/${name}`, []]
          )
        ),
        '/timeoff/leaves': [],
      },
      requests
    )
  );
});
beforeEach(() => {
  clearCache();
  requests.length = 0;
});
afterAll(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await client.close();
});

async function call(name: string, args: Record<string, unknown>) {
  const result = await client.callTool({ name, arguments: args });
  const texts = (result.content as Array<{ text: string }>).map(c => c.text);
  return { texts, isError: result.isError };
}

it('names a filter that was not applied, before the list', async () => {
  const { texts, isError } = await call('factorial_projects', {
    action: 'list',
    starts_on: '2026-03-02',
  });
  expect(texts[0]).toBe(
    'Not used, because list does not take it: starts_on. What follows is the same as without it.'
  );
  expect(texts[1]).toContain('Found 2 projects');
  expect(isError).toBeFalsy();
});

it.each([
  ['factorial_projects', { action: 'list' }],
  ['factorial_projects', { action: 'list', page: 2, limit: 1 }],
  ['factorial_projects', { action: 'get', id: 1 }],
  ['factorial_employees', { action: 'list', location_id: 2 }],
  ['factorial_projects', { action: 'delete', id: 1, confirm: false }],
  ['factorial_discover', { category: 'teams' }],
])('names nothing when everything was used: %s %j', async (name, args) => {
  const { texts } = await call(name, args);
  expect(texts.join('\n')).not.toContain('Not used');
});

it('names every one, also in a preview and also a page that is not the default', async () => {
  const get = await call('factorial_projects', { action: 'get', id: 1, page: 2, name: 'x' });
  expect(get.texts[0]).toContain('get does not take it: name, page.');
  const preview = await call('factorial_projects', { action: 'delete', id: 1, name: 'x' });
  expect(preview.texts[0]).toContain('delete does not take it: name.');
  expect(preview.texts[1]).toContain('confirm: true');
});

it('names it after the reason of an error, and leaves another error as it is', async () => {
  const { texts, isError } = await call('factorial_projects', { action: 'get', name: 'x' });
  expect(texts).toEqual(['Error: id is required', 'Not used, because get does not take it: name.']);
  expect(isError).toBe(true);
  // Often the reason: the parameter has another name
  const audit = { action: 'audit', employee_id: 2, from: '2026-03-02', to: '2026-03-06' };
  const spelled = await call('factorial_attendance', audit);
  expect(spelled.texts[0]).toContain('start_on and end_on');
  expect(spelled.texts[1]).toBe('Not used, because audit does not take it: from, to.');
  // Without a recorded person: whom and when it was about is still said
  const clocked = await call('factorial_attendance', {
    action: 'clock_out',
    employee: 3,
    clock_out: '18:00',
  });
  expect(clocked.isError).toBe(true);
  expect(clocked.texts).toEqual([
    'Error: clock_out does not take clock_out, employee. employee would not choose whom it is about. Give one person as employee_id, in a call of their own. ' +
      'clock_out would not choose the moment: the present one would be recorded. Give a declared moment as date (YYYY-MM-DD) and time (HH:MM), or neither to record the present one. Nothing was written.',
  ]);
  // A day without a time is refused: nothing is about the present moment
  for (const action of ['clock_in', 'clock_out']) {
    const dated = { action, employee_id: 2, date: '2026-03-02', [action]: '18:00' };
    const refused = await call('factorial_attendance', dated);
    expect(refused.texts).toEqual([
      expect.stringContaining('date and time'),
      `Not used, because ${action} does not take it: ${action}.`,
    ]);
  }
  expect((await call('factorial_projects', { action: 'get' })).texts).toEqual([
    'Error: id is required',
  ]);
});

it.each([
  ['factorial_time_off', { action: 'list_leaves', employee_id: 0 }, 'employee_id'],
  ['factorial_employees', { action: 'list', team_id: -1 }, 'team_id'],
  ['factorial_projects', { action: 'get', id: 1.5 }, 'id'],
  ['factorial_attendance', { action: 'list', employee_ids: [2, 0] }, 'employee_ids'],
])('refuses an ID that no record has: %s %j', async (name, args, param) => {
  const { texts, isError } = await call(name, args);
  expect(texts).toEqual([`Error: ${param}: an ID is a whole number above 0`]);
  expect(isError).toBe(true);
  expect(requests).toEqual([]);
});

it('has the table that the source gives, for every action a client can call', async () => {
  expect(TAKEN_ARGUMENTS).toEqual(takenInSource());
  const { tools } = await client.listTools();
  const idle: string[] = [];
  for (const tool of tools.filter(t => t.name !== 'factorial_discover')) {
    const { action, ...rest } = tool.inputSchema.properties as Record<string, { enum?: string[] }>;
    const actions = TAKEN_ARGUMENTS[tool.name];
    expect(Object.keys(actions).sort(), tool.name).toEqual([...(action.enum ?? [])].sort());
    const all = Object.values(actions).flat();
    expect(
      all.filter(name => !(name in rest)),
      tool.name
    ).toEqual([]);
    for (const name of Object.keys(rest))
      if (!all.includes(name)) idle.push(`${tool.name} ${name}`);
  }
  // Factorial's public API takes this one nowhere; removing it would break a caller
  expect(idle).toEqual(['factorial_ats hiring_stage_id']);
});

it.each([
  [
    'factorial_employees',
    { action: 'terminate', id: 1, terminated_on: '2026-12-31', termination_reason: 'x' },
  ],
  [
    'factorial_attendance',
    {
      action: 'list',
      employee_id: 1,
      start_on: '2026-12-01',
      end_on: '2026-12-02',
      fields: 'compact',
    },
  ],
  ['factorial_documents', { action: 'search', employee_name: 'nobody', document_pattern: 'x' }],
  ['factorial_projects', { action: 'get', id: 1, confirm: true }],
])('does not disown what only another branch reads: %s %j', async (name, args) => {
  const { texts, isError } = await call(name, args);
  expect(isError, texts.join('\n')).toBeFalsy();
  expect(texts.join('\n')).not.toContain('Not used');
});

it('does not refuse an ID in an argument that the action does not take', async () => {
  const { texts } = await call('factorial_projects', { action: 'list', id: 0 });
  expect(texts[0]).toContain('list does not take it: id.');
});

it('discover says which parameters each action takes', async () => {
  const { texts } = await call('factorial_discover', { category: 'projects' });
  expect(texts[0]).toContain(
    '- list_time: employee_id, ends_on, limit, page, project_id, project_worker_id, starts_on\n'
  );
  const catalog = await call('factorial_discover', { category: 'job_catalog' });
  expect(catalog.texts[0]).toContain('- list_roles\n');
});

/** What a shift can hold and these actions do not write */
const details = {
  reference_date: '2026-12-01',
  location_type: 'work_from_home',
  workplace_id: 5,
  half_day: 'end_of_day',
  workable: true,
};
const segments = [{ clock_in: '09:00', clock_out: '13:00' }];
it.each([
  ['log_range', { start_on: '2026-12-01', end_on: '2026-12-01', segments }],
  ['log_days', { days: [{ date: '2026-12-01', segments }] }],
  ['create_edit_request', { date: '2026-12-01', clock_in: '09:00', reason: 'Forgot' }],
])('%s names the details of a shift that it does not write', async (action, args) => {
  const { texts } = await call('factorial_attendance', {
    action,
    employee_id: 1,
    ...args,
    ...details,
  });
  for (const name of Object.keys(details)) expect(texts[0]).toContain(name);
  const { texts: discovered } = await call('factorial_discover', { category: 'attendance' });
  const line = discovered[0].split('\n').find(l => l.startsWith(`- ${action}:`));
  for (const name of Object.keys(details)) expect(line).not.toContain(name);
});

it('names a parameter that the tool does not have', async () => {
  const listed = await call('factorial_projects', { action: 'list', state: 'closed', team_id: 3 });
  expect(listed.texts[0]).toContain('list does not take it: state, team_id.');
  expect(listed.texts[1]).toContain('Found 2 projects');
  const discovered = await call('factorial_discover', {
    category: 'teams',
    tool: 'x',
    action: 'y',
  });
  expect(discovered.texts[0]).toContain('factorial_discover does not take it: tool, action.');
  expect((await call('factorial_discover', { category: 'teams' })).texts).toHaveLength(1);
});

it('does not take the IDs of shifts for people', async () => {
  const day = { date: '2026-03-02', clock_in: '09:00', clock_out: '10:00' };
  const { texts } = await call('factorial_attendance', {
    ...{ action: 'create', employee_id: 1, ids: [1] },
    ...day,
  });
  expect(texts.join('\n')).toContain('create does not take it: ids.');
  expect(texts.join('\n')).not.toContain('would not choose whom');
});

it('says when an argument is used, but not in this call', async () => {
  const dates = { employee_id: 1, start_on: '2026-12-01', end_on: '2026-12-01' };
  const audit = { action: 'audit', ...dates, statuses: ['complete'] };
  const note = 'statuses narrows only the summary';
  for (const format of ['json', 'table'])
    expect((await call('factorial_attendance', { ...audit, format })).texts[0]).toContain(note);
  const shifts = { ...dates, action: 'list', employee_ids: [2] };
  expect((await call('factorial_attendance', shifts)).texts[0]).toContain(
    'employee_ids decided whose shifts are listed, not employee_id.'
  );
  expect((await call('factorial_attendance', audit)).texts[0]).not.toContain(note);
  const asked = { action: 'list_edit_requests', employee_id: 2, employee_ids: [1] };
  const requested = await call('factorial_attendance', asked);
  expect(requested.texts[0]).toContain('employee_ids decided whose requests are listed');
});

it('publishes a schema that does not invite names the tool does not have', async () => {
  for (const { name, inputSchema } of (await client.listTools()).tools)
    expect(inputSchema, name).not.toHaveProperty('additionalProperties');
});

it.each([
  [{ limit: 500 }, 'limit 500 was taken as 100'],
  [{ limit: 0 }, 'limit 0 was taken as 1'],
  [{ page: 0, limit: 2.5 }, 'page 0 was taken as 1, and limit 2.5 was taken as 2'],
])('says that %j was changed, before the list', async (paging, said) => {
  const { texts } = await call('factorial_employees', { action: 'list', ...paging });
  expect(texts[0]).toBe(`${said}: both are whole numbers from 1, and a page holds at most 100.`);
  expect(texts[1]).toContain('Found');
});

it('says nothing of a page and limit that are taken as they are, or not taken at all', async () => {
  const right = await call('factorial_employees', { action: 'list', page: 2, limit: 100 });
  expect(right.texts[0]).toContain('Found');
  const { texts } = await call('factorial_employees', { action: 'get', id: 1, limit: 500 });
  expect(texts[0]).toBe(
    'Not used, because get does not take it: limit. What follows is the same as without it.'
  );
});

it.each([
  'create',
  'update',
  'delete',
  'clock_in',
  'clock_out',
  'log_range',
  'log_days',
  'create_edit_request',
])('refuses %s of hours when it names people in another way', async action => {
  const sent = vi.spyOn(globalThis, 'fetch');
  const names =
    'employee_ids employeeId employee user_id employee_name employees_ids employee-id emp_id empId ' +
    'worker_id target_employee_id access_id employee_access_id assignee_id employee_email name';
  for (const name of names.split(' ')) {
    for (const more of [{}, { employee_id: 2 }]) {
      const { texts, isError } = await call('factorial_attendance', {
        action,
        [name]: [3, 4],
        ...more,
      });
      expect(isError).toBe(true);
      expect(texts).toEqual([
        `Error: ${action} does not take ${name}. ${name} would not choose whom it is about. ` +
          'Give one person as employee_id, in a call of their own. Nothing was written.',
      ]);
    }
  }
  expect(sent).not.toHaveBeenCalled();
  sent.mockRestore();
});

it('says that people who were not taken did not choose whom an answer is about', async () => {
  // A read goes on
  const read = await call('factorial_attendance', { action: 'status', employee_id: 2, user: 3 });
  expect(read.texts.join(' ')).toContain('So user did not choose whom it is about');

  // Also under a name that no action has, where a write would be about the caller
  for (const name of [
    'employeeId',
    'employee',
    'employees',
    'user_id',
    'person_ids',
    'employee_name',
  ]) {
    const wrong = await call('factorial_employees', { action: 'get', id: 1, [name]: 2 });
    expect(wrong.texts[0]).toContain(`So ${name} did not choose whom it is about`);
  }

  // One person says it too, and an ID of something else does not
  const one = await call('factorial_employees', { action: 'get', id: 1, employee_id: 2 });
  const other = await call('factorial_employees', { action: 'list', id: 1 });
  expect(other.texts[0]).not.toContain('did not choose');
  expect(one.texts[0]).toContain('So employee_id did not choose whom it is about');
});

it('names an argument that is not taken as well as a limit that was changed', async () => {
  const { texts } = await call('factorial_employees', { action: 'list', limit: 500, id: 1 });
  expect(texts[0]).toMatch(/^Not used, because list does not take it: id\..*\nlimit 500 was taken/);
});

it.each([
  [{ action: 'list_allowances', employee_id: 1 }, 'every balance of the employee is here'],
  [
    { action: 'list_leaves', pending_for_me: true },
    '(every page read, so page and limit do not apply)',
  ],
])('says nothing of a limit where %j reads every page', async (args, list) => {
  vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '1');
  const reports = inventEmployees(4).map(person => ({ ...person, timeoff_manager_id: '1' }));
  const standIn = globalThis.fetch;
  vi.stubGlobal(
    'fetch',
    standInFetch(
      {
        '/employees/employees': reports,
        '/timeoff/leaves': [],
        '/timeoff/allowances': [],
        '/timeoff/allowance_stats': [],
      },
      requests
    )
  );
  const { texts, isError } = await call('factorial_time_off', { ...args, limit: 500, page: 0 });
  vi.stubGlobal('fetch', standIn);
  vi.stubEnv('FACTORIAL_EMPLOYEE_ID', undefined);
  expect(isError).toBeFalsy();
  expect(texts.join('\n')).toContain(list);
  expect(texts.join('\n')).not.toContain('was taken as');
});

it('gives the reason of Factorial for a day that does not exist', async () => {
  const standIn = globalThis.fetch;
  const reason = 'Could not coerce value ("2026-02-30") of type (String) to desired type (Date)';
  vi.stubGlobal('fetch', async () =>
    Response.json({ errors: { errors: [reason] } }, { status: 400 })
  );
  const { texts } = await call('factorial_time_off', {
    action: 'list_leaves',
    start_on: '2026-02-30',
    finish_on: '2026-03-02',
  });
  vi.stubGlobal('fetch', standIn);
  expect(texts.join('\n')).toContain(reason);
  expect(texts.join('\n')).not.toContain('Found');
});

it('refuses to clock at the present moment when another name was to choose one', async () => {
  const sent = vi.spyOn(globalThis, 'fetch');
  for (const name of ['clockOut', 'clock_in', 'start_time', 'end_at', 'timestamp', 'at', 'now']) {
    const clock = { action: 'clock_out', employee_id: 2, [name]: '09:00' };
    const { texts, isError } = await call('factorial_attendance', clock);
    expect(isError).toBe(true);
    expect(texts[0]).toContain(`${name} would not choose the moment`);
  }
  expect(sent).not.toHaveBeenCalled();
});

it('takes a name for a person only where it is one', async () => {
  // An employment or a page number says nothing about whom it is
  for (const name of ['employment_type', 'temperature', 'template', 'page_size']) {
    const { texts } = await call('factorial_teams', { action: 'list', [name]: 'x' });
    expect(texts.join('\n')).not.toContain('did not choose whom');
  }
});
