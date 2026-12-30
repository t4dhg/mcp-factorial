/**
 * Factorial calculates the minutes of a project only when a list asks for them,
 * and answers 0 otherwise. That 0 must never be read as "nobody worked on it".
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearCache } from '../../../api.js';
import { registerProjectsTool } from '../../../tools/projects.js';
import { clearShown } from '../../../tools/questions.js';
import {
  callText,
  connect,
  inventEmployees,
  standInFetch,
  type StandInRequest,
} from '../../helpers/stand-in.js';

const PROJECTS = '/project_management/projects';
const WORKERS = '/project_management/project_workers';
/** Above 2^53: as a number it is the ID of its neighbour */
const BIG = '9007199254740993';
const MINUTES: Record<string, number> = { [PROJECTS]: 90, [WORKERS]: 30 };

let requests: StandInRequest[];
/** What Factorial answers to a write */
let written: Record<string, unknown>;
/** What the list answers when it is asked for the minutes */
let list: (path: string) => Response | Promise<Response> | undefined;

beforeEach(() => {
  clearCache();
  clearShown();
  requests = [];
  list = () => undefined;
  vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
  const costs = { labor_cost_cents: 0, spending_cost_cents: 0, fixed_cost_cents: 0 };
  const read = standInFetch(
    {
      '/employees/employees': inventEmployees(3),
      [PROJECTS]: [
        { id: '5', name: 'Quay', status: 'active', inputed_minutes: 45 },
        { id: '6', name: 'Tower', status: 'active', inputed_minutes: 0, ...costs },
        { id: '7', name: 'Bridge', status: 'active', inputed_minutes: 0, ...costs },
      ],
      [WORKERS]: [
        { id: '5', project_id: '4', employee_id: '1', inputed_minutes: 45 },
        { id: '7', project_id: '7', employee_id: '3', inputed_minutes: 0, ...costs },
        { id: '8', project_id: '7', employee_id: '2', inputed_minutes: 0, ...costs },
        { id: BIG, project_id: '6', employee_id: '1', inputed_minutes: 0, ...costs },
      ],
    },
    requests
  );
  vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
    const answer = await read(input as string, init);
    if (init?.method && init.method !== 'GET') return Response.json(written);
    const { pathname, searchParams: query } = new URL(input);
    const path = pathname.replace(/^.*\/resources/, '');
    if (query.get('include_inputed_minutes') !== 'true') return answer;
    const other = list(path);
    if (other) return other;
    const body = (await answer.json()) as { data: Array<{ id: string }> };
    const data = body.data.map(record => ({
      ...record,
      inputed_minutes: record.id === '7' ? MINUTES[path] : 5,
    }));
    return Response.json({ ...body, data });
  });
});

const ask = async (args: Record<string, unknown>) =>
  callText(await connect(registerProjectsTool), 'factorial_projects', args);

describe('the minutes recorded on a project', () => {
  it('are asked for when the project is read', async () => {
    const text = await ask({ action: 'get', id: 7 });
    expect(text).toContain('"inputed_minutes": 90');
    expect(text).not.toContain('could not be read');
    const asked = requests.find(({ path }) => path === PROJECTS)!;
    expect(asked.query.getAll('ids[]')).toEqual(['7']);
  });

  it('stay 0 when Factorial calculated 0', async () => {
    list = () => Response.json({ data: [{ id: '7', inputed_minutes: 0 }] });
    const text = await ask({ action: 'get', id: 7 });
    expect(text).toContain('"inputed_minutes": 0');
    expect(text).not.toContain('could not be read');
  });

  it.each([
    ['an error', () => Response.json({ errors: ['no'] }, { status: 403 })],
    ['another project', () => Response.json({ data: [{ id: '6', inputed_minutes: 5 }] })],
    ['no minutes', () => Response.json({ data: [{ id: '7' }] })],
  ])('are not known when the list answers %s', async (_what, answer) => {
    list = answer;
    const text = await ask({ action: 'get', id: 7 });
    expect(text).toContain('"name": "Bridge"');
    expect(text).toContain('"inputed_minutes": null');
    expect(text).toContain('the minutes recorded could not be read: use list_time');
  });

  it('do not keep the project from being shown when they do not come', async () => {
    vi.useFakeTimers();
    try {
      list = () => new Promise<Response>(() => undefined);
      const reading = ask({ action: 'get', id: 7 });
      await vi.advanceTimersByTimeAsync(6_000);
      expect(await reading).toContain('"name": "Bridge"');
    } finally {
      vi.useRealTimers();
    }
  });

  it('are kept when Factorial writes them as text', async () => {
    list = () => Response.json({ data: [{ id: '7', inputed_minutes: '90' }] });
    expect(await ask({ action: 'get', id: 7 })).toContain('"inputed_minutes": 90');
  });

  it('are asked for in the list of project workers, for the page that is shown', async () => {
    const text = await ask({ action: 'list_workers', project_id: 7, limit: 1 });
    expect(text).toContain('"inputed_minutes":30');
    const asked = requests.filter(({ path }) => path === WORKERS).at(-1)!;
    expect(asked.query.getAll('ids[]')).toEqual(['7']);
    expect(text).not.toContain('could not be read');
  });

  it.each([
    ['are refused', () => Response.json({ errors: ['no'] }, { status: 403 })],
    ['are of another worker', () => Response.json({ data: [{ id: '6', inputed_minutes: 5 }] })],
  ])('leave the list of project workers as it is when they %s', async (_what, answer) => {
    list = answer;
    const text = await ask({ action: 'list_workers', project_id: 7 });
    expect(text).toContain('Found 2 project workers');
    expect(text).toContain('"inputed_minutes":null');
    expect(text).not.toContain('"inputed_minutes":0');
    expect(text).toContain('could not be read: use list_time');
  });

  it('of a project worker stay 0 when Factorial calculated 0', async () => {
    list = () => Response.json({ data: ['7', '8'].map(id => ({ id, inputed_minutes: 0 })) });
    const text = await ask({ action: 'list_workers', project_id: 7 });
    expect(text).toContain('"inputed_minutes":0');
    expect(text).not.toContain('could not be read');
  });

  it('are found for a long ID, and are not those of its neighbour', async () => {
    expect(await ask({ action: 'list_workers', project_id: 6 })).toContain('"inputed_minutes":5');
    requests.length = 0;
    list = () => Response.json({ data: [{ id: '9007199254740992', inputed_minutes: 5 }] });
    const text = await ask({ action: 'list_workers', project_id: 6 });
    expect(text).toContain(BIG);
    expect(text).toContain('"inputed_minutes":null');
    const asked = requests.filter(({ path }) => path === WORKERS).at(-1)!;
    expect(asked.query.getAll('ids[]')).toEqual([BIG]);
  });
});

describe('the minutes of a list without anybody', () => {
  it('are not asked for, which would add them up for every project worker', async () => {
    expect(await ask({ action: 'list_workers', project_id: 5 })).toContain('Found 0');
    expect(requests.some(({ query }) => query.has('include_inputed_minutes'))).toBe(false);
  });
});

describe('minutes that the record itself has', () => {
  it.each([
    { action: 'get', id: 5 },
    { action: 'list_workers', project_id: 4 },
  ])('are kept when the calculation is refused: $action', async args => {
    list = () => Response.json({ errors: ['no'] }, { status: 403 });
    const text = await ask(args);
    expect(text).toMatch(/"inputed_minutes": ?45/);
    expect(text).not.toContain('could not be read');
  });
});

describe('a cost that was not calculated', () => {
  it.each([{ action: 'get', id: 7 }, { action: 'list_workers' }])(
    'is null and never 0: $action',
    async args => {
      const text = await ask(args);
      expect(text).toMatch(/"labor_cost_cents": ?null/);
      expect(text).not.toMatch(/(labor|spending)_cost_cents": ?0/);
      expect(text).toMatch(/"fixed_cost_cents": ?0/);
      expect(text).toContain('does not ask Factorial for costs');
    }
  );

  it.each([
    { action: 'create', name: 'Pier' },
    { action: 'update', id: 7, name: 'Pier' },
    { action: 'update', id: 7, status: 'closed' },
    { action: 'update', id: 7, name: 'Pier', status: 'closed' },
    { action: 'assign_worker', project_id: 7, employee_id: 1 },
  ])('is no 0 in the answer to a write: %j', async args => {
    const zero = { inputed_minutes: 0, labor_cost_cents: 0, fixed_cost_cents: 0 };
    written = {
      id: '7',
      name: 'Pier',
      project_id: '7',
      employee_id: '1',
      status: 'closed',
      ...zero,
    };
    const text = await ask(args);
    expect(text).toMatch(/"labor_cost_cents": ?null/);
    expect(text).toMatch(/"inputed_minutes": ?null/);
    expect(text).toMatch(/"fixed_cost_cents": ?0/);
    expect(text).toContain('is null, it was not calculated');
    expect(text).not.toContain('use list_time');

    // One of the two is enough
    for (const given of [{ inputed_minutes: 45 }, { labor_cost_cents: 9 }]) {
      written = { ...written, ...zero, ...given };
      expect(await ask(args)).toContain('is null, it was not calculated');
    }

    // Nothing to explain when Factorial did calculate them, or sends none of them
    written = { ...written, id: '7', inputed_minutes: 45, labor_cost_cents: 9 };
    expect(await ask(args)).not.toContain('not calculated');
    const { inputed_minutes: _minutes, labor_cost_cents: _cost, ...rest } = written;
    written = { ...rest, description: null, fixed_cost_cents: null };
    expect(await ask(args)).not.toContain('not calculated');
  });
});

describe('the question before a removal', () => {
  it.each([
    ['delete', '90 minutes recorded'],
    ['remove_worker', '30 minutes recorded'],
  ])('says what is recorded: %s', async (action, minutes) => {
    expect(await ask({ action, id: 7 })).toContain(minutes);
  });

  it.each(['delete', 'remove_worker'])('says when that is not known: %s', async action => {
    list = () => Response.json({ errors: ['no'] }, { status: 403 });
    const text = await ask({ action, id: 7 });
    expect(text).toContain('recorded time not read');
    expect(text).toContain('"Bridge"');
  });

  it.each(['delete', 'remove_worker'])('does not wait long for it: %s', async action => {
    vi.useFakeTimers();
    try {
      list = () => new Promise<Response>(() => undefined);
      const asking = ask({ action, id: 7 });
      await vi.advanceTimersByTimeAsync(11_000);
      const text = await asking;
      expect(text).toContain('recorded time not read');
      expect(text).toContain('"Bridge"');
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not call it a change when it could be read only once', async () => {
    written = { id: '7', deleted: true };
    const client = await connect(registerProjectsTool);
    const remove = (more: object) =>
      callText(client, 'factorial_projects', { action: 'delete', id: 7, ...more });
    expect(await remove({})).toContain('90 minutes recorded');
    list = () => Response.json({ errors: ['no'] }, { status: 403 });
    const text = await remove({ confirm: true });
    expect(text).toContain('recorded time not read');
    expect(text).not.toContain('The question showed');
  });
});
