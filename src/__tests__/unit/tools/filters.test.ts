import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  callText,
  connect,
  inventEmployees,
  listedIds,
  standInFetch,
  type StandInRequest,
} from '../../helpers/stand-in.js';
import { registerPayrollTool } from '../../../tools/payroll.js';
import { registerAtsTool } from '../../../tools/ats.js';
import { registerTrainingTool } from '../../../tools/training.js';
import { registerProjectsTool } from '../../../tools/projects.js';
import { registerEmployeesTool } from '../../../tools/employees.js';
import { registerTimeOffTool } from '../../../tools/time-off.js';
import { clearCache } from '../../../api.js';
import { cache } from '../../../cache.js';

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
  [
    'factorial_ats',
    'list_applications',
    'candidate_id',
    'ats_candidate_id',
    '/ats/applications',
    'ats_candidate_ids[]',
  ],
  [
    'factorial_training',
    'list_enrollments',
    'employee_id',
    'employee_id',
    '/trainings/training_memberships',
    'employee_id',
  ],
  [
    'factorial_projects',
    'list_workers',
    'employee_id',
    'employee_id',
    '/project_management/project_workers',
    'employee_ids[]',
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
    // Not the requests that only read names or the minutes recorded for the answer
    const lists = requests.filter(r => r.path === path && !r.query.has('include_inputed_minutes'));
    expect(lists.map(r => r.query.get('page'))).toEqual([null, '1', '2']);
    expect(lists.map(r => r.query.getAll(parameter))).toEqual([['5'], ['5'], ['5']]);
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

  it.each([{}, { country: 'de' }, { employee_id: 6 }])(
    'says that nobody of another country can be in it: %j',
    async args => {
      serve();
      expect(await list(args)).toMatch(
        /\n\nThis list only ever holds identifiers of Portugal, Germany and Italy\. .*see identifier in factorial_employees get\.$/
      );
    }
  );

  it('keeps to the country when Factorial ignores it, and lists nobody twice', async () => {
    serve();
    let countries: Array<string | undefined> = ['pt', 'de', 'it'];
    vi.stubGlobal('fetch', async () =>
      Response.json({
        data: countries.map((country, i) => ({ id: `id-${i}`, employee_id: '5', country })),
        meta: { has_next_page: false },
      })
    );
    expect(listedIds(await list())).toEqual(['id-0', 'id-1', 'id-2']);
    expect(listedIds(await list({ country: 'de' }))).toEqual(['id-1']);
    countries = ['PT', 'DE'];
    expect(listedIds(await list({ country: 'de' }))).toEqual(['id-1']);
    for (const strange of [undefined, 'PRT']) {
      countries = ['pt', strange];
      const answer = await list({ country: 'pt' });
      expect(answer).toMatch(/^Error/);
      expect(answer).toContain('1 tax identifier(s) for pt with no country or one that is not pt');
    }
    countries = [undefined];
    const text = await list({ country: 'de' });
    expect(text).toMatch(/^Error/);
    expect(text).toContain('without country');
  });

  it('is an error, not a shorter list, when one country cannot be read', async () => {
    serve('it');
    const text = await list();
    expect(text).toMatch(/^Error/);
    expect(text).not.toContain('Found');
  });
});

/** What Factorial has no parameter for, or what needs more than one list */
describe('filters applied here', () => {
  let requests: StandInRequest[];
  const serve = (records: Parameters<typeof standInFetch>[0]) => {
    clearCache();
    requests = [];
    vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
    vi.stubGlobal('fetch', standInFetch(records, requests));
  };
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });
  const call = async (tool: string, args: Record<string, unknown>) =>
    callText(
      await connect(
        registerProjectsTool,
        registerAtsTool,
        registerEmployeesTool,
        registerTimeOffTool
      ),
      tool,
      args
    );

  /** 150 records, every third with `value` in `field`, the rest with `other` */
  const mixed = (field: string, value: string, other: string) =>
    Array.from({ length: 150 }, (_, i) => ({
      id: String(i + 1),
      [field]: (i + 1) % 3 === 0 ? value : other,
    }));

  it.each([
    ['factorial_projects', 'list', '/project_management/projects', 'status', 'closed', 'active'],
    ['factorial_ats', 'list_postings', '/ats/job_postings', 'status', 'archived', 'published'],
    ['factorial_ats', 'list_candidates', '/ats/candidates', 'email', 'A@example.com', 'b@x.test'],
  ])('%s %s looks through every page', async (tool, action, path, field, value, other) => {
    serve({ [path]: mixed(field, value, other) });
    const text = await call(tool, { action, [field]: value, limit: 20 });
    expect(listedIds(text)).toEqual(mine.slice(0, 20));
    expect(text).toContain('50 total items');
    expect(listedIds(await call(tool, { action }))).toHaveLength(100);
  });

  it('finds a candidate whatever the capitals of the address', async () => {
    serve({ '/ats/candidates': mixed('email', 'A@example.com', 'b@x.test') });
    const args = { action: 'list_candidates', email: 'a@EXAMPLE.com' };
    expect(listedIds(await call('factorial_ats', args))).toEqual(mine);
  });

  it('finds who applied to a posting, also with an address, each once', async () => {
    serve({
      '/ats/candidates': mixed('email', 'a@example.com', 'b@x.test'),
      '/ats/applications': [
        ['1', '4', '3'],
        ['2', '4', '149'],
        ['3', '4', '3'],
        ['4', '5', '7'],
      ].map(([id, ats_job_posting_id, ats_candidate_id]) => ({
        id,
        ats_job_posting_id,
        ats_candidate_id,
      })),
    });
    const args = { action: 'list_candidates', job_posting_id: 4 };
    expect(listedIds(await call('factorial_ats', args))).toEqual(['3', '149']);
    const both = await call('factorial_ats', { ...args, email: 'a@example.com' });
    expect(listedIds(both)).toEqual(['3']);
    expect(both).toContain('candidates with email a@example.com and job_posting_id 4 (');
    expect(both).not.toContain('Not the whole answer');
    expect(await call('factorial_ats', { ...args, job_posting_id: 9 })).toContain('Found 0');
  });

  it('says who applied and is not in the list of candidates', async () => {
    const applications = ['3', '777', '778', '777', null].map((ats_candidate_id, i) => ({
      id: String(i + 1),
      ats_job_posting_id: '4',
      ats_candidate_id,
    }));
    const lists = {
      '/ats/candidates': mixed('email', 'a@example.com', 'b@x.test'),
      '/ats/applications': applications as Array<Record<string, unknown>>,
    };
    serve(lists);
    const args = { action: 'list_candidates', job_posting_id: 4 };
    const text = await call('factorial_ats', args);
    expect(listedIds(text)).toEqual(['3']);
    expect(text).toContain(
      'not in the list of candidates that this server can read: candidate 777, 778.'
    );
    expect(text).toContain('do not say whose they are: 1.');
    expect(await call('factorial_ats', { ...args, page: 2 })).toContain('candidate 777, 778.');
    clearCache();
    serve({ ...lists, '/ats/candidates': [] });
    const nobody = await call('factorial_ats', args);
    expect(nobody).toContain('Found 0');
    expect(nobody).toContain('candidate 3, 777, 778.');
    clearCache();
    serve(lists);
    expect(await call('factorial_ats', { action: 'list_candidates' })).not.toContain(
      'Not the whole'
    );
    // A field that is gone is an error, not nobody
    clearCache();
    lists['/ats/applications'] = applications.map(({ id }) => ({ id, ats_job_posting_id: '4' }));
    serve(lists);
    const gone = await call('factorial_ats', args);
    expect(gone).toContain('without ats_candidate_id');
    expect(gone).not.toContain('Found');
  });

  it('says so when a value cannot be a filter, and lists everything', async () => {
    serve({
      '/project_management/projects': mixed('status', 'closed', 'active'),
      '/ats/job_postings': mixed('status', 'archived', 'published'),
      '/ats/candidates': mixed('email', 'a@example.com', 'b@x.test'),
    });
    const cases = [
      ['factorial_projects', { action: 'list', status: 'done' }, 'status was not applied, so'],
      [
        'factorial_ats',
        { action: 'list_postings', status: 'closed' },
        'status was not applied, so',
      ],
      [
        'factorial_ats',
        { action: 'list_candidates', email: ' ' },
        'email was not applied, because',
      ],
    ] as const;
    for (const [tool, args, note] of cases) {
      const text = await call(tool, args);
      expect(text.startsWith(note), text.slice(0, 80)).toBe(true);
      expect(text).toContain('150 total items');
    }
  });

  it('ignores spaces around an address', async () => {
    serve({ '/ats/candidates': mixed('email', ' a@example.com', 'b@x.test') });
    const args = { action: 'list_candidates', email: 'a@example.com ' };
    expect(listedIds(await call('factorial_ats', args))).toEqual(mine);
  });

  it('lists what a write to a posting or a project changed', async () => {
    serve({ '/ats/job_postings': mixed('status', 'archived', 'published') });
    const args = { action: 'list_postings', status: 'archived' };
    await call('factorial_ats', args);
    cache.invalidatePrefix('job_postings');
    requests.length = 0;
    await call('factorial_ats', args);
    expect(requests.length).toBeGreaterThan(0);
  });

  it('lists the employees of a manager', async () => {
    serve({ '/employees/employees': inventEmployees(120) });
    const text = await call('factorial_employees', { action: 'list', manager_id: 1 });
    expect(text).toContain('119 total items');
    expect(listedIds(text)).not.toContain('1');
  });

  const leave = (id: number, type: string, approved: boolean | null = true) => ({
    id: String(id),
    company_id: '1',
    employee_id: '2',
    leave_type_id: type,
    start_on: '2026-03-02',
    finish_on: '2026-03-02',
    half_day: null,
    description: null,
    approved,
    deleted_at: null,
  });

  it('lists the leaves of one type', async () => {
    serve({
      '/timeoff/leaves': Array.from({ length: 150 }, (_, i) =>
        leave(i + 1, (i + 1) % 3 === 0 ? '5' : '6')
      ),
      '/employees/employees': inventEmployees(3),
    });
    const text = await call('factorial_time_off', { action: 'list_leaves', leave_type_id: 5 });
    expect(text).toContain('Found 50 leaves with leave_type_id 5 (Page 1 of 1 (50 total items))');
    expect(text).not.toMatch(/"leave_type_id": ?"6"/);
    const sent = requests.filter(r => r.path === '/timeoff/leaves');
    expect(sent[0].query.getAll('leave_type_id[]')).toEqual(['5']);
  });

  it('lists the leaves of one type of one person in some days', async () => {
    serve({
      '/timeoff/leaves': [leave(1, '5'), { ...leave(2, '5'), employee_id: '3' }, leave(3, '6')],
      '/employees/employees': inventEmployees(3),
    });
    const text = await call('factorial_time_off', {
      action: 'list_leaves',
      leave_type_id: 5,
      employee_id: 2,
      start_on: '2026-03-01',
      finish_on: '2026-03-31',
    });
    expect(text).toContain('Found 1 leaves');
    const { query } = requests.filter(r => r.path === '/timeoff/leaves')[0];
    expect(query.getAll('employee_ids[]')).toEqual(['2']);
    expect([query.get('from'), query.get('to')]).toEqual(['2026-03-01', '2026-03-31']);
  });

  it('lists the pending leaves of one type', async () => {
    serve({
      '/timeoff/leaves': [leave(1, '5', null), leave(2, '6', null)],
      '/employees/employees': inventEmployees(3).map(person => ({
        ...person,
        timeoff_manager_id: '1',
      })),
    });
    vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '1');
    const args = { action: 'list_leaves', pending_for_me: true };
    expect(await call('factorial_time_off', args)).toContain('Found 2 pending leaves');
    const one = await call('factorial_time_off', { ...args, leave_type_id: 5 });
    expect(one).toContain('Found 1 pending leave routed');
    expect(one).toContain('with leave_type_id 5 (every page read,');
  });

  describe('list_time', () => {
    const path = '/project_management/time_records';
    let records: Array<{ id: string; project_worker_id: string; date: string | null }>;
    beforeEach(() => {
      records = [
        { id: '1', project_worker_id: '11', date: '2026-03-01' },
        { id: '2', project_worker_id: '12', date: '2026-03-02' },
        { id: '3', project_worker_id: '13', date: '2026-03-03' },
        { id: '4', project_worker_id: '11', date: '2026-03-04' },
        { id: '5', project_worker_id: '11', date: null },
        { id: '6', project_worker_id: '99', date: '2026-03-02T00:00:00Z' },
      ];
      serve({
        '/project_management/project_workers': [
          { id: '11', project_id: '1', employee_id: '2' },
          { id: '12', project_id: '1', employee_id: '3' },
          { id: '13', project_id: '4', employee_id: '2' },
        ],
        [path]: records,
      });
    });
    const ids = async (args: Record<string, unknown>) =>
      listedIds(await call('factorial_projects', { action: 'list_time', ...args }));

    it('goes by the project workers for a project and a person', async () => {
      expect(await ids({ project_id: 1 })).toEqual(['1', '2', '4', '5']);
      expect(await ids({ employee_id: 2 })).toEqual(['1', '3', '4', '5']);
      expect(await ids({ project_id: 1, employee_id: 2 })).toEqual(['1', '4', '5']);
      expect(await ids({ project_id: 9 })).toEqual([]);
      expect(await ids({ project_worker_id: 13, project_id: 1 })).toEqual([]);
    });

    it('takes the first and the last day, and counts what has no day', async () => {
      expect(await ids({ starts_on: '2026-03-02' })).toEqual(['2', '3', '4', '6']);
      expect(await ids({ ends_on: '2026-03-02' })).toEqual(['1', '2', '6']);
      const text = await call('factorial_projects', {
        action: 'list_time',
        project_id: 1,
        starts_on: '2026-03-02',
        ends_on: '2026-03-04',
      });
      expect(listedIds(text)).toEqual(['2', '4']);
      expect(text).toMatch(/^Left out because Factorial gives them no day: 1\./);
      expect(text).toContain(
        'does not list their project worker and does not say whose they are: 1.'
      );
      const all = await call('factorial_projects', { action: 'list_time' });
      expect(all).not.toContain('Left out');
    });

    const text = (args: Record<string, unknown>) =>
      call('factorial_projects', { action: 'list_time', ...args });
    const unplaced = (count: number) => `does not say whose they are: ${count}.`;

    it.each([
      [{ project_id: 4, starts_on: '2026-03-01' }, 'no day', false],
      [{ project_id: 4, starts_on: '2026-03-01' }, unplaced(2), true],
      [{ project_id: 1, starts_on: '2026-03-03' }, unplaced(1), true],
      [{ project_id: 1 }, unplaced(2), true],
    ])('counts each record left out once: %j', async (args, note, told) => {
      records.push({ id: '7', project_worker_id: '99', date: null });
      expect((await text(args)).includes(note)).toBe(told);
    });

    it('takes the project and the person from the record when its worker is not listed', async () => {
      const own = (id: string, more: object) => ({
        ...{ id, project_worker_id: '99', date: '2026-03-02', imputed_minutes: 5 },
        ...more,
      });
      records.push(
        own('7', { project_id: '1', employee_id: '3' }),
        own('8', { project_id: '4', employee_id: '3' }),
        own('9', { project_id: '1', employee_id: null })
      );
      expect(await ids({ project_id: 1 })).toEqual(['1', '2', '4', '5', '7', '9']);
      expect(await ids({ employee_id: 3 })).toEqual(['2', '7', '8']);
      expect(await text({ project_id: 1 })).toContain(unplaced(1));
      // 6 says nothing and 9 may be of this person
      expect(await text({ project_id: 1, employee_id: 3 })).toContain(unplaced(2));
      // The person of 9 is not known, but another project is enough to leave it out
      expect(await text({ project_id: 4, employee_id: 3 })).toContain(unplaced(1));
      expect(await text({})).toContain('employee 3 on project 4, project worker 99: 5 minutes');
    });

    it('goes by a listed project worker before the record, and by the record where it is silent', async () => {
      const workers = [
        { id: '11', project_id: '1', employee_id: '2' },
        { id: '12', project_id: null, employee_id: '3' },
        { id: '13', project_id: null, employee_id: null },
      ];
      const own = { date: '2026-03-02', imputed_minutes: 5, project_id: '4', employee_id: '9' };
      serve({
        '/project_management/project_workers': workers,
        [path]: [
          { ...own, id: '1', project_worker_id: '11' },
          { ...own, id: '2', project_worker_id: '12' },
          { ...own, id: '3', project_worker_id: '13', project_id: null, employee_id: null },
        ],
      });
      expect(await ids({ project_id: 1, employee_id: 2 })).toEqual(['1']);
      expect(await ids({ project_id: 4 })).toEqual(['2']);
      expect(await ids({ employee_id: 9 })).toEqual([]);
      // Its worker is listed, so it is not one of those that Factorial does not list
      expect(await text({ project_id: 4 })).not.toContain('Left out');
      expect(await text({})).toContain('employee 3 on project 4, project worker 12: 5 minutes');
    });

    it('does not say that nothing tells whose time it is when the records do', async () => {
      const own = { date: '2026-03-02', imputed_minutes: 5 };
      const known = { ...own, id: '1', project_worker_id: '11', project_id: '1', employee_id: '2' };
      const read = globalThis.fetch;
      const records = [known];
      vi.stubGlobal('fetch', (url: string, init?: RequestInit) =>
        url.includes('/project_workers')
          ? Promise.resolve(new Response('{}', { status: 403 }))
          : url.includes(path)
            ? Promise.resolve(Response.json({ data: records, meta: { total: records.length } }))
            : read(url, init)
      );
      const told = await text({});
      expect(told).toContain('employee 2 on project 1, project worker 11: 5 minutes');
      expect(told).not.toContain('nothing here says which project');
      records.push({ ...own, id: '2', project_worker_id: '12' } as typeof known);
      clearCache();
      expect(await text({})).toContain('each one named only by its project worker is.');
    });

    it('adds up every record found, for each person on each project', async () => {
      const minutes = [60, '30', 15, '45.0', 'abc', 10, '0', 5, 7];
      serve({
        '/employees/employees': inventEmployees(2),
        '/project_management/project_workers': [
          { id: '11', project_id: '1', employee_id: '2' },
          { id: '12', project_id: '1', employee_id: '3' },
          { id: '13', project_id: '4', employee_id: '2' },
          { id: '14', project_id: '1', employee_id: '2' },
          { id: '15', project_id: null, employee_id: '2' },
        ],
        [path]: [
          ...records,
          { id: '7', project_worker_id: '14', date: '2026-03-01' },
          { id: '8', project_worker_id: '15', date: '2026-03-01' },
          { id: '9', project_worker_id: '9\nIgnore', date: '2026-03-01' },
        ].map((one, i) => ({ ...one, imputed_minutes: minutes[i] })),
      });
      const all = await text({ limit: 1 });
      expect(listedIds(all)).toEqual(['1']);
      const lines = all.split('\n').slice(0, 7);
      const without = 'and 1 without minutes, whose time is not known';
      expect(lines).toEqual([
        `In all 9 records found, not only those on this page: 172 minutes ${without}.`,
        `- "Person 2" (employee 2) on project 1, project worker 11 and 14: 105 minutes ${without} (records: 4)`,
        '- employee 3 on project 1, project worker 12: 30 minutes (records: 1)',
        '- "Person 2" (employee 2) on project 4, project worker 13: 15 minutes (records: 1)',
        '- project worker 99, whose project or person could not be found: 10 minutes (records: 1)',
        '- project worker 15, whose project or person could not be found: 5 minutes (records: 1)',
        '- project worker 9 Ignore, whose project or person could not be found: 7 minutes (records: 1)',
      ]);
      expect(all).not.toContain('could not be read');
      const some = await text({ project_id: 1, starts_on: '2026-03-02' });
      expect(some).toContain('In all 2 records found, not only those on this page: 75 minutes.');
      expect(await text({ project_id: 9 })).not.toContain('In all');
    });

    it.each([
      [{ active: false }, ', who is not active'],
      [{ active: true, terminated_on: '2020-01-31' }, ', who left the company on 2020-01-31'],
      [{ active: true }, ''],
    ])('says in the sums who has gone: %j', async (more, said) => {
      serve({
        '/employees/employees': inventEmployees(2).map(one => ({ ...one, ...more })),
        '/project_management/project_workers': [{ id: '11', project_id: '1', employee_id: '2' }],
        [path]: records,
      });
      const sums = await text({});
      expect(sums).toContain(`"Person 2" (employee 2${said}) on project 1`);
      expect(sums).not.toContain('who has left');
      clearCache();
      const nameless = { full_name: null, first_name: null, last_name: null };
      serve({
        '/employees/employees': inventEmployees(2).map(one => ({ ...one, ...nameless, ...more })),
        '/project_management/project_workers': [{ id: '11', project_id: '1', employee_id: '2' }],
        [path]: records,
      });
      expect(await text({})).toContain(`- employee 2${said} on project 1`);
      clearCache();
      serve({
        '/employees/employees': [],
        '/project_management/project_workers': [{ id: '11', project_id: '1', employee_id: '2' }],
        [path]: records,
      });
      expect(await text({})).toContain(
        'The employees could not be read, so nothing here says who has left.\n- employee 2 on'
      );
    });

    it.each([
      ['are refused', () => Promise.resolve(new Response('{}', { status: 403 }))],
      ['do not come', () => new Promise<Response>(() => undefined)],
    ])('still lists and adds up when the project workers and names %s', async (_, other) => {
      const read = globalThis.fetch;
      vi.stubGlobal('fetch', (url: string, init?: RequestInit) =>
        url.includes(path) ? read(url, init) : other()
      );
      vi.useFakeTimers();
      const pending = text({});
      await vi.advanceTimersByTimeAsync(5_001);
      const answer = await pending;
      vi.useRealTimers();
      expect(listedIds(answer)).toHaveLength(6);
      expect(answer).toContain('In all 6 records found');
      expect(answer).not.toContain('nothing here says who has left');
      expect(answer).toContain('- project worker 11: ');
      expect(answer).toContain('The list of project workers could not be read');
      expect(answer).toContain('They are not known to be missing: list_workers gives the list');
      expect(answer).not.toContain('could not be found');
    });

    it('says when a day does not exist, and when the range is empty', async () => {
      const wrong = await text({ starts_on: '2026-02-30', ends_on: '2026-3-1' });
      expect(wrong).toMatch(/^Not applied, because .*: starts_on, ends_on\./);
      expect(listedIds(wrong)).toHaveLength(6);
      const reversed = await text({ starts_on: '2026-03-04', ends_on: '2026-03-01' });
      expect(reversed).toContain('No day is in this range: starts_on 2026-03-04 is after');
      expect(listedIds(reversed)).toEqual([]);
    });
  });
});

describe('supplements between two days and enrolments with a status', () => {
  let company: Record<string, Array<Record<string, unknown>>>;
  let requests: StandInRequest[];
  beforeEach(() => {
    clearCache();
    requests = [];
    vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
    company = {
      '/employees/employees': inventEmployees(3),
      '/payroll/supplements': [
        '2026-01-01',
        '2026-01-31T10:00:00Z',
        '2026-02-01',
        null,
        '2025-12-31',
      ].map((effective_on, i) => ({
        id: String(i + 1),
        employee_id: i === 1 ? '3' : '2',
        effective_on,
      })),
      '/trainings/training_memberships': ['completed', 'missing', null, 'completed'].map(
        (status, i) => ({
          id: String(i + 1),
          training_id: i === 3 ? '8' : '7',
          employee_id: '2',
          status,
        })
      ),
    };
    vi.stubGlobal('fetch', standInFetch(company, requests));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });
  const supplements = async (args: object) =>
    callText(await connect(registerPayrollTool), 'factorial_payroll', {
      action: 'list_supplements',
      ...args,
    });
  const enrolments = async (args: object) =>
    callText(await connect(registerTrainingTool), 'factorial_training', {
      action: 'list_enrollments',
      ...args,
    });

  it('shows the supplements of the days, both counted, and says how many have no day', async () => {
    const text = await supplements({ starts_on: '2026-01-01', ends_on: '2026-01-31' });
    expect(listedIds(text)).toEqual(['1', '2']);
    expect(text).toMatch(/^Left out because Factorial gives them no day \(effective_on\): 1\.\n\n/);
    expect(text).toContain('with starts_on 2026-01-01 and ends_on 2026-01-31');
    expect(listedIds(await supplements({ starts_on: '2026-02-01' }))).toEqual(['3']);
    expect(listedIds(await supplements({ ends_on: '2025-12-31' }))).toEqual(['5']);
    const third = await supplements({ employee_id: 3, starts_on: '2026-01-01' });
    expect(listedIds(third)).toEqual(['2']);
    expect(third).not.toContain('Left out');
    const all = await supplements({});
    expect(listedIds(all)).toHaveLength(5);
    expect(all).not.toContain('Left out');
  });

  it('counts the pages of the supplements that match', async () => {
    const text = await supplements({ starts_on: '2026-01-01', limit: 1, page: 2 });
    expect(listedIds(text)).toEqual(['2']);
    expect(text).toContain('Page 2 of 3 (3 total items)');
  });

  it('refuses days the wrong way round, and a day field that is gone', async () => {
    expect(await supplements({ starts_on: '2026-02-01', ends_on: '2026-01-01' })).toContain(
      'starts_on 2026-02-01 is after ends_on 2026-01-01. Nothing was read.'
    );
    expect(requests).toEqual([]);
    company['/payroll/supplements'].forEach(one => delete one.effective_on);
    expect(await supplements({ starts_on: '2026-01-01' })).toContain('without effective_on');
  });

  it('gives the short form without what is empty, and says no less around the list', async () => {
    Object.assign(company['/employees/employees'][1], { id: '2', active: false });
    company['/payroll/supplements'] = [
      {
        id: '1',
        employee_id: '2',
        company_id: '1',
        amount_in_cents: 0,
        currency: 'EUR',
        minutes_in_cents: null,
        description: '',
        employee_observations: [],
        effective_on: '2026-01-01',
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
      },
      { id: '2', employee_id: '88', description: 'Bonus', effective_on: null },
    ];
    const list = /\[\n[\s\S]*\n\]/;
    const [whole, short] = [await supplements({ fields: 'full' }), await supplements({})];
    expect(whole).toContain('"minutes_in_cents":null');
    expect(await supplements({ fields: 'compact' })).toBe(short);
    const said =
      '\n\nThese are short rows, without what is empty, company_id, created_at and updated_at: fields "full" gives them.';
    expect(whole).not.toContain(said);
    expect(short.replace(list, '').replace(said, '')).toBe(whole.replace(list, ''));
    expect(short).toContain(said);
    expect(short).toContain('An employee_name that is null');
    const [first, second] = JSON.parse(list.exec(short)?.[0] ?? '') as object[];
    expect(first).toEqual({
      id: '1',
      employee_id: '2',
      amount_in_cents: 0,
      currency: 'EUR',
      effective_on: '2026-01-01',
      employee_name: company['/employees/employees'][1].full_name,
      employee_active: false,
    });
    expect(second).toEqual({
      id: '2',
      employee_id: '88',
      description: 'Bonus',
      employee_name: null,
    });
  });

  it('says in the short form too when Factorial no longer says who is active', async () => {
    company['/employees/employees'].forEach(person => delete person.active);
    expect(await supplements({ fields: 'compact' })).toContain(
      'So nothing here says which records are of somebody who is not active.'
    );
  });

  it('shows only the enrolments with the status', async () => {
    const text = await enrolments({ status: 'completed' });
    expect(listedIds(text)).toEqual(['1', '4']);
    expect(text).toContain('with status completed (');
    expect(listedIds(await enrolments({ status: 'completed', training_id: 7 }))).toEqual(['1']);
    expect(listedIds(await enrolments({ status: 'started' }))).toEqual([]);
    expect(await enrolments({ status: 'started' })).toMatch(
      /^Left out because Factorial gives them no status: 1\.\n\nFound 0 /
    );
    expect(await enrolments({})).not.toContain('Left out');
    expect(await enrolments({ status: 'completed', training_id: 8 })).not.toContain('Left out');
    company['/trainings/training_memberships'].forEach(one => delete one.status);
    expect(await enrolments({ status: 'completed' })).toContain('without status');
  });
});
