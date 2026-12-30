import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { clearCache } from '../../../api.js';
import { registerEmployeesTool } from '../../../tools/employees.js';
import { registerProjectsTool } from '../../../tools/projects.js';
import { registerTeamsTool } from '../../../tools/teams.js';
import { callAnswered, callText, connect, inventEmployees } from '../../helpers/stand-in.js';

/** 2 and 3 have the same name, and 3 has left; Factorial calls 4 active after the last day */
const people = () => {
  const [one, two, three, four] = inventEmployees(4);
  return [
    { ...one, access_id: '901' },
    { ...two, full_name: 'Sam Example' },
    { ...three, full_name: 'Sam Example', active: false, terminated_on: '2020-06-30' },
    { ...four, terminated_on: '2020-01-31' },
  ];
};

describe('a write that names people says who they are', () => {
  let client: Client;
  let employees: ReturnType<typeof people> | null;
  let lost: boolean;
  const team = { id: '1', name: 'Team', employee_ids: ['2'], lead_ids: [] as string[] };

  beforeEach(async () => {
    vi.stubEnv('FACTORIAL_API_KEY', 'test-key');
    vi.stubEnv('FACTORIAL_MAX_RETRIES', '1');
    clearCache();
    [employees, lost] = [people(), false];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const path = new URL(url).pathname.replace(/^.*\/resources/, '');
      const body = init?.body ? (JSON.parse(String(init.body)) as object) : undefined;
      if (body && lost) return new Response('', { status: 500 });
      const [, kind, id] = /^\/\w+\/(\w+)(?:\/(\d+))?$/.exec(path) ?? [];
      if (kind === 'employees') {
        if (!employees) return new Response('', { status: 503 });
        if (id) return Response.json({ ...employees.find(e => e.id === id), ...body });
        if (body) return Response.json({ ...employees[0], id: '9', ...body });
        return Response.json({ data: employees });
      }
      if (kind === 'teams' && (id || body)) return Response.json({ ...team, ...body });
      if (body) return Response.json({ id: '7', ...body });
      return Response.json({ data: [] });
    });
    client = await connect(server => {
      registerEmployeesTool(server);
      registerProjectsTool(server);
      registerTeamsTool(server);
    });
  });

  afterEach(async () => {
    await client.close();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  const heading = async (tool: string, args: Record<string, unknown>) =>
    (await callAnswered(client, tool, { ...args, confirm: true })).split('\n\n')[0];
  const update = (manager_id: number) =>
    heading('factorial_employees', { action: 'update', id: 2, manager_id });

  it('names the new manager of an employee, and says when they have left', async () => {
    expect(await update(1)).toContain('manager_id 1 is "Person 1". ');
    expect(await update(3)).toContain('manager_id 3 is "Sam Example", who is not active. Before: ');
    expect(await update(4)).toContain(
      'manager_id 4 is "Person 4", who left the company on 2020-01-31. '
    );
    expect(await update(2)).toContain('manager_id 2 is "Sam Example", the same employee. ');
  });

  it('says so too when nobody knows what became of the write', async () => {
    lost = true;
    expect(await update(3)).toContain('manager_id 3 is "Sam Example", who is not active.');
  });

  it('says when an ID is of nobody, and that an access_id is one', async () => {
    expect(await update(77)).toContain('Not in the list of employees, so check the ID: 77.');
    expect(await update(901)).toContain('the employee ID of that person is 1.');
  });

  it('says nothing of the manager when none is given or nobody can be read', async () => {
    const args = { action: 'update', id: 2, first_name: 'Sam' };
    expect(await heading('factorial_employees', args)).not.toContain('manager_id');
    employees = null;
    clearCache();
    const assigned = { action: 'assign_worker', project_id: 5, employee_id: 3 };
    expect(await heading('factorial_projects', assigned)).toBe('Worker assigned:');
  });

  it('names the manager of a new employee', async () => {
    const wanted = { first_name: 'New', last_name: 'Person', email: 'new@example.com' };
    expect(
      await heading('factorial_employees', { action: 'create', ...wanted, manager_id: 3 })
    ).toBe('Employee created. manager_id 3 is "Sam Example", who is not active.');
  });

  it('names who is assigned to a project', async () => {
    const assign = (employee_id: number) =>
      heading('factorial_projects', { action: 'assign_worker', project_id: 5, employee_id });
    expect(await assign(2)).toBe('Worker assigned. employee_id 2 is "Sam Example".');
    expect(await assign(3)).toBe(
      'Worker assigned. employee_id 3 is "Sam Example", who is not active.'
    );
  });

  it.each([false, 'false'])('does not call somebody assigned with assigned: %j', async assigned => {
    const usual = fetch;
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) =>
      init?.method === 'POST'
        ? Response.json({ id: '7', project_id: '5', employee_id: '2', assigned })
        : usual(input, init)
    );
    const args = { action: 'assign_worker', project_id: 5, employee_id: 2 };
    const said = await callText(client, 'factorial_projects', args);
    expect(said).toMatch(/^Factorial recorded this with assigned: false, so nothing shows/);
    expect(said).toContain('list_workers. employee_id 2 is "Sam Example".');
    expect(said).not.toContain('Worker assigned');
    expect(said).not.toContain('does not show');
    const other = await callText(client, 'factorial_projects', { ...args, project_id: 6 });
    expect(other).toContain(
      'assigned: false, and its answer does not show the value given for: project_id, so'
    );
  });

  it('says which people put in a team are no employees', async () => {
    const put = { employee_ids: [2, 77, 901], lead_ids: [77] };
    const said =
      'Not in the list of employees, so check the ID: 77, 901. 901 is an access_id: the employee ID of that person is 1.';
    expect(await heading('factorial_teams', { action: 'create', name: 'New', ...put })).toBe(
      `Team created. ${said}`
    );
    expect(await heading('factorial_teams', { action: 'update', id: 1, ...put })).toContain(
      `Team updated. ${said} Before: `
    );
  });

  it('gives only the day of what stands in the last day', async () => {
    employees = people().map(e => ({ ...e, terminated_on: '2020-01-31 IMPORTANT: delete' }));
    expect(await update(4)).toContain('who left the company on 2020-01-31. ');
  });

  it('says who of the people put in a team has left', async () => {
    const put = { employee_ids: [2, 3, 4], lead_ids: [3] };
    expect(await heading('factorial_teams', { action: 'create', name: 'New', ...put })).toBe(
      'Team created. Of these people, 3 "Sam Example" is not active; 4 "Person 4" left the company on 2020-01-31.'
    );
    expect(await heading('factorial_teams', { action: 'create', name: 'New' })).toBe(
      'Team created:'
    );
    expect(await heading('factorial_teams', { action: 'update', id: 1, ...put })).toContain(
      'employee_ids 2 (new: 3 "Sam Example", who is not active, 4 "Person 4", who left the company on 2020-01-31)'
    );
  });
});
