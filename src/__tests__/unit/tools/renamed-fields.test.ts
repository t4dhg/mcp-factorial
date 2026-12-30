/** A field that Factorial renamed or stopped sending must not read as "there is none" */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearCache, getEmployee } from '../../../api.js';
import { countContractsInForce, getLatestContract } from '../../../api/contracts.js';
import { readFiltered, withField } from '../../../api/filtered-list.js';
import { asJson } from '../../../tool-utils.js';
import { registerEmployeeResources } from '../../../resources/employees.js';
import { registerAtsTool } from '../../../tools/ats.js';
import { registerContractsTool } from '../../../tools/contracts.js';
import { registerDocumentsTool } from '../../../tools/documents.js';
import { registerEmployeesTool } from '../../../tools/employees.js';
import { registerPayrollTool } from '../../../tools/payroll.js';
import { registerProjectsTool } from '../../../tools/projects.js';
import { registerTimeOffTool } from '../../../tools/time-off.js';
import { registerWorkAreasTool } from '../../../tools/work-areas.js';
import { callText, connect, inventEmployees, standInFetch } from '../../helpers/stand-in.js';

const without = (records: object[], ...fields: string[]) =>
  records.map(record => ({
    ...record,
    ...Object.fromEntries(fields.map(field => [field, undefined])),
  }));

beforeEach(() => {
  clearCache();
  vi.stubEnv('FACTORIAL_API_KEY', 'test-key');
  vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '1');
  // Without these, a download stops before it reads anything
  vi.stubEnv('FACTORIAL_OAUTH_CLIENT_ID', 'client-1');
  vi.stubEnv('FACTORIAL_OAUTH_CLIENT_SECRET', 'placeholder');
  vi.stubEnv('FACTORIAL_OAUTH_REFRESH_TOKEN', 'placeholder');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const people = inventEmployees(3);

it.each([
  { action: 'list' },
  { action: 'get_by_employee', employee_id: 1 },
  { action: 'search', employee_name: 'Person 1' },
])('documents $action shows the day, and says when no document has one', async args => {
  const document = { id: '7', filename: 'a.pdf', employee_id: '1', folder_id: '1' };
  for (const [created_at, said] of [
    ['2026-02-28T10:00:00Z', /"created_on": ?"2026-02-28"/],
    [undefined, /created_on/],
  ] as const) {
    clearCache();
    vi.stubGlobal(
      'fetch',
      standInFetch({
        '/employees/employees': people,
        '/documents/documents': [{ ...document, created_at }],
      } as never)
    );
    const text = await callText(await connect(registerDocumentsTool), 'factorial_documents', args);
    expect(text).toMatch(said);
    if (!created_at) expect(text).not.toMatch(/"created_on"/);
  }
});
const NAMES = ['full_name', 'preferred_name', 'first_name', 'last_name'];
const record = { id: '1', name: 'Example' };

it.each<[string, Record<string, unknown>, string, object[], string]>([
  [
    'employees',
    { action: 'list', manager_id: 1 },
    '/employees/employees',
    without(people, 'manager_id'),
    'manager_id',
  ],
  [
    'employees',
    { action: 'list', location_id: 1 },
    '/employees/employees',
    without(people, 'location_id'),
    'location_id',
  ],
  [
    'employees',
    { action: 'search', query: 'Person' },
    '/employees/employees',
    without(people, ...NAMES),
    'full_name',
  ],
  [
    'employees',
    { action: 'search', query: 'Person' },
    '/employees/employees',
    // Most people have no preferred name, so an empty one does not show that names are there
    without(people, 'full_name', 'first_name', 'last_name').map(person => ({
      ...person,
      preferred_name: null,
    })),
    'full_name',
  ],
  [
    'employees',
    { action: 'search', query: 'a@example.com' },
    '/employees/employees',
    without(people, 'email'),
    'email',
  ],
  [
    'contracts',
    { action: 'list', employee_id: 1 },
    '/contracts/contract-versions',
    [record],
    'employee_id',
  ],
  [
    'documents',
    { action: 'list', employee_id: 1 },
    '/documents/documents',
    [{ ...record, folder_id: '1' }],
    'employee_id',
  ],
  [
    'documents',
    { action: 'list', folder_id: 1 },
    '/documents/documents',
    [{ ...record, employee_id: '1' }],
    'folder_id',
  ],
  [
    'documents',
    { action: 'list_folders', folder_id: 1 },
    '/documents/folders',
    [record],
    'parent_folder_id',
  ],
  [
    'documents',
    { action: 'get_by_employee', employee_id: 1 },
    '/documents/documents',
    [record],
    'employee_id',
  ],
  [
    'projects',
    { action: 'list', status: 'active' },
    '/project_management/projects',
    [record],
    'status',
  ],
  [
    'projects',
    { action: 'list_tasks', project_id: 1 },
    '/project_management/project_tasks',
    [record],
    'project_id',
  ],
  [
    'ats',
    { action: 'list_postings', status: 'published' },
    '/ats/job_postings',
    [record],
    'status',
  ],
  [
    'ats',
    { action: 'list_candidates', email: 'a@example.com' },
    '/ats/candidates',
    [record],
    'email',
  ],
  [
    'projects',
    { action: 'list_time', employee_id: 1 },
    '/project_management/project_workers',
    [{ ...record, project_id: '1' }],
    'employee_id',
  ],
  [
    'projects',
    { action: 'list_time', employee_id: 1 },
    '/project_management/time_records',
    [record],
    'project_worker_id',
  ],
  [
    'projects',
    { action: 'list_time', project_id: 1 },
    '/project_management/project_workers',
    [{ ...record, employee_id: '1' }],
    'project_id',
  ],
  [
    'documents',
    { action: 'search', employee_name: 'Person', folder_id: 1 },
    '/documents/documents',
    [{ ...record, employee_id: '1', filename: 'Example.pdf' }],
    'folder_id',
  ],
  [
    'documents',
    { action: 'search', employee_name: 'Person' },
    '/documents/documents',
    [record],
    'employee_id',
  ],
  [
    'documents',
    { action: 'download_payslips', employee_id: 1, output_dir: '/nonexistent' },
    '/documents/folders',
    [{ ...record, name: 'Payslips' }],
    'parent_folder_id',
  ],
  [
    'documents',
    { action: 'download_payslips', employee_id: 1, output_dir: '/nonexistent' },
    '/documents/documents',
    [{ ...record, employee_id: '1' }],
    'folder_id',
  ],
  [
    'contracts',
    { action: 'by_job_role', job_role_id: 1 },
    '/contracts/contract-versions',
    [record],
    'employee_id',
  ],
  [
    'time_off',
    { action: 'list_leaves', pending_for_me: true },
    '/employees/employees',
    without(people, 'timeoff_manager_id'),
    'timeoff_manager_id',
  ],
  [
    'employees',
    { action: 'list', only_active: true },
    '/employees/employees',
    without(people, 'active'),
    'active',
  ],
  [
    'payroll',
    { action: 'list_tax_ids', employee_id: 1 },
    '/payroll_employees/identifiers',
    [{ ...record, country: 'pt' }],
    'employee_id',
  ],
  [
    'work_areas',
    { action: 'list', location_id: 1 },
    '/locations/work_areas',
    [record],
    'location_id',
  ],
])('%s %j is an error when no record has the field', async (tool, args, path, records, field) => {
  vi.stubGlobal(
    'fetch',
    standInFetch(
      {
        '/employees/employees': people,
        '/documents/folders': [{ id: '1', name: 'Payslips', parent_folder_id: null }],
        '/project_management/time_records': [{ id: '1', project_worker_id: '1' }],
        '/project_management/project_workers': [{ id: '1', project_id: '1', employee_id: '1' }],
        '/job_catalog/roles': [{ id: '1', name: 'Example' }],
        '/job_catalog/levels': [],
        '/job_catalog/tree_nodes': [],
        [path]: records,
      },
      []
    )
  );
  const client = await connect(
    registerAtsTool,
    registerContractsTool,
    registerDocumentsTool,
    registerEmployeesTool,
    registerPayrollTool,
    registerProjectsTool,
    registerTimeOffTool,
    registerWorkAreasTool
  );
  const text = await callText(client, `factorial_${tool}`, args);
  expect(text).toMatch(/^Error: /);
  expect(text).toContain(`without ${field}`);
  expect(text).not.toContain('Found 0');
});

it('is an error for the contract in force, instead of no contract', async () => {
  vi.stubGlobal('fetch', standInFetch({ '/contracts/contract-versions': [record] }, []));
  await expect(getLatestContract(1)).rejects.toThrow('without employee_id');
  await expect(countContractsInForce(1)).rejects.toThrow('without employee_id');
});

it('does not give a flat organisation chart when nobody has a manager_id', async () => {
  const read = async (records: object[]) => {
    clearCache();
    vi.stubGlobal('fetch', standInFetch({ '/employees/employees': records } as never));
    const client = await connect(registerEmployeeResources);
    const { contents } = await client.readResource({ uri: 'factorial://org-chart' });
    return (contents[0] as { text: string }).text;
  };
  await expect(read(without(people, 'manager_id'))).rejects.toThrow('without manager_id');
  expect(await read([])).toBe('[]');
});

it('finds people by ids that Factorial sends as numbers', async () => {
  const numbered = people.map((person, i) => ({
    ...person,
    id: i + 1,
    manager_id: i ? 1 : null,
    location_id: 7,
  }));
  vi.stubGlobal(
    'fetch',
    standInFetch({
      '/employees/employees': numbered,
      '/teams/teams': [{ id: '4', name: 'Team', employee_ids: ['2', 3] }],
    } as never)
  );
  const client = await connect(registerEmployeesTool, registerEmployeeResources);
  const list = (args: object) =>
    callText(client, 'factorial_employees', { action: 'list', ...args });
  expect(await list({ manager_id: 1 })).toContain('Found 2');
  // The record itself is not there, so it is looked for in the list
  expect((await getEmployee(2)).id).toBe(2);
  expect(await list({ location_id: 7 })).toContain('Found 3');
  expect(await list({ team_id: 4 })).toContain('Found 2');
  const { contents } = await client.readResource({ uri: 'factorial://org-chart' });
  const [top, ...others] = JSON.parse((contents[0] as { text: string }).text) as Array<{
    reports: object[];
  }>;
  expect([top.reports.length, others]).toEqual([2, []]);
});

it('takes a field without a value as a field, and an empty list as empty', async () => {
  const nobody = people.map(person => ({ ...person, manager_id: null }));
  vi.stubGlobal('fetch', standInFetch({ '/employees/employees': nobody }, []));
  const client = await connect(registerEmployeesTool);
  const list = () => callText(client, 'factorial_employees', { action: 'list', manager_id: 1 });
  expect(await list()).toContain('Found 0');
  clearCache();
  vi.stubGlobal('fetch', standInFetch({ '/employees/employees': [] }, []));
  expect(await list()).toContain('Found 0');
});

it('says under a list which of its fields no record has', () => {
  const text = asJson([
    { id: '1', name: undefined, email: undefined, phone: null },
    { id: '2', name: undefined, email: 'a@example.com', phone: null },
  ]);
  expect(text).toMatch(/\n]\n\nNo record of this list has: name\. /);
  expect(asJson([{ id: '1' }, { id: '2', name: undefined }])).not.toContain('No record');
  expect(asJson(['a', undefined])).not.toContain('No record');
});

it('needs the field of every filter, and only on one record or one part of the name', () => {
  const records = [{ id: '1', employee_id: '1' }, { id: '2' }] as Array<Record<string, string>>;
  expect(withField(records, 'employee_id')).toBe(records);
  expect(withField(records, 'full_name', 'id')).toBe(records);
  vi.stubGlobal('fetch', standInFetch({ '/a': records }, []));
  const filter = { resource: 'x', id: 1, param: 'x', takes: 'one' } as const;
  return expect(
    readFiltered<Record<string, string>>('/a', [
      { ...filter, field: 'employee_id' },
      { ...filter, field: 'project_id' },
    ])
  ).rejects.toThrow('without project_id');
});

it('finds people by the parts of their name when Factorial sends no full name', async () => {
  vi.stubGlobal(
    'fetch',
    standInFetch(
      {
        '/employees/employees': without(people, 'full_name', 'preferred_name').map(person => ({
          ...person,
          first_name: 'Person',
        })),
      },
      []
    )
  );
  const client = await connect(registerEmployeesTool);
  const text = await callText(client, 'factorial_employees', { action: 'search', query: 'Person' });
  expect(text).not.toContain('Error');
  expect(text).toContain('Found 3');
});

it('shows the part of the name of a candidate that is there', async () => {
  vi.stubGlobal(
    'fetch',
    standInFetch({ '/ats/candidates': [{ ...record, first_name: 'Person' }] }, [])
  );
  const text = await callText(await connect(registerAtsTool), 'factorial_ats', {
    action: 'list_candidates',
  });
  expect(text).toContain('"Person"');
  expect(text).not.toContain('undefined');
});

it('shows the full name of a candidate whose first and last names are empty', async () => {
  const names = { first_name: null, last_name: '', full_name: 'Person Seven' };
  vi.stubGlobal('fetch', standInFetch({ '/ats/candidates': [{ ...record, ...names }] }, []));
  const text = await callText(await connect(registerAtsTool), 'factorial_ats', {
    action: 'list_candidates',
  });
  expect(text).toContain('"name":"Person Seven"');
});

it('does not make up a name of a candidate and takes a work area without a date for one in use', async () => {
  vi.stubGlobal(
    'fetch',
    standInFetch({ '/ats/candidates': [record], '/locations/work_areas': [record] }, [])
  );
  const client = await connect(registerAtsTool, registerWorkAreasTool);
  const candidates = await callText(client, 'factorial_ats', { action: 'list_candidates' });
  expect(candidates).toContain(
    'No record of this list has: name, email, created_at, inactive_since.'
  );
  expect(candidates).not.toContain('undefined');
  const areas = await callText(client, 'factorial_work_areas', { action: 'list' });
  expect(areas).toContain('No record of this list has: location_id.');
  expect(areas).toContain('"archived":false');
});
