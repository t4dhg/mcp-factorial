import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  callText,
  connect,
  listedIds,
  standInFetch,
  type StandInRequest,
} from '../../helpers/stand-in.js';
import { registerPayrollTool } from '../../../tools/payroll.js';
import { registerAtsTool } from '../../../tools/ats.js';
import { registerTrainingTool } from '../../../tools/training.js';
import { registerProjectsTool } from '../../../tools/projects.js';
import { clearCache } from '../../../api.js';

/**
 * 150 records: every third belongs to 5, the rest to 6. The stand-in ignores
 * every filter, as Factorial does with a name it does not know, so a list that
 * relied on the request alone would answer with the records of both.
 */
const records = (field: string) =>
  Array.from({ length: 150 }, (_, i) => ({
    id: String(i + 1),
    [field]: (i + 1) % 3 === 0 ? '5' : '6',
    country: 'pt',
  }));
const mine = Array.from({ length: 50 }, (_, i) => String((i + 1) * 3));

const lists = [
  [
    'factorial_payroll',
    'list_supplements',
    'employee_id',
    'employee_id',
    '/payroll/supplements',
    'employee_ids[]',
  ],
  [
    'factorial_payroll',
    'list_tax_ids',
    'employee_id',
    'employee_id',
    '/payroll_employees/identifiers',
    'employees_ids[]',
  ],
  [
    'factorial_payroll',
    'list_family',
    'employee_id',
    'employee_id',
    '/payroll/family_situations',
    'employee_ids[]',
  ],
  [
    'factorial_ats',
    'list_applications',
    'job_posting_id',
    'ats_job_posting_id',
    '/ats/applications',
    'ats_job_posting_id',
  ],
  [
    'factorial_training',
    'list_sessions',
    'training_id',
    'training_id',
    '/trainings/sessions',
    'training_ids[]',
  ],
  [
    'factorial_training',
    'list_enrollments',
    'training_id',
    'training_id',
    '/trainings/training_memberships',
    'training_id',
  ],
  [
    'factorial_projects',
    'list_tasks',
    'project_id',
    'project_id',
    '/project_management/project_tasks',
    'project_ids[]',
  ],
  [
    'factorial_projects',
    'list_workers',
    'project_id',
    'project_id',
    '/project_management/project_workers',
    'project_ids[]',
  ],
  [
    'factorial_projects',
    'list_time',
    'project_worker_id',
    'project_worker_id',
    '/project_management/time_records',
    'project_worker_ids[]',
  ],
] as const;

describe.each(lists)('%s %s', (tool, action, argument, field, path, parameter) => {
  let requests: StandInRequest[];

  beforeEach(() => {
    clearCache();
    requests = [];
    vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
    vi.stubGlobal('fetch', standInFetch({ [path]: records(field) }, requests));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  const call = async (args: Record<string, unknown>) =>
    callText(
      await connect(
        registerPayrollTool,
        registerAtsTool,
        registerTrainingTool,
        registerProjectsTool
      ),
      tool,
      { action, ...(action === 'list_tax_ids' ? { country: 'pt' } : {}), ...args }
    );

  it('returns only the records asked for, even when Factorial ignores the filter', async () => {
    expect(listedIds(await call({ [argument]: 5 }))).toEqual(mine);
  });

  it('sends the filter under the name Factorial documents', async () => {
    await call({ [argument]: 5 });
    expect(requests.map(r => r.query.get('page'))).toEqual([null, '1', '2']);
    expect(requests.map(r => r.query.getAll(parameter))).toEqual([['5'], ['5'], ['5']]);
  });

  it('says how many there are when it returns a part of them', async () => {
    const text = await call({ [argument]: 5, limit: 20 });
    expect(listedIds(text)).toEqual(mine.slice(0, 20));
    expect(text).toContain('Page 1 of 3 (50 total items) - More pages available');
  });

  it('refuses an id of 0 instead of answering with everything', async () => {
    expect(await call({ [argument]: 0 })).toMatch(/Invalid .* ID/);
    expect(requests).toEqual([]);
  });

  it('still lists everything without a filter', async () => {
    expect(listedIds(await call({}))).toHaveLength(100);
    expect(requests[0].query.has(parameter)).toBe(false);
  });
});

describe('factorial_payroll list_tax_ids without a country', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  /** Factorial refuses the list without a country; `failing` answers 500 */
  const serve = (failing?: string) => {
    vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
    vi.stubEnv('FACTORIAL_MAX_RETRIES', '1');
    vi.stubGlobal('fetch', (input: string) => {
      const country = new URL(input).searchParams.get('country');
      if (country === null || country === failing) {
        return Promise.resolve(Response.json({ errors: ['refused'] }, { status: 500 }));
      }
      return Promise.resolve(
        Response.json({
          data: [{ id: country, employee_id: '5', country, tax_id: `test-${country}` }],
          meta: { has_next_page: false },
        })
      );
    });
  };
  const list = async (args = {}) =>
    callText(await connect(registerPayrollTool), 'factorial_payroll', {
      action: 'list_tax_ids',
      ...args,
    });

  it('reads the three countries Factorial has', async () => {
    serve();
    expect(listedIds(await list())).toEqual(['pt', 'de', 'it']);
    expect(listedIds(await list({ country: 'de' }))).toEqual(['de']);
  });

  it('is an error, not a shorter list, when one country cannot be read', async () => {
    serve('it');
    const text = await list();
    expect(text).toMatch(/^Error/);
    expect(text).not.toContain('Found');
  });
});
