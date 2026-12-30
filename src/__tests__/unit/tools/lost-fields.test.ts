/** What an answer says when Factorial renamed a field or a value that it is made of */
import { withStatus } from '../../../api/filtered-list.js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { requestAlreadyThere } from '../../../already-there.js';
import { clearCache } from '../../../api.js';
import { registerAtsTool } from '../../../tools/ats.js';
import { registerAttendanceTool } from '../../../tools/attendance.js';
import { registerContractsTool } from '../../../tools/contracts.js';
import { registerDocumentsTool } from '../../../tools/documents.js';
import { registerPayrollTool } from '../../../tools/payroll.js';
import { registerProjectsTool } from '../../../tools/projects.js';
import { registerTimeOffTool } from '../../../tools/time-off.js';
import { registerTrainingTool } from '../../../tools/training.js';
import { callText, connect, inventEmployees, standInFetch } from '../../helpers/stand-in.js';

type Row = { id: string } & Record<string, unknown>;
const without = (record: Row, ...fields: string[]): Row => ({
  ...record,
  ...Object.fromEntries(fields.map(field => [field, undefined])),
});
const REGISTER = {
  factorial_ats: registerAtsTool,
  factorial_attendance: registerAttendanceTool,
  factorial_contracts: registerContractsTool,
  factorial_documents: registerDocumentsTool,
  factorial_payroll: registerPayrollTool,
  factorial_projects: registerProjectsTool,
  factorial_time_off: registerTimeOffTool,
  factorial_training: registerTrainingTool,
};

async function ask(
  tool: keyof typeof REGISTER,
  args: Record<string, unknown>,
  records: Record<string, Row[]>
): Promise<string> {
  clearCache();
  vi.stubGlobal('fetch', standInFetch(records, []));
  return callText(await connect(REGISTER[tool]), tool, args);
}

beforeEach(() => {
  clearCache();
  vi.stubEnv('FACTORIAL_API_KEY', 'test-key');
  vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '1');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const REQUESTS = '/attendance/edit_timesheet_requests';
const request: Row = {
  id: '5',
  employee_id: '1',
  request_type: 'create_shift',
  approved: true,
  date: '2026-03-02',
  clock_in: '09:00',
  clock_out: '10:00',
  workable: true,
  reason: null,
  attendance_shift_id: '8',
};

it('does not call an edit request pending when Factorial does not say its state', async () => {
  const list = (row: Row) =>
    ask('factorial_attendance', { action: 'list_edit_requests' }, { [REQUESTS]: [row] });
  const whole = await list(request);
  expect(whole).toContain(' approved ');
  expect(whole).not.toContain('No record');
  expect(await list({ ...request, approved: null })).toContain(' pending ');
  expect(await list({ ...request, approved: false })).toContain(' rejected ');
  const lost = await list(without(request, 'approved'));
  expect(lost).toContain('state not known');
  expect(lost).not.toContain('pending');
  expect(lost).toContain('No record of this list has: approved.');
});

it.each(['date', 'clock_in', 'clock_out', 'workable', 'reason'])(
  'names %s when no edit request has it',
  async field => {
    const rows = { [REQUESTS]: [without(request, field)] };
    const text = await ask('factorial_attendance', { action: 'list_edit_requests' }, rows);
    expect(text).toContain(`No record of this list has: ${field}.`);
  }
);

it.each([
  ['approved', { date: '2026-03-02' }],
  ['date', { date: '2026-03-02' }],
  ['attendance_shift_id', { attendance_shift_id: 8 }],
  ['attendance_shift_id', { attendance_shift_id: 8, date: '2026-03-04' }],
])('without %s, does not say whether there is already an edit request', async (field, about) => {
  const read = (row: Row) => {
    vi.stubGlobal('fetch', standInFetch({ [REQUESTS]: [row] }, []));
    return requestAlreadyThere({ employee_id: 1, ...about } as never);
  };
  expect(await read(request)).toBe('');
  expect(await read({ ...request, approved: null })).toContain('not decided yet');
  expect(await read(without({ ...request, approved: null }, field))).toContain('could not be read');
});

it('does not look for the documents of nobody when employees come without an id', async () => {
  const text = await ask(
    'factorial_documents',
    { action: 'search', employee_name: 'Person 1' },
    {
      '/employees/employees': inventEmployees(2).map(person => without(person, 'id')),
      '/documents/documents': [],
    }
  );
  expect(text).toContain('without id');
  expect(text).not.toContain('Found 0');
});

const contract: Row = {
  id: '3',
  employee_id: '1',
  effective_on: '2020-01-01',
  ends_on: null,
  job_catalog_level_id: '4',
  salary_amount: 100000,
  salary_frequency: 'yearly',
  working_hours: 4000,
};

it('says when who has left cannot be told from the employees', async () => {
  const [person] = inventEmployees(1);
  const read = (employee: Row) =>
    ask(
      'factorial_contracts',
      { action: 'by_job_level', job_level_id: 4 },
      {
        '/employees/employees': [employee],
        '/contracts/contract-versions': [contract],
        '/job_catalog/levels': [{ id: '4', role_id: '1', name: 'L' }],
        '/job_catalog/tree_nodes': [],
      }
    );
  const whole = { ...person, terminated_on: null };
  expect(await read(whole)).toContain('Found 1');
  expect(await read(whole)).not.toContain('Not certain');
  expect(await read(without(whole, 'terminated_on'))).toContain(
    'did not send terminated_on of anybody'
  );
  expect(await read(without(whole, 'active'))).toContain('did not send active of anybody');
});

it('says that the unit of a contract is not known when its number has another name', async () => {
  const read = (row: Row) =>
    ask(
      'factorial_contracts',
      { action: 'get_with_employee', employee_id: 1 },
      {
        '/employees/employees': inventEmployees(1),
        '/contracts/contract-versions': [row],
      }
    );
  expect(await read(contract)).not.toContain('did not send');
  expect(await read({ ...contract, salary_amount: null })).not.toContain('did not send');
  for (const field of ['salary_amount', 'working_hours']) {
    expect(await read(without(contract, field))).toContain(
      `did not send ${field} of this contract`
    );
  }
});

it('gives the full name of a candidate when a part of it is not sent', async () => {
  const candidate = { id: '1', first_name: 'Person', last_name: 'One', full_name: 'Person One' };
  for (const field of ['first_name', 'last_name', 'full_name']) {
    const text = await ask(
      'factorial_ats',
      { action: 'list_candidates' },
      { '/ats/candidates': [without(candidate, field)] }
    );
    expect(text).toContain('"name":"Person One"');
  }
});

it.each([
  ['factorial_projects', 'list', '/project_management/projects', 'active'],
  ['factorial_ats', 'list_postings', '/ats/job_postings', 'published'],
  ['factorial_training', 'list_enrollments', '/trainings/training_memberships', 'completed'],
] as const)(
  '%s %s with a status names the ones it does not know',
  async (tool, action, path, status) => {
    const read = (args: object, ...statuses: string[]) => {
      const rows = statuses.map((one, i) => ({ id: String(i + 1), status: one }));
      return ask(
        tool,
        { action, ...args },
        { [path]: rows, '/employees/employees': [], '/trainings/trainings': [] }
      );
    };
    const renamed = await read({ status }, 'live', 'live', status);
    expect(renamed).toContain('Not in this answer: 2 with a status');
    expect(renamed).toContain('does not know (live)');
    expect(renamed).toContain('Found 1 ');
    expect(await read({ status }, status)).not.toContain('Not in this answer');
    expect(await read({}, 'live')).not.toContain('Not in this answer');
    // One that is known, and is another than the one asked for, belongs outside the answer
    const other = { active: 'closed', published: 'draft', completed: 'started' }[status];
    expect(await read({ status }, other)).not.toContain('Not in this answer');
    expect(await read({ status }, other)).toContain('Found 0');
  }
);

it('names what the tasks behind the tasks of a project come without', async () => {
  const task = { id: '9', name: 'A', status: 'done', due_on: null, assignee_ids: [] };
  const read = (row: Row) =>
    ask(
      'factorial_projects',
      { action: 'list_tasks' },
      {
        '/project_management/project_tasks': [{ id: '1', project_id: '2', task_id: '9' }],
        '/tasks/tasks': [row],
        '/employees/employees': [],
      }
    );
  expect(await read(task)).not.toContain('No record');
  for (const field of ['name', 'status', 'due_on', 'assignee_ids']) {
    expect(await read(without(task, field))).toContain(
      `No record of this list has: ${field === 'assignee_ids' ? 'assignees' : field}.`
    );
  }
});

it.each(['full', 'compact'])('says that supplements came without a person (%s)', async fields => {
  const text = await ask(
    'factorial_payroll',
    { action: 'list_supplements', fields },
    { '/payroll/supplements': [{ id: '1', amount_in_cents: 100 }], '/employees/employees': [] }
  );
  expect(text).toMatch(/No record of this list has: employee_id, employee_name/);
});

const leave: Row = {
  id: '1',
  employee_id: '1',
  leave_type_id: '2',
  start_on: '2026-03-02',
  finish_on: '2026-03-02',
  approved: true,
  days_taken: 1,
  half_day: null,
  description: null,
  deleted_at: null,
};

it('says that leave types and allowances came without a name', async () => {
  const leaves = await ask(
    'factorial_time_off',
    { action: 'list_leaves' },
    {
      '/timeoff/leaves': [leave],
      '/timeoff/leave-types': [{ id: '2' }],
      '/employees/employees': inventEmployees(1),
    }
  );
  expect(leaves).toMatch(/No record of this list has: [^.]*leave_type_name/);
  const balances = await ask(
    'factorial_time_off',
    { action: 'list_allowances', employee_id: 1 },
    {
      '/timeoff/allowance_stats': [{ id: '1', employee_id: '1', allowance_id: '6' }],
      '/timeoff/allowances': [{ id: '6' }],
      '/employees/employees': inventEmployees(1),
    }
  );
  expect(balances).toMatch(/No record of this list has: allowance_name, unit/);
});

it.each([3, { a: 1 }, null, 'a\nb', 'x'.repeat(3000)])(
  'shows the records that match beside one with the status %j',
  async status => {
    const text = await ask(
      'factorial_projects',
      { action: 'list', status: 'active' },
      {
        '/project_management/projects': [
          { id: '1', status },
          { id: '2', status: 'active' },
        ],
      }
    );
    expect(text).toContain('Found 1 ');
    const [note] = text.split('Found 1 ');
    expect(note).toMatch(/^Not in this answer: 1 with a status .* \(\S.*\)\. Without/);
    expect(note.length).toBeLessThan(700);
  }
);

it('does not call a field renamed that only some records come without', async () => {
  const rows = [request, { ...without(request, 'approved', 'reason'), id: '6' }];
  const list = await ask(
    'factorial_attendance',
    { action: 'list_edit_requests' },
    { [REQUESTS]: rows }
  );
  expect(list).toContain('state not known');
  expect(list).not.toContain('No record');
  // The one without a state may be decided
  expect(await requestAlreadyThere({ employee_id: 1, date: '2026-03-02' } as never)).toContain(
    'could not be read'
  );

  const supplements = await ask(
    'factorial_payroll',
    { action: 'list_supplements' },
    {
      '/payroll/supplements': [
        { id: '1', employee_id: '1' },
        { id: '2', amount_in_cents: 1 },
      ],
      '/employees/employees': inventEmployees(1),
    }
  );
  expect(supplements).toContain('"employee_name":"Person 1"');

  const people = inventEmployees(2).map(person => ({ ...person, terminated_on: null }));
  const present = await ask(
    'factorial_contracts',
    { action: 'by_job_level', job_level_id: 4 },
    {
      '/employees/employees': [people[0], without(people[1], 'terminated_on')],
      '/contracts/contract-versions': [contract],
      '/job_catalog/levels': [{ id: '4', role_id: '1', name: 'L' }],
      '/job_catalog/tree_nodes': [],
    }
  );
  expect(present).toContain('Found 1');
  expect(present).not.toContain('Not certain');
});

it('says nothing about a contract that is not there', async () => {
  const text = await ask(
    'factorial_contracts',
    { action: 'get_with_employee', employee_id: 1 },
    { '/employees/employees': inventEmployees(1), '/contracts/contract-versions': [] }
  );
  expect(text).toContain('Person 1');
  expect(text).not.toContain('did not send');
});

it('makes the name of a candidate from its parts when both are sent', async () => {
  const text = await ask(
    'factorial_ats',
    { action: 'list_candidates' },
    { '/ats/candidates': [{ id: '1', first_name: 'A', last_name: 'B', full_name: 'Other' }] }
  );
  expect(text).toContain('"name":"A B"');
});

it('calls nothing renamed when a task has nobody, or cannot be read', async () => {
  const read = (tasks: Row[]) =>
    ask(
      'factorial_projects',
      { action: 'list_tasks' },
      {
        '/project_management/project_tasks': [{ id: '1', project_id: '2', task_id: '9' }],
        '/tasks/tasks': tasks,
        '/employees/employees': [],
      }
    );
  const nobody = { id: '9', name: 'A', status: 'done', due_on: null, assignee_ids: null };
  for (const text of [await read([nobody]), await read([])]) {
    expect(text).toContain('"assignees":null');
    expect(text).not.toContain('No record');
  }
});

it('keeps the name of a leave type or an allowance that is only missing for some', async () => {
  const balances = (definitions: Row[]) =>
    ask(
      'factorial_time_off',
      { action: 'list_allowances', employee_id: 1 },
      {
        '/timeoff/allowance_stats': [{ id: '1', employee_id: '1', allowance_id: '6' }],
        '/timeoff/allowances': definitions,
        '/employees/employees': inventEmployees(1),
      }
    );
  const named = await balances([
    { id: '6', name: 'Holidays', allowance_type: 'days' },
    { id: '7' },
  ]);
  expect(named).toContain('"allowance_name":"Holidays"');
  expect(await balances([])).toContain('"allowance_name":null');

  const one = await ask(
    'factorial_time_off',
    { action: 'get_leave', id: 1 },
    {
      '/timeoff/leaves': [leave],
      '/timeoff/leave-types': [{ id: '2' }],
      '/employees/employees': inventEmployees(1),
    }
  );
  expect(one).toContain('"leave_type_name": null');
});

it('names a status that is empty or no text', () => {
  const rows = [null, { name: 'live' }, 'active', undefined].map(status => ({ status }));
  const read = withStatus(rows as Array<{ status: string }>, 'active', ['active', 'closed']);
  expect(read.found).toHaveLength(1);
  expect(read.otherStatus).toBe(3);
  expect(read.otherStatuses).toEqual(['no status', '{"name":"live"}']);
});
