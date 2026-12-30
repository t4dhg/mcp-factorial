import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { callText, connect, standInFetch } from '../../helpers/stand-in.js';
import { clearCache } from '../../../api.js';
import { registerAtsTool } from '../../../tools/ats.js';
import { registerEmployeesTool } from '../../../tools/employees.js';
import { registerProjectsTool } from '../../../tools/projects.js';
import { registerTrainingTool } from '../../../tools/training.js';
import { registerTimeOffTool } from '../../../tools/time-off.js';
import { registerWorkAreasTool } from '../../../tools/work-areas.js';

type Register = Parameters<typeof connect>[0];

/** Every list that is narrowed to another record, and what that record is called */
const lists: Array<[string, Register, string, string, string, string]> = [
  ['factorial_projects', registerProjectsTool, 'list_tasks', 'project_id', 'project', 'projects'],
  ['factorial_projects', registerProjectsTool, 'list_workers', 'project_id', 'project', 'projects'],
  ['factorial_projects', registerProjectsTool, 'list_time', 'project_id', 'project', 'projects'],
  [
    'factorial_projects',
    registerProjectsTool,
    'list_time',
    'project_worker_id',
    'project worker',
    'project_workers',
  ],
  [
    'factorial_training',
    registerTrainingTool,
    'list_sessions',
    'training_id',
    'training',
    'trainings',
  ],
  [
    'factorial_training',
    registerTrainingTool,
    'list_enrollments',
    'training_id',
    'training',
    'trainings',
  ],
  [
    'factorial_ats',
    registerAtsTool,
    'list_candidates',
    'job_posting_id',
    'job posting',
    'job_postings',
  ],
  [
    'factorial_ats',
    registerAtsTool,
    'list_applications',
    'job_posting_id',
    'job posting',
    'job_postings',
  ],
  [
    'factorial_ats',
    registerAtsTool,
    'list_applications',
    'candidate_id',
    'candidate',
    'candidates',
  ],
  ['factorial_work_areas', registerWorkAreasTool, 'list', 'location_id', 'location', 'locations'],
  ['factorial_employees', registerEmployeesTool, 'list', 'location_id', 'location', 'locations'],
  ['factorial_employees', registerEmployeesTool, 'search', 'location_id', 'location', 'locations'],
  [
    'factorial_time_off',
    registerTimeOffTool,
    'list_leaves',
    'leave_type_id',
    'leave type',
    'leave-types',
  ],
];

describe('an empty list narrowed to a record', () => {
  let refused: string | undefined;
  let silent: string | undefined;
  let held: object[];
  /** The answer to a read of the record alone */
  let alone: number;

  beforeEach(() => {
    clearCache();
    refused = silent = undefined;
    held = [];
    alone = 404;
    vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
    vi.stubEnv('FACTORIAL_MAX_RETRIES', '1');
    const known = [
      {
        id: '7',
        name: 'Seven',
        title: 'Seven',
        status: 'active',
        project_id: '7',
        employee_id: '2',
        access_id: '70',
        full_name: 'Seven Ate',
        first_name: 'Seven',
        last_name: 'Ate',
        email: 'seven@example.com',
        location_id: '3',
        manager_id: null,
        timeoff_manager_id: '7',
        active: true,
      },
    ];
    const answer = standInFetch({}, []);
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      const path = new URL(input).pathname;
      const last = path.split('/').pop()!;
      if (/^\d+$/.test(last))
        return Response.json(alone === 200 ? { id: last } : {}, { status: alone });
      if (last === silent) return new Promise<Response>(() => {});
      if (last === refused) return Response.json({}, { status: 403 });
      const all = [
        'leave-types',
        'employees',
        'projects',
        'project_workers',
        'trainings',
        'job_postings',
        'candidates',
        'locations',
      ];
      if (all.includes(last)) return Response.json({ data: known, meta: { has_next_page: false } });
      return /\/\w+\/\w+$/.test(path)
        ? Response.json({ data: held, meta: { has_next_page: false } })
        : answer(input, init);
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it.each(lists)('%#: %s says it of an unknown one only', async (...row) => {
    const [name, register, action, field, kind, path] = row;
    const ask = async (id?: number) => {
      clearCache();
      return callText(await connect(register), name, {
        action,
        ...(action === 'search' && { query: 'Nobody' }),
        ...(id !== undefined && { [field]: id }),
      });
    };
    const said = `There is no ${kind} with the ID 999, so check it.`;
    expect(await ask(999)).toContain(said);
    // These answer 400 when there is none; for the others it has another cause
    alone = 400;
    if (['location', 'candidate', 'leave type'].includes(kind)) {
      expect(await ask(999)).toContain(said);
    } else expect(await ask(999)).not.toContain('There is no');
    // A list can leave a record out that is there, such as an archived one
    alone = 200;
    expect(await ask(999)).not.toContain('There is no');
    alone = 404;
    expect(await ask(7)).not.toContain('There is no');
    expect(await ask()).not.toContain('There is no');
    // Nor does an answer that it is not allowed
    alone = 403;
    expect(await ask(999)).not.toContain('There is no');
    alone = 404;
    // What cannot be read says nothing of the ID
    refused = path;
    expect(await ask(999)).not.toContain('There is no');
  });

  it('names each of two, and nobody for a number that was rounded', async () => {
    const ask = async (args: object) =>
      callText(await connect(registerAtsTool), 'factorial_ats', {
        action: 'list_applications',
        ...args,
      });
    expect(await ask({ job_posting_id: 999, candidate_id: 999 })).toContain(
      'There is no job posting with the ID 999, so check it. There is no candidate with the ID 999, so check it.'
    );
    const areas = await callText(await connect(registerWorkAreasTool), 'factorial_work_areas', {
      action: 'list',
      location_id: 12345678901234567890,
    });
    expect(areas).not.toContain('There is no');
  });

  it('says it of a leave type also among the leaves that wait for the caller', async () => {
    vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '7');
    const text = await callText(await connect(registerTimeOffTool), 'factorial_time_off', {
      action: 'list_leaves',
      pending_for_me: true,
      leave_type_id: 999,
    });
    expect(text).toContain('Found 0 pending leaves routed to you');
    expect(text).toContain('There is no leave type with the ID 999, so check it.');
  });

  it('names an unknown person beside it', async () => {
    const text = await callText(await connect(registerTrainingTool), 'factorial_training', {
      action: 'list_enrollments',
      training_id: 999,
      employee_id: 999,
    });
    expect(text).toContain('Not in the list of employees, so check the ID: 999.');
    expect(text).toContain('There is no training with the ID 999, so check it.');
  });

  it('says nothing of the ID when the list has something', async () => {
    held = [{ id: '1', training_id: '999', name: 'Autumn' }];
    const text = await callText(await connect(registerTrainingTool), 'factorial_training', {
      action: 'list_sessions',
      training_id: 999,
    });
    expect(text).toContain('Found 1 sessions');
    expect(text).not.toContain('There is no');
  });

  it('does not wait for a list that does not come', async () => {
    silent = 'locations';
    vi.useFakeTimers();
    const asking = callText(await connect(registerWorkAreasTool), 'factorial_work_areas', {
      action: 'list',
      location_id: 999,
    });
    await vi.advanceTimersByTimeAsync(5_100);
    vi.useRealTimers();
    const text = await asking;
    expect(text).toContain('Found 0 work areas');
    expect(text).not.toContain('There is no');
  });
});
