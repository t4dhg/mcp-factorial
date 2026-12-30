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

beforeEach(() => {
  cache.clear();
  sent = [];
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
      expect(await call(tool, { ...args, [field]: day })).toBe(
        `Error: ${field} "${day}" is not a real day in the form YYYY-MM-DD. Nothing was written.`
      );
      expect(sent).toEqual([]);
    }
  );

  it('takes a leap day', async () => {
    if ('email' in args && 'id' in args) return;
    await call(tool, { ...args, [field]: '2024-02-29' });
    // The project has another end or start, against which it is compared
    expect(sent).toHaveLength(
      tool === 'factorial_projects' && args.id === 6 && field === 'ends_on' ? 0 : 1
    );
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

describe('one end of a project', () => {
  const update = (more: Record<string, unknown>) =>
    call('factorial_projects', { action: 'update', id: 6, ...more });

  it.each([
    [{ starts_on: '2026-04-01' }, 'ends_on 2026-03-31 is before starts_on 2026-04-01'],
    [{ ends_on: '2026-02-28' }, 'ends_on 2026-02-28 is before starts_on 2026-03-01'],
  ])('is compared with the other one that it has: %j', async (days, said) => {
    expect(await update(days)).toContain(said);
    expect(sent).toEqual([]);
  });

  it('is written when the project has no other one, or when no date changes', async () => {
    project.due_date = null;
    await update({ starts_on: '2026-04-01' });
    project.due_date = '2026-02-01';
    await update({ name: 'Other' });
    expect(sent).toHaveLength(2);
  });
});

it('does not compare a day with the moment that a session has', async () => {
  // The 5th in Madrid, which is written as the 4th in UTC
  session.ends_at = '2026-03-04T23:00:00.000Z';
  await call('factorial_training', { action: 'update_session', id: 3, starts_on: '2026-03-05' });
  expect(sent).toHaveLength(1);
});

describe('the time of a session', () => {
  const update = (starts_on: string, ends_on: string) =>
    call('factorial_training', { action: 'update_session', id: 3, starts_on, ends_on });

  it.each([
    ['2026-03-05T09:00', '2026-03-05T11:00'],
    ['2026-03-05T09:00:00+01:00', '2026-03-05T08:30:00Z'],
    ['2026-03-05T09:00:00.000Z', '2026-03-05'],
  ])('is taken: from %s to %s', async (start, end) => {
    await update(start, end);
    expect(sent).toEqual([{ starts_at: start, ends_at: end }]);
  });

  it.each([
    ['2026-03-05T09:00:00+01:00', '2026-03-05T07:30:00Z'],
    ['2026-03-05T09:00', '2026-03-04T11:00'],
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
