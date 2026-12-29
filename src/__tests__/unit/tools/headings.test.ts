/**
 * The heading of a list names the filters that were applied
 *
 * "Found 0 documents" to somebody who asked for one folder reads as "there are
 * no documents". Every action that takes a filter has a row here, and the last
 * test fails when a new one has none.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll, afterEach } from 'vitest';
import {
  callText,
  inventEmployees,
  listedIds,
  standInFetch,
  type StandInRequest,
} from '../../helpers/stand-in.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import shiftsFixture from '../../fixtures/shifts.json' with { type: 'json' };
import { server } from '../../../tools/index.js';
import { TAKEN_ARGUMENTS } from '../../../tools/taken-arguments.js';
import { clearCache } from '../../../api.js';

const PATHS = [
  '/ats/applications',
  '/ats/candidates',
  '/ats/job_postings',
  '/attendance/edit_timesheet_requests',
  '/attendance/shifts',
  '/contracts/contract-versions',
  '/documents/documents',
  '/documents/folders',
  '/employees/employees',
  '/locations/work_areas',
  '/payroll/family_situations',
  '/payroll/supplements',
  '/payroll_employees/identifiers',
  '/project_management/project_tasks',
  '/project_management/project_workers',
  '/project_management/projects',
  '/project_management/time_records',
  '/teams/teams',
  '/timeoff/allowance_stats',
  '/timeoff/leaves',
  '/trainings/sessions',
  '/trainings/training_memberships',
  '/trainings/trainings',
];

type Row = [tool: string, action: string, filters: Record<string, unknown>, heading: string];
const days = { start_on: '2026-03-01', end_on: '2026-03-31' };
const rows: Row[] = [
  ['ats', 'list_postings', { status: 'archived' }, 'job postings with status archived ('],
  ['ats', 'list_candidates', { email: ' a@example.com ' }, 'candidates with email a@example.com ('],
  [
    'ats',
    'list_applications',
    { job_posting_id: 4, candidate_id: 5 },
    'applications with job_posting_id 4 and candidate_id 5 (',
  ],
  [
    'attendance',
    'list',
    { employee_id: 2, ...days, workable: false, ids: [7, 8], updated_at: '2026-03-02' },
    'shifts for employee 2 with start_on 2026-03-01 and end_on 2026-03-31 and ids 7, 8 and updated_at 2026-03-02 and workable false (',
  ],
  ['attendance', 'list_edit_requests', { employee_ids: [2, 3] }, 'on record for employees 2, 3.'],
  ['contracts', 'list', { employee_id: 2 }, 'contracts with employee_id 2 ('],
  [
    'documents',
    'list',
    { folder_id: 4, employee_id: 2 },
    'documents with folder_id 4 and employee_id 2 (',
  ],
  ['documents', 'list_folders', { folder_id: 4 }, 'folders in folder 4:'],
  [
    'employees',
    'list',
    { team_id: 7, manager_id: 9 },
    'employees with team_id 7 and manager_id 9 (',
  ],
  ['payroll', 'list_supplements', { employee_id: 2 }, 'payroll supplements with employee_id 2 ('],
  [
    'payroll',
    'list_tax_ids',
    { employee_id: 2, country: 'pt' },
    'tax identifiers with employee_id 2 and country pt (',
  ],
  ['payroll', 'list_family', { employee_id: 2 }, 'family situations with employee_id 2 ('],
  ['projects', 'list', { status: 'closed' }, 'projects with status closed ('],
  ['projects', 'list_tasks', { project_id: 4 }, 'tasks with project_id 4 ('],
  [
    'projects',
    'list_workers',
    { project_id: 4, employee_id: 2 },
    'project workers with project_id 4 and employee_id 2 (',
  ],
  [
    'projects',
    'list_time',
    { project_worker_id: 3, project_id: 4, employee_id: 2, starts_on: '2026-03-01', ends_on: 'x' },
    'time records with project_worker_id 3 and project_id 4 and employee_id 2 and starts_on 2026-03-01 (',
  ],
  [
    'time_off',
    'list_leaves',
    { employee_id: 2, leave_type_id: 5, start_on: '2026-03-01', finish_on: '2026-03-31' },
    'leaves with employee_id 2 and leave_type_id 5 and start_on 2026-03-01 and finish_on 2026-03-31 (',
  ],
  ['teams', 'list', { employee_id: 2 }, 'teams with employee_id 2 ('],
  ['work_areas', 'list', { location_id: 3 }, 'work areas with location_id 3 ('],
  ['training', 'list_sessions', { training_id: 6 }, 'sessions with training_id 6 ('],
  [
    'training',
    'list_enrollments',
    { training_id: 6, employee_id: 2 },
    'enrollments with training_id 6 and employee_id 2 (',
  ],
];

/** Lists whose heading says it another way, each with its own test */
const ELSEWHERE = new Set(['time_off list_allowances']);

const client = new Client({ name: 'test-client', version: '0.0.0' });
beforeAll(async () => {
  // Importing the server connects it to standard input and output
  await server.close();
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
});
afterAll(() => client.close());

describe('the heading of a list', () => {
  beforeEach(() => {
    clearCache();
    vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
    vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '');
    const empty = Object.fromEntries(PATHS.map(path => [path, []]));
    empty['/teams/teams'] = [{ id: '7', name: 'Team', employee_ids: [], lead_ids: [] }] as never[];
    vi.stubGlobal('fetch', standInFetch(empty));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  const call = (tool: string, args: Record<string, unknown>) =>
    callText(client, `factorial_${tool}`, args);

  it.each(rows)('%s %s names its filters', async (tool, action, filters, heading) => {
    expect(await call(tool, { action, ...filters })).toContain(heading);
  });

  it.each(rows)('%s %s names none when there is none', async (tool, action) => {
    const range = tool === 'attendance' && action === 'list' ? days : {};
    const text = await call(tool, { action, ...range });
    // The stand-in has one team, for the filter of the employees
    expect(text).toMatch(tool === 'teams' ? /^Found 1 teams \(/ : /Found 0|No edit timesheet/);
    expect(text.replace('with start_on 2026-03-01 and end_on 2026-03-31', '')).not.toContain(
      ' with '
    );
  });

  it.each<Row>([
    ['attendance', 'list', { ...days, half_day: 'end_of_day' }, 'and half_day end_of_day ('],
    [
      'documents',
      'search',
      { employee_name: 'Person 2', document_pattern: 'pay' },
      'pattern pay (',
    ],
    [
      'time_off',
      'list_leaves',
      { pending_for_me: true, employee_id: 2, start_on: '2027-01-01', finish_on: '2027-01-31' },
      'Found 0 pending leaves routed to you, Person 1 (employee 1) with employee_id 2 and start_on 2027-01-01 and finish_on 2027-01-31 (',
    ],
  ])('%s %s names what else it was narrowed by', async (tool, action, filters, heading) => {
    vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '1');
    const people = inventEmployees(3).map(person => ({ ...person, timeoff_manager_id: '1' }));
    vi.stubGlobal(
      'fetch',
      standInFetch({
        '/employees/employees': people,
        '/documents/documents': [],
        '/attendance/shifts': [],
        '/timeoff/leaves': [],
      })
    );
    expect(await call(tool, { action, ...filters })).toContain(heading);
  });

  it.each<Row>([
    ['attendance', 'list', { ...days, ids: [], updated_at: '' }, 'and end_on 2026-03-31 ('],
    ['time_off', 'list_leaves', { start_on: '', finish_on: '' }, 'Found 0 leaves ('],
    ['projects', 'list', { status: 'finished' }, 'Found 0 projects ('],
    ['ats', 'list_postings', { status: 'closed' }, 'Found 0 job postings ('],
  ])('%s %s does not name a filter that was not applied', async (tool, action, args, heading) => {
    expect(await call(tool, { action, ...args })).toContain(heading);
  });

  it('has a row for every list that takes a filter', () => {
    const filtered = Object.entries(TAKEN_ARGUMENTS).flatMap(([tool, actions]) =>
      Object.entries(actions)
        .filter(([action]) => action.startsWith('list'))
        .filter(([, taken]) => taken.some(name => name !== 'page' && name !== 'limit'))
        .map(([action]) => `${tool.replace('factorial_', '')} ${action}`)
    );
    const covered = rows.map(([tool, action]) => `${tool} ${action}`);
    expect(filtered.filter(list => !ELSEWHERE.has(list)).sort()).toEqual(covered.sort());
  });
});

describe('records of somebody else', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('are left out of shifts and edit requests, which say whose they are', async () => {
    clearCache();
    vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
    const of = (id: string, employee_id: string) => ({
      ...shiftsFixture.data[0],
      id,
      employee_id,
      date: '2026-03-02',
      clock_in: '09:00',
      clock_out: '17:00',
      request_type: 'create_shift',
      reason: 'Forgot',
    });
    const records = [of('11', '2'), of('12', '3'), of('13', '22')];
    // The stand-in ignores the filter, as Factorial does with one it does not know
    vi.stubGlobal(
      'fetch',
      standInFetch({
        '/attendance/shifts': records,
        '/attendance/edit_timesheet_requests': records,
      })
    );
    const call = (args: Record<string, unknown>) => callText(client, 'factorial_attendance', args);
    const shifts = await call({ action: 'list', employee_id: 2, ...days });
    expect(shifts).toContain('Found 1 shift for employee 2');
    expect(shifts).not.toMatch(/"id": ?"1[23]"/);
    const requests = await call({ action: 'list_edit_requests', employee_id: 2 });
    expect(requests).toContain('1 edit timesheet request for employee 2');
    expect(requests).toMatch(/11 +employee 2 +2026-03-02/);
    expect(requests).not.toMatch(/employee 22|employee 3/);
    const everybody = await call({ action: 'list_edit_requests', employee_ids: [] });
    expect(everybody).toContain('3 edit timesheet requests company-wide');
    expect(everybody).toMatch(/12 +employee 3 /);
  });

  it('cannot add a line to the list with the reason of a request', async () => {
    clearCache();
    vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
    const request = {
      id: '11',
      employee_id: '2',
      request_type: 'create_shift',
      reason: 'x\n  99  employee 3  2026-03-03  delete_shift approved',
    };
    vi.stubGlobal('fetch', standInFetch({ '/attendance/edit_timesheet_requests': [request] }));
    const text = await callText(client, 'factorial_attendance', {
      action: 'list_edit_requests',
      employee_id: 2,
    });
    expect(text).toContain('x 99 employee 3');
    expect(text).not.toMatch(/^ *99/m);
  });

  it('are left out, and the other half of the day as well', async () => {
    clearCache();
    vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
    const requests: StandInRequest[] = [];
    const shift = (id: string, half_day: string | null) => ({
      ...shiftsFixture.data[0],
      id,
      date: days.start_on,
      half_day,
    });
    vi.stubGlobal(
      'fetch',
      standInFetch(
        {
          '/attendance/shifts': [
            shift('11', null),
            shift('12', 'beggining_of_day'),
            shift('13', 'beginning_of_day'),
            shift('14', 'end_of_day'),
          ],
        },
        requests
      )
    );
    const halves = async (half_day: string) =>
      listedIds(
        await callText(client, 'factorial_attendance', {
          action: 'list',
          employee_ids: [],
          half_day,
          ...days,
        })
      );
    expect(await halves('beggining_of_day')).toEqual(['12', '13']);
    expect(await halves('end_of_day')).toEqual(['14']);
    // Factorial answers 400 to the name of a half
    expect(requests.map(({ query }) => query.get('half_day'))).toEqual(['true', 'true']);
    // Without a half, false could leave the half days out
    const all = { action: 'list', employee_ids: [], ...days };
    expect(listedIds(await callText(client, 'factorial_attendance', all))).toHaveLength(4);
    expect(requests.at(-1)?.query.has('half_day')).toBe(false);
  });
});
