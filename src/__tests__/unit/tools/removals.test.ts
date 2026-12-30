import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { auditLogger } from '../../../audit.js';
import { cache } from '../../../cache.js';
import { installAttribution } from '../../../auth/attribution.js';
import { callAnswered, connect } from '../../helpers/stand-in.js';
import { registerProjectsTool } from '../../../tools/projects.js';
import { registerEmployeesTool } from '../../../tools/employees.js';
import { approveLeave, rejectLeave } from '../../../api/index.js';
import { registerWorkAreasTool } from '../../../tools/work-areas.js';

/**
 * Removing a record, through the tools
 *
 * The reference gives each of these a POST of its own, with the id in the
 * body. The answer holds what was removed, and only that counts as success.
 */

let requests: Array<{ path: string; method: string; body: unknown }>;
let answer: unknown;

beforeEach(() => {
  cache.clear();
  requests = [];
  vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
  vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) => {
    requests.push({
      path: new URL(url).pathname.replace(/^.*\/resources/, ''),
      method: init.method ?? 'GET',
      body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
    });
    return Promise.resolve(Response.json(answer));
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const call = async (
  register: (server: McpServer) => void,
  tool: string,
  args: Record<string, unknown>
) =>
  callAnswered(
    await connect(server => {
      installAttribution(server);
      register(server);
    }),
    tool,
    args
  );
const projects = (args: Record<string, unknown>) =>
  call(registerProjectsTool, 'factorial_projects', args);
const workAreas = (args: Record<string, unknown>) =>
  call(registerWorkAreasTool, 'factorial_work_areas', args);

describe('removals of factorial_projects', () => {
  const removals = [
    {
      action: 'delete',
      path: '/project_management/projects/soft_delete',
      body: { id: '6' },
      removed: { id: '6', name: 'Project', status: 'active' },
      others: [{ id: '7', name: 'Other' }, null, { errors: null }],
      said: 'Project 6 deleted successfully.',
    },
    {
      action: 'delete_task',
      path: '/project_management/project_tasks/bulk_destroy',
      body: { ids: ['6'] },
      removed: [{ id: '6', project_id: '1' }],
      others: [[], [{ id: '7' }], [null], { id: '6' }],
      said: 'Task 6 deleted successfully.',
    },
    {
      action: 'remove_worker',
      path: '/project_management/project_workers/unassign',
      body: { id: '6' },
      removed: { id: '6', project_id: '1', employee_id: '2', assigned: false },
      others: [{ id: '6', assigned: true }, { id: '6' }, { id: '7', assigned: false }, null],
      said: 'Worker 6 removed from project.',
    },
  ];

  it.each(removals)('$action sends the documented request', async removal => {
    const { action, path, body, removed, said } = removal;
    answer = removed;
    expect(await projects({ action, id: 6, confirm: true })).toContain(said);
    expect(requests.filter(({ method }) => method !== 'GET')).toEqual([
      { path, method: 'POST', body },
    ]);
  });

  it.each(removals)('$action removes nothing before it is confirmed', async ({ action, said }) => {
    const text = await projects({ action, id: 6 });
    expect(text).toContain('confirm');
    expect(text).not.toContain(said);
    expect(requests.filter(({ method }) => method !== 'GET')).toEqual([]);
  });

  it.each(removals)('$action is an error unless the answer shows it', async removal => {
    for (const other of removal.others) {
      answer = other;
      const text = await projects({ action: removal.action, id: 6, confirm: true });
      expect(text).toMatch(/^Error: .*does not show that .* 6 was removed\./);
      expect(text).not.toContain(removal.said);
      expect(text).toContain('Factorial may have made this change all the same. Do not repeat it');
      expect(text).not.toContain('Factorial recorded');
      expect(text).toContain('Factorial records whatever this call changed');
    }
    answer = removal.removed;
    expect(await projects({ action: removal.action, id: 6, confirm: true })).toContain(
      'Attribution:'
    );
  });

  it('lists the projects again after deleting one', async () => {
    answer = { data: [{ id: '6', name: 'Gone' }] };
    expect(await projects({ action: 'list' })).toContain('Gone');
    answer = { id: '6', name: 'Gone' };
    await projects({ action: 'delete', id: 6, confirm: true });
    answer = { data: [] };
    expect(await projects({ action: 'list' })).not.toContain('Gone');
  });

  it('reads a project again after deleting it, whatever the answer', async () => {
    answer = { id: '6', name: 'Before' };
    await projects({ action: 'get', id: 6 });
    answer = null;
    await projects({ action: 'delete', id: 6, confirm: true });
    answer = { id: '6', name: 'After' };
    expect(await projects({ action: 'get', id: 6 })).toContain('After');
  });
});

describe('factorial_work_areas archive', () => {
  const area = { id: '9', location_id: '3', name: 'Lab' };
  const archived = { ...area, archived_at: '2026-03-02T10:00:00.000Z' };
  const active = { ...area, archived_at: null };

  it('takes an active area without an archiving date, which the reference allows', async () => {
    answer = area;
    expect(await workAreas({ action: 'unarchive', id: 9 })).toContain('Work area unarchived:');
    expect(await workAreas({ action: 'archive', id: 9 })).toMatch(/^Error: /);
  });

  it('is recorded as failed when the answer does not show it', async () => {
    answer = active;
    await workAreas({ action: 'archive', id: 9 });
    expect(auditLogger.getRecentLogs(1)[0]).toMatchObject({ action: 'ARCHIVE', success: false });
  });

  it.each([
    { action: 'archive', before: active, after: archived },
    { action: 'unarchive', before: archived, after: active },
  ])('$action is seen by the next read', async ({ action, before, after }) => {
    answer = before;
    await workAreas({ action: 'get', id: 9 });
    answer = after;
    await workAreas({ action, id: 9 });
    requests = [];
    await workAreas({ action: 'get', id: 9 });
    expect(requests).toHaveLength(1);
  });

  it.each([
    { action: 'archive', done: archived, not: active, said: 'Work area archived. It was' },
    { action: 'unarchive', done: active, not: archived, said: 'Work area unarchived. It was not' },
  ])('$action sends the id in the body and checks the answer', async row => {
    answer = row.done;
    expect(await workAreas({ action: row.action, id: 9 })).toContain(row.said);
    expect(requests.filter(({ method }) => method !== 'GET')).toEqual([
      { path: `/locations/work_areas/${row.action}`, method: 'POST', body: { id: '9' } },
    ]);

    for (const other of [row.not, area.id, null, { ...row.done, id: '8' }]) {
      answer = other;
      expect(await workAreas({ action: row.action, id: 9 })).toMatch(
        new RegExp(
          `^Error: .*does not show that work area 9 is ${row.action}d\\. Factorial may have made`
        )
      );
    }
  });
});

describe('an action whose answer does not show it', () => {
  it.each([
    ['approves', approveLeave],
    ['rejects', rejectLeave],
  ])('%s no leave when the answer is about another one', async (_, decide) => {
    answer = { id: '99', approved: true };
    await expect(decide(5)).rejects.toThrow(
      /its answer is about another record than leave 5\. Factorial may have made this change/
    );
    expect(auditLogger.getRecentLogs(1)[0]).toMatchObject({ success: false });
    answer = { id: '5', approved: true };
    expect(await decide(5)).toMatchObject({ id: '5' });
  });

  it('does not call a project closed when the answer is about another one', async () => {
    answer = { id: '99', status: 'closed' };
    const text = await projects({ action: 'update', id: 6, status: 'closed' });
    expect(text).toMatch(/^Error: .*about another record than project 6\. Factorial may have/);
    expect(text).not.toContain('Factorial recorded');
    expect(text).toContain('Factorial records whatever this call changed');
    answer = { id: '6', status: 'closed' };
    expect(await projects({ action: 'update', id: 6, status: 'closed' })).toContain('updated');
  });

  it('does not say that a termination was recorded', async () => {
    answer = { id: '6', first_name: 'Test', terminated_on: null };
    const text = await call(registerEmployeesTool, 'factorial_employees', {
      action: 'terminate',
      id: 6,
      terminated_on: '2026-03-31',
      confirm: true,
    });
    expect(text).toMatch(/^Error: .*does not show employee 6 .* Factorial may have made this/);
    expect(text).not.toContain('Factorial recorded');
    expect(text).toContain('Factorial records whatever this call changed');
  });

  it('says after an error only whose account a change is under', async () => {
    answer = { id: '6', name: 'Old' };
    const text = await projects({ action: 'update', id: 6, name: 'New' });
    expect(text).toMatch(/^Error: Nothing shows that the project was updated\./);
    expect(text).toContain('Factorial records whatever this call changed under the company');
    expect(text).not.toContain('Factorial recorded');
  });
});
