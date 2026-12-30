import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { cache } from '../../../cache.js';
import { registerEmployeesTool } from '../../../tools/employees.js';
import { registerProjectsTool } from '../../../tools/projects.js';
import { registerTrainingTool } from '../../../tools/training.js';
import { callText, connect, inventEmployees, standInFetch } from '../../helpers/stand-in.js';

let sent: Array<Record<string, unknown>>;
let project: Record<string, unknown>;
let session: Record<string, unknown>;
let unread: boolean;

beforeEach(() => {
  cache.clear();
  sent = [];
  unread = false;
  project = { id: '6', name: 'Six', start_date: '2026-03-01', due_date: '2026-03-31' };
  session = { id: '3', training_id: '2', name: 'Day', location: null };
  vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const records = {
      '/employees/employees': inventEmployees(3),
      '/project_management/projects': [project],
      '/project_management/project_tasks': [{ id: '7', project_id: '6', task_id: '8' }],
      '/tasks/tasks': [{ id: '8', name: 'Task', due_on: '2026-03-05', status: 'todo' }],
      '/trainings/sessions': [session],
    } as Record<string, Array<{ id: string }>>;
    if (unread && !init?.body) return new Response('{}', { status: 403 });
    if ((init?.method ?? 'GET') === 'GET') return standInFetch(records, [])(input, init);
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    sent.push(body);
    const held = Object.entries(records).find(([path]) => input.includes(path))?.[1][0];
    return Response.json({ ...held, ...body });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const call = async (tool: string, args: Record<string, unknown>) =>
  callText(
    await connect((server: McpServer) => {
      registerEmployeesTool(server);
      registerProjectsTool(server);
      registerTrainingTool(server);
    }),
    tool,
    args
  );

const PERSON = { first_name: 'New', last_name: 'Person', email: 'new@example.com' };
const WITH_PERIOD: Array<[tool: string, args: Record<string, unknown>]> = [
  ['factorial_projects', { action: 'create', name: 'New' }],
  ['factorial_projects', { action: 'update', id: 6 }],
  ['factorial_projects', { action: 'create_task', project_id: 6, name: 'New' }],
  ['factorial_projects', { action: 'update_task', id: 7 }],
  ['factorial_training', { action: 'create_session', training_id: 2, name: 'New' }],
  ['factorial_training', { action: 'update_session', id: 3 }],
];
const DAYS: Array<[tool: string, args: Record<string, unknown>, field: string]> = [
  ...WITH_PERIOD.flatMap(([tool, args]) =>
    ['starts_on', 'ends_on'].map((field): [string, Record<string, unknown>, string] => [
      tool,
      args,
      field,
    ])
  ),
  ['factorial_employees', { action: 'create', ...PERSON }, 'birthday_on'],
  ['factorial_employees', { action: 'update', id: 2 }, 'birthday_on'],
  // Before the question about the address, so that nobody confirms what cannot be written
  ['factorial_employees', { action: 'update', id: 2, email: 'new@example.com' }, 'birthday_on'],
];

describe.each(DAYS)('%s %j with %s', (tool, args, field) => {
  it.each(['2026-02-30', '03/04/2026', '2026-3-4', '2026-02-30T09:00', '2026-03-04T9:00', ''])(
    'writes nothing for %j',
    async day => {
      const time =
        tool === 'factorial_training'
          ? ', or with a time as in 2026-03-05T09:00 or 2026-03-05T09:00:00+01:00'
          : '';
      expect(await call(tool, { ...args, [field]: day })).toBe(
        `Error: ${field} "${day}" is not a real day in the form YYYY-MM-DD${time}. Nothing was written.`
      );
      expect(sent).toEqual([]);
    }
  );

  it('takes a leap day', async () => {
    if ('email' in args && 'id' in args) return;
    await call(tool, { ...args, [field]: '2024-02-29' });
    // The project has a start, against which its end is compared
    expect(sent).toHaveLength(args.id === 6 && field === 'ends_on' ? 0 : 1);
  });
});

describe.each(WITH_PERIOD)('%s %j', (tool, args) => {
  it('writes nothing when it would end before it starts', async () => {
    const text = await call(tool, { ...args, starts_on: '2026-03-10', ends_on: '2026-03-09' });
    expect(text).toBe(
      'Error: ends_on 2026-03-09 is before starts_on 2026-03-10: check the dates. Nothing was written.'
    );
    expect(sent).toEqual([]);
  });

  it('takes one of a single day', async () => {
    await call(tool, { ...args, starts_on: '2026-03-10', ends_on: '2026-03-10' });
    expect(sent).toHaveLength(1);
  });
});

const HELD = 'that it has';
const UNCHECKED = 'so whether it now ends before it starts was not checked';
const project6 = (more: object) => call('factorial_projects', { action: 'update', id: 6, ...more });
const session3 = (more: object) =>
  call('factorial_training', { action: 'update_session', id: 3, ...more });
const task7 = (more: object) =>
  call('factorial_projects', { action: 'update_task', id: 7, ...more });

describe('one end of a project', () => {
  it.each([
    [{ starts_on: '2026-04-01' }, `starts_on 2026-04-01 is after the ends_on ${HELD}, 2026-03-31`],
    [{ ends_on: '2026-02-28' }, `ends_on 2026-02-28 is before the starts_on ${HELD}, 2026-03-01`],
  ])('is compared with the other one that it has: %j', async (days, said) => {
    expect(await project6(days)).toContain(said);
    expect(sent).toEqual([]);
  });

  it('is compared also when Factorial sends that one with a time', async () => {
    project.due_date = '2026-03-31T00:00:00.000Z';
    expect(await project6({ starts_on: '2026-04-01' })).toContain('Nothing was written');
    expect(await project6({ starts_on: '2026-03-31' })).not.toContain('not checked');
    expect(sent).toHaveLength(1);
  });

  it('is written when the project has no other one, or when no date changes', async () => {
    project.due_date = null;
    expect(await project6({ starts_on: '2026-04-01' })).not.toContain('not checked');
    project.due_date = '2026-02-01';
    expect(await project6({ name: 'Other' })).not.toContain('not checked');
    expect(sent).toHaveLength(2);
  });

  it('is written with a word when the other one is not known', async () => {
    project.due_date = 'soon';
    expect(await project6({ starts_on: '2026-04-01' })).toContain(
      `The ends_on that it has is not known here, ${UNCHECKED}`
    );
    delete project.due_date;
    expect(await project6({ starts_on: '2026-04-02' })).toContain(UNCHECKED);
    unread = true;
    expect(await project6({ starts_on: '2026-04-03' })).toContain(UNCHECKED);
    expect(sent).toHaveLength(3);
  });
});

describe('one end of a task', () => {
  it('is compared with the end that it has', async () => {
    expect(await task7({ starts_on: '2026-03-06' })).toContain(
      `starts_on 2026-03-06 is after the ends_on ${HELD}, 2026-03-05`
    );
    expect(sent).toEqual([]);
    expect(await task7({ starts_on: '2026-03-05' })).not.toContain(UNCHECKED);
    expect(sent).toHaveLength(1);
  });

  it('says that the start of a task is not known', async () => {
    expect(await task7({ ends_on: '2026-03-04' })).toContain(
      `The starts_on that it has is not known here, ${UNCHECKED}`
    );
  });
});

describe('one end of a session', () => {
  beforeEach(() => {
    session.starts_at = '2026-03-10T09:00:00.000Z';
    session.ends_at = '2026-03-10T17:00:00.000Z';
  });

  it.each([
    { ends_on: '2026-03-10T08:59:00Z' },
    { starts_on: '2026-03-10T18:30:00+01:00' },
    // Before it everywhere: a clock can be 12 hours behind UTC
    { ends_on: '2026-03-09T20:59' },
    { ends_on: '2026-03-08' },
    // After it everywhere: a clock can be 14 hours ahead
    { starts_on: '2026-03-11T07:01' },
    { starts_on: '2026-03-12' },
  ])('is refused when it cannot be in order: %j', async days => {
    expect(await session3(days)).toMatch(
      /^Error: .* that it has, 2026-03-10T.*Nothing was written/
    );
    expect(sent).toEqual([]);
  });

  it.each([
    { ends_on: '2026-03-10T09:00:00Z' },
    { ends_on: '2026-03-09T21:00' },
    { ends_on: '2026-03-09' },
    { starts_on: '2026-03-11T07:00' },
    { starts_on: '2026-03-11' },
  ])('is taken when it can be: %j', async days => {
    expect(await session3(days)).not.toContain('not checked');
    expect(sent).toHaveLength(1);
  });
});

describe('the time of a session', () => {
  const update = (starts_on: string, ends_on: string) =>
    call('factorial_training', { action: 'update_session', id: 3, starts_on, ends_on });

  it.each([
    ['2026-03-05T09:00', '2026-03-05T11:00'],
    ['2026-03-05T09:00:00+01:00', '2026-03-05T08:30:00Z'],
    ['2026-03-05T09:00:00.000Z', '2026-03-05'],
    // The later day of the start is that of a place further east
    ['2026-03-06T00:30+13:00', '2026-03-05T23:00-05:00'],
    ['2026-03-05T09:00', '2026-03-05T09:00'],
  ])('is taken: from %s to %s', async (start, end) => {
    await update(start, end);
    expect(sent).toEqual([{ starts_at: start, ends_at: end }]);
  });

  it.each([
    ['2026-03-05T09:00:00+01:00', '2026-03-05T07:30:00Z'],
    ['2026-03-05T09:00', '2026-03-04T11:00'],
    ['2026-03-05T11:00', '2026-03-05T09:00'],
    ['2026-03-05T11:00', '2026-03-05T09:00:00'],
    // Given together, so of the same place
    ['2026-03-05T11:00+01:00', '2026-03-05T09:00'],
    ['2026-03-05T09:00Z', '2026-03-04'],
    ['2026-03-05', '2026-03-04T23:00Z'],
  ])('is refused when it ends before it starts: from %s to %s', async (start, end) => {
    expect(await update(start, end)).toMatch(/^Error: ends_on .* is before starts_on .*written\.$/);
    expect(sent).toEqual([]);
  });

  it('is not taken for a project', async () => {
    const days = { starts_on: '2026-03-05T09:00' };
    await call('factorial_projects', { action: 'update', id: 6, ...days });
    expect(sent).toEqual([]);
  });
});
