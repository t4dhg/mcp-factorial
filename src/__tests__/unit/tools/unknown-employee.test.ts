import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  callText,
  connect,
  inventEmployees,
  standInFetch,
  type StandInRequest,
} from '../../helpers/stand-in.js';
import shiftsFixture from '../../fixtures/shifts.json' with { type: 'json' };
import { clearCache } from '../../../api.js';
import { registerAttendanceTool } from '../../../tools/attendance.js';
import { registerContractsTool } from '../../../tools/contracts.js';
import { registerDocumentsTool } from '../../../tools/documents.js';
import { registerEmployeesTool } from '../../../tools/employees.js';
import { registerPayrollTool } from '../../../tools/payroll.js';
import { registerProjectsTool } from '../../../tools/projects.js';
import { registerTeamsTool } from '../../../tools/teams.js';
import { registerTimeOffTool } from '../../../tools/time-off.js';
import { registerTrainingTool } from '../../../tools/training.js';

const range = { start_on: '2026-03-02', end_on: '2026-03-06' };
const tools: Array<[string, Parameters<typeof connect>[0], Record<string, unknown>, string?]> = [
  ['factorial_attendance', registerAttendanceTool, { action: 'list', ...range }],
  ['factorial_attendance', registerAttendanceTool, { action: 'list_edit_requests' }],
  ['factorial_contracts', registerContractsTool, { action: 'list' }],
  ['factorial_contracts', registerContractsTool, { action: 'list', ends_from: '2026-03-02' }],
  ['factorial_documents', registerDocumentsTool, { action: 'list' }],
  ['factorial_documents', registerDocumentsTool, { action: 'get_by_employee' }],
  [
    'factorial_documents',
    registerDocumentsTool,
    { action: 'download_payslips', output_dir: '/tmp/never-written' },
  ],
  ['factorial_employees', registerEmployeesTool, { action: 'list' }, 'manager_id'],
  [
    'factorial_employees',
    registerEmployeesTool,
    { action: 'search', query: 'person' },
    'manager_id',
  ],
  ['factorial_payroll', registerPayrollTool, { action: 'list_supplements' }],
  ['factorial_payroll', registerPayrollTool, { action: 'list_tax_ids' }],
  ['factorial_payroll', registerPayrollTool, { action: 'list_family' }],
  ['factorial_projects', registerProjectsTool, { action: 'list_workers' }],
  ['factorial_projects', registerProjectsTool, { action: 'list_time' }],
  ['factorial_teams', registerTeamsTool, { action: 'list' }],
  ['factorial_time_off', registerTimeOffTool, { action: 'list_leaves' }],
  ['factorial_time_off', registerTimeOffTool, { action: 'list_allowances' }],
  ['factorial_training', registerTrainingTool, { action: 'list_enrollments' }],
];

describe('a list that has nothing of an ID', () => {
  let people: ReturnType<typeof inventEmployees>;
  let requests: StandInRequest[];
  let employeesFail: boolean;
  let documents: ReturnType<typeof inventEmployees>;
  let shifts: ReturnType<typeof inventEmployees>;

  beforeEach(() => {
    clearCache();
    requests = [];
    employeesFail = false;
    documents = [];
    shifts = [];
    vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
    vi.stubEnv('FACTORIAL_MAX_RETRIES', '1');
    for (const name of ['CLIENT_ID', 'CLIENT_SECRET', 'REFRESH_TOKEN']) {
      vi.stubEnv(`FACTORIAL_OAUTH_${name}`, 'placeholder');
    }
    people = inventEmployees(3);
    people[2].access_id = '503';
    const empty = Object.fromEntries(
      [
        '/attendance/edit_timesheet_requests',
        '/contracts/contract-versions',
        '/contracts/contract_versions',
        '/payroll/supplements',
        '/payroll_employees/identifiers',
        '/payroll/family_situations',
        '/project_management/project_workers',
        '/project_management/time_records',
        '/teams/teams',
        '/timeoff/allowance_stats',
        '/timeoff/allowances',
        '/timeoff/leaves',
        '/timeoff/leave_types',
        '/timeoff/leave-types',
        '/trainings/training_memberships',
        '/trainings/trainings',
      ].map(path => [path, []])
    );
    const answer = standInFetch(
      {
        ...empty,
        '/documents/documents': documents,
        '/attendance/shifts': shifts,
        '/employees/employees': people,
        '/documents/folders': [{ id: '9', name: 'Payslips', parent_folder_id: null, active: true }],
      },
      requests
    );
    vi.stubGlobal('fetch', (input: string, init?: RequestInit) =>
      employeesFail && input.includes('/employees/employees')
        ? Promise.resolve(Response.json({}, { status: 403 }))
        : answer(input, init)
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  describe.each(tools)('%s %#', (name, register, args, field = 'employee_id') => {
    const ask = async (id: number) =>
      callText(await connect(register), name, { ...args, [field]: id });

    it('says when nobody has it, and when it is the access_id of somebody', async () => {
      const nobody = await ask(999);
      expect(nobody).toContain('Not in the list of employees, so check the ID: 999.');
      expect(nobody).not.toContain('access_id');
      expect(await ask(503)).toContain(
        'check the ID: 503. 503 is an access_id: the employee ID of that person is 3.'
      );
    });

    it('says nothing about an employee', async () => {
      const text = await ask(3);
      expect(text).toMatch(/Found 0|[Nn]o (payslips|edit|employees|time-off balance)/);
      expect(text).not.toContain('check the ID');
    });
  });

  it('says it of payslips also when a document names nobody', async () => {
    documents.push({ id: '1', filename: 'A.pdf', employee_id: null, folder_id: '9' });
    const text = await callText(await connect(registerDocumentsTool), 'factorial_documents', {
      action: 'download_payslips',
      output_dir: '/tmp/never-written',
      employee_id: 999,
    });
    expect(text).toMatch(
      /name no employee, so they were not saved: 1\s+Not in the list of employees/
    );
  });

  it('says nothing when the employees cannot be read', async () => {
    employeesFail = true;
    const text = await callText(await connect(registerDocumentsTool), 'factorial_documents', {
      action: 'get_by_employee',
      employee_id: 999,
    });
    expect(text).toContain('Found 0 documents for employee 999');
    expect(text).not.toContain('check the ID');
  });

  it('names the one of several people whose shifts are listed', async () => {
    const text = await callText(await connect(registerAttendanceTool), 'factorial_attendance', {
      action: 'list',
      ...range,
      employee_ids: [2, 999, 998],
    });
    expect(text).toContain('so check the ID: 999, 998.');
  });

  it('names it also under the shifts of somebody else', async () => {
    shifts.push({
      ...shiftsFixture.data[0],
      id: '1',
      employee_id: '2',
      date: '2026-03-03',
    });
    const text = await callText(await connect(registerAttendanceTool), 'factorial_attendance', {
      action: 'list',
      ...range,
      employee_ids: [2, 999, 3],
    });
    expect(text).toContain('Found 1 ');
    expect(text).toContain('so check the ID: 999.');
  });

  it('gives the ID behind an access_id for the balances of several people', async () => {
    const text = await callText(await connect(registerTimeOffTool), 'factorial_time_off', {
      action: 'list_allowances',
      employee_ids: [2, 503],
    });
    expect(text).toContain(
      'so check the ID: 503. 503 is an access_id: the employee ID of that person is 3.'
    );
  });

  it('reads nobody more for a list that names nobody', async () => {
    await callText(await connect(registerDocumentsTool), 'factorial_documents', { action: 'list' });
    expect(requests.some(({ path }) => path === '/employees/employees')).toBe(false);
  });
});
