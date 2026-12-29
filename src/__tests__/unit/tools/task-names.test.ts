import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearCache } from '../../../api/index.js';
import { registerProjectsTool } from '../../../tools/projects.js';
import { callText, connect, standInFetch, type StandInRequest } from '../../helpers/stand-in.js';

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
