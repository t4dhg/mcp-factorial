import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearCache } from '../../../api/index.js';
import { registerProjectsTool } from '../../../tools/projects.js';
import {
  callText,
  connect,
  inventEmployees,
  standInFetch,
  type StandInRequest,
} from '../../helpers/stand-in.js';

const TASKS = '/tasks/tasks';
const projectTask = (id: string, task_id: string | null) => ({
  id,
  project_id: '3',
  subproject_id: null,
  task_id,
  follow_up: false,
});

describe('the name of a task of a project', () => {
  let company: Record<string, Array<Record<string, unknown> & { id: string }>>;
  let requests: StandInRequest[];

  beforeEach(() => {
    vi.stubEnv('FACTORIAL_API_KEY', 'test-key');
    vi.stubEnv('FACTORIAL_MAX_RETRIES', '1');
    clearCache();
    requests = [];
    company = {
      '/project_management/projects': [{ id: '3', name: 'Bridge' }],
      '/project_management/project_tasks': [
        projectTask('7', '21'),
        projectTask('8', '20'),
        projectTask('9', '99'),
        projectTask('10', null),
        projectTask('11', '21'),
      ],
      // The ID of a project task is the ID of another task
      [TASKS]: [
        { id: '7', name: 'Not of this project' },
        { id: '20', name: 'Paint' },
        { id: '21', name: 'Dig' },
      ],
    };
    vi.stubGlobal('fetch', standInFetch(company, requests));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  const projects = async (args: Record<string, unknown>) =>
    callText(await connect(registerProjectsTool), 'factorial_projects', args);
  const names = (text: string) =>
    (JSON.parse(/\[\n[\s\S]*?\n\]/.exec(text)?.[0] ?? '[]') as Array<Record<string, unknown>>).map(
      row => [row.id, row.name]
    );
  const asked = () => requests.filter(({ path }) => path.endsWith(TASKS));

  it('is on each row, from one read of only the tasks on the page', async () => {
    expect(names(await projects({ action: 'list_tasks' }))).toEqual([
      ['7', 'Dig'],
      ['8', 'Paint'],
      ['9', null],
      ['10', null],
      ['11', 'Dig'],
    ]);
    expect(asked().map(({ query }) => query.getAll('ids[]'))).toEqual([['21', '20', '99']]);
  });

  const assigned = (text: string) =>
    (JSON.parse(/\[\n[\s\S]*?\n\]/.exec(text)?.[0] ?? '[]') as Array<Record<string, unknown>>)
      .slice(0, 3)
      .map(row => [row.due_on, row.assignees]);

  it('comes with the day it is due and who it is assigned to, by the access and not the employee ID', async () => {
    const [ann, bob, cy] = inventEmployees(3);
    company['/employees/employees'] = [
      { ...ann, id: '1', access_id: '51', full_name: 'Ann Example', terminated_on: '2020-01-31' },
      { ...bob, id: '51', access_id: '52', full_name: 'Bob Example', active: false },
      { ...cy, id: '9', access_id: null, full_name: 'Cy Example' },
    ];
    company[TASKS] = [
      { id: '21', name: 'Dig', due_on: '2026-03-01', assignee_ids: ['51', '9'] },
      { id: '20', name: 'Paint', due_on: '', assignee_ids: ['52'] },
    ];
    const text = await projects({ action: 'list_tasks' });
    expect(assigned(text)).toEqual([
      [
        '2026-03-01',
        [
          { employee_id: '1', name: 'Ann Example', has_left: true },
          { access_id: '9', name: null },
        ],
      ],
      [null, [{ employee_id: '51', name: 'Bob Example', active: false }]],
      [null, null],
    ]);
    expect(text).toContain('That ID is not an employee ID.');
  });

  it('says nothing of an unknown assignee when each one is known or there is none', async () => {
    company['/employees/employees'] = [{ ...inventEmployees(1)[0], id: '1', access_id: '51' }];
    company[TASKS] = [
      { id: '21', name: 'Dig', due_on: null, assignee_ids: ['51'] },
      { id: '20', name: 'Paint', due_on: null, assignee_ids: [] },
    ];
    const text = await projects({ action: 'list_tasks' });
    expect(assigned(text)[1]).toEqual([null, []]);
    expect(text).not.toContain('access_id');
    // One employee that can be read is enough to miss another one
    company['/employees/employees'] = company['/employees/employees'].slice(0, 1);
    company[TASKS][0].assignee_ids = ['999'];
    clearCache();
    expect(await projects({ action: 'list_tasks' })).toContain('could not be found among the emp');
  });

  it('gives the tasks when nobody can be read', async () => {
    company[TASKS] = [{ id: '21', name: 'Dig', due_on: null, assignee_ids: ['51'] }];
    const text = await projects({ action: 'list_tasks' });
    expect(assigned(text)[0]).toEqual([null, [{ access_id: '51', name: null }]]);
    expect(text).toContain(
      'The employees could not be read, so an assignee is given by the access_id'
    );
    expect(text).not.toContain('could not be found among');
  });

  it('says of how many tasks nothing could be read', async () => {
    company['/project_management/project_tasks'].splice(3, 1);
    const said = 'of these tasks could not be read, so their name, status, due_on and assignees';
    expect(await projects({ action: 'list_tasks' })).toContain(`holds about 1 ${said}`);
    company[TASKS].push({ id: '99', name: '' });
    clearCache();
    expect(await projects({ action: 'list_tasks' })).not.toContain(said);
    company[TASKS] = [];
    clearCache();
    expect(await projects({ action: 'list_tasks' })).toContain(`holds about 4 ${said}`);
  });

  it('comes with the status, which is null when it is not known', async () => {
    company[TASKS] = [
      { id: '21', name: 'Dig', status: 'done' },
      { id: '20', name: 'Paint', status: 'todo' },
      { id: '99', name: '', status: 'elsewhere' },
    ];
    const text = await projects({ action: 'list_tasks' });
    const rows = JSON.parse(/\[\n[\s\S]*?\n\]/.exec(text)?.[0] ?? '[]') as Array<{
      status: unknown;
    }>;
    expect(rows.map(row => row.status)).toEqual(['done', 'todo', 'elsewhere', null, 'done']);
    expect(text).toContain('in progress or discarded may have the status todo or done here');
    const question = await projects({ action: 'delete_task', id: 7 });
    expect(question).toContain('"Dig", project "Bridge" (ID 3), shown as done.');
    company[TASKS] = [{ id: '21', name: 'Dig', status: 1 }];
    const unknown = await projects({ action: 'list_tasks' });
    expect(unknown).not.toMatch(/"status":[^n]|in progress/);
  });

  it('is not asked for when no task is listed', async () => {
    company['/project_management/project_tasks'] = [];
    expect(await projects({ action: 'list_tasks' })).toContain('Found 0 tasks');
    expect(asked()).toEqual([]);
  });

  it.each<[string, unknown]>([
    ['a number', 5],
    ['nothing', undefined],
    ['empty', ''],
  ])('is left out when it is %s, and the row is not', async (_, name) => {
    company[TASKS] = [
      { id: '21', name },
      { id: '20', name: 'Paint' },
    ];
    const rows = names(await projects({ action: 'list_tasks' }));
    expect(rows.slice(0, 2)).toEqual([
      ['7', null],
      ['8', 'Paint'],
    ]);
  });

  it('is found when the answer has a null among the tasks, or an ID as a number', async () => {
    const holds = [null, { id: 21, name: 'Dig' }, { id: '20', name: 'Paint' }];
    const standIn = globalThis.fetch;
    vi.stubGlobal('fetch', async (address: string, init?: RequestInit) =>
      String(address).includes(TASKS)
        ? new Response(JSON.stringify({ data: holds, meta: {} }), { status: 200 })
        : standIn(address, init)
    );
    expect(names(await projects({ action: 'list_tasks' })).slice(0, 2)).toEqual([
      ['7', 'Dig'],
      ['8', 'Paint'],
    ]);
    expect(await projects({ action: 'delete_task', id: 7 })).toContain('"Dig", project "Bridge"');
  });

  it('is read from one page, also when Factorial answers with every task', async () => {
    const standIn = globalThis.fetch;
    let pages = 0;
    vi.stubGlobal('fetch', async (address: string, init?: RequestInit) => {
      if (!String(address).includes(TASKS)) return standIn(address, init);
      pages += 1;
      const data = [{ id: '21', name: 'Dig' }];
      return new Response(JSON.stringify({ data, meta: { has_next_page: true } }), { status: 200 });
    });
    expect(names(await projects({ action: 'list_tasks' }))[0]).toEqual(['7', 'Dig']);
    expect(pages).toBe(1);
  });

  it('is left out when the tasks cannot be read, and the question still comes', async () => {
    delete company[TASKS];
    expect(names(await projects({ action: 'list_tasks' }))).toHaveLength(5);
    const question = await projects({ action: 'delete_task', id: 7 });
    expect(question).toContain('Task 7: name not read, project "Bridge" (ID 3).');
    expect(question).toContain('confirm: true');
  });

  it('is waited for five seconds at most', async () => {
    const standIn = globalThis.fetch;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.stubGlobal('fetch', async (address: string, init?: RequestInit) =>
      String(address).includes(TASKS)
        ? new Promise<Response>(() => undefined)
        : standIn(address, init)
    );
    let text = '';
    const call = projects({ action: 'list_tasks' }).then(answer => (text = answer));
    await vi.advanceTimersByTimeAsync(4_900);
    expect(text).toBe('');
    await vi.advanceTimersByTimeAsync(200);
    await call;
    expect(names(text)).toHaveLength(5);
  });
});
