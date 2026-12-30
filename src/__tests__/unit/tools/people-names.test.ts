/** The name of the person beside each employee ID of a list */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearCache } from '../../../api.js';
import { registerPayrollTool } from '../../../tools/payroll.js';
import { registerProjectsTool } from '../../../tools/projects.js';
import { registerTrainingTool } from '../../../tools/training.js';
import {
  callText,
  connect,
  inventEmployees,
  standInFetch,
  type StandInRequest,
} from '../../helpers/stand-in.js';

const PEOPLE = '/employees/employees';
const LISTS = [
  [
    'factorial_projects',
    'list_workers',
    '/project_management/project_workers',
    { project_id: '3' },
  ],
  [
    'factorial_training',
    'list_enrollments',
    '/trainings/training_memberships',
    { training_id: '3' },
  ],
  ['factorial_payroll', 'list_supplements', '/payroll/supplements', {}],
  ['factorial_payroll', 'list_tax_ids', '/payroll_employees/identifiers', { country: 'pt' }],
  ['factorial_payroll', 'list_family', '/payroll/family_situations', {}],
] as const;
const REGISTER = {
  factorial_projects: registerProjectsTool,
  factorial_training: registerTrainingTool,
  factorial_payroll: registerPayrollTool,
};

describe.each(LISTS)('%s %s', (tool, action, path, fields) => {
  let records: Record<string, Array<{ id: string } & Record<string, unknown>>>;
  let requests: StandInRequest[];

  beforeEach(() => {
    vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
    vi.stubEnv('FACTORIAL_MAX_RETRIES', '1');
    clearCache();
    requests = [];
    const [ann, bob] = inventEmployees(2);
    records = {
      [PEOPLE]: [
        { ...ann, id: '1', full_name: 'Ann Example', active: true },
        { ...bob, id: '2', full_name: 'Bob\nExample', active: false },
      ],
      [path]: ['1', '2', '9'].map(id => ({ id: `4${id}`, employee_id: id, ...fields })),
    };
    vi.stubGlobal('fetch', standInFetch(records, requests));
  });

  const list = async () =>
    callText(await connect(REGISTER[tool]), tool, {
      action,
      ...('country' in fields && { country: 'pt' }),
    });
  const rows = (text: string) =>
    JSON.parse(/\[\n[\s\S]*?\n\]/.exec(text)?.[0] ?? '[]') as Array<Record<string, unknown>>;

  it('names each person, and marks one who is not active', async () => {
    const text = await list();
    expect(rows(text).map(r => [r.employee_id, r.employee_name, r.employee_active])).toEqual([
      ['1', 'Ann Example', undefined],
      ['2', 'Bob Example', false],
      ['9', null, undefined],
    ]);
    expect(text).toContain('An employee_name that is null beside an ID could not be read');
  });

  it('marks one who has left though called active', async () => {
    records[PEOPLE].forEach(person => Object.assign(person, { terminated_on: '2020-01-31' }));
    expect(rows(await list()).map(r => r.employee_has_left)).toEqual([true, undefined, undefined]);
    records[PEOPLE].forEach(person => Object.assign(person, { terminated_on: '2099-01-31' }));
    clearCache();
    expect(await list()).not.toContain('employee_has_left');
  });

  it('has nothing to say when each one is named', async () => {
    records[path].pop();
    const text = await list();
    expect(rows(text)).toHaveLength(2);
    expect(text).not.toMatch(/employee_name that is null|No record of this list has/);
  });

  it('gives the list when nobody can be read', async () => {
    delete records[PEOPLE];
    const text = await list();
    expect(rows(text).map(r => [r.employee_id, r.employee_name])).toEqual([
      ['1', null],
      ['2', null],
      ['9', null],
    ]);
    expect(text).toContain('the ID is right');
  });

  it('says when no answer tells who is active', async () => {
    records[PEOPLE].forEach(person => delete person.active);
    expect(await list()).toContain('of somebody who is not active');
  });

  it('reads no people for an empty list', async () => {
    records[path] = [];
    await list();
    expect(requests.filter(r => r.path === PEOPLE)).toEqual([]);
  });
});
