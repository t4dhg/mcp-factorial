import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { clearCache } from '../../../api.js';
import { registerEmployeesTool } from '../../../tools/employees.js';
import { registerEmployeeResources } from '../../../resources/employees.js';
import {
  callText,
  connect,
  inventEmployees,
  listedIds,
  standInFetch,
  type StandInRequest,
} from '../../helpers/stand-in.js';

const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => String(from + i));

describe('factorial_employees list, for a company of 300', () => {
  let requests: StandInRequest[];

  beforeEach(() => {
    clearCache();
    requests = [];
    vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
    vi.stubGlobal(
      'fetch',
      standInFetch(
        {
          '/employees/employees': inventEmployees(300),
          '/teams/teams': [
            { id: '7', name: 'Support', employee_ids: ['5', '150', '296'], lead_ids: [] },
            { id: '8', name: 'Empty', employee_ids: [], lead_ids: [] },
            { id: '10', name: 'Members not returned' },
            { id: '9', name: 'Partly hidden', employee_ids: ['5', '999'], lead_ids: [] },
          ],
        },
        requests
      )
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  const list = async (args: Record<string, unknown>) =>
    callText(await connect(registerEmployeesTool), 'factorial_employees', {
      action: 'list',
      ...args,
    });

  it('returns only as many people as limit asks for, and says how many there are', async () => {
    const text = await list({ limit: 20 });
    expect(listedIds(text)).toEqual(range(1, 20));
    expect(text).toContain('Page 1 of 15 (300 total items) - More pages available');
  });

  it('returns the page that was asked for and nothing after it', async () => {
    expect(listedIds(await list({ limit: 20, page: 2 }))).toEqual(range(21, 40));
  });

  it('ends on the last page without promising more', async () => {
    const text = await list({ page: 3 });
    expect(listedIds(text)).toEqual(range(201, 300));
    expect(text).toContain('Page 3 of 3 (300 total items)');
    expect(text).not.toContain('More pages available');
  });

  it('returns the members of the team that was asked for, and nobody else', async () => {
    const text = await list({ team_id: 7 });
    expect(listedIds(text)).toEqual(['5', '150', '296']);
    expect(text).toContain('(3 total items)');
    expect(text).not.toContain('Note:');
  });

  it('applies the team and the location together', async () => {
    expect(listedIds(await list({ team_id: 7, location_id: 1 }))).toEqual(['5']);
  });

  it('returns nobody for a team without members', async () => {
    expect(listedIds(await list({ team_id: 8 }))).toEqual([]);
  });

  it('says so when a team has members the employee list does not contain', async () => {
    const text = await list({ team_id: 9 });
    expect(listedIds(text)).toEqual(['5']);
    expect(text).toContain('Note: 1 member of this team is not in the employee list');
  });

  it('is an error, not the whole company, when the team does not exist', async () => {
    const client = await connect(registerEmployeesTool);
    const result = await client.callTool({
      name: 'factorial_employees',
      arguments: { action: 'list', team_id: 12345 },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).not.toContain('Person');
  });

  it('does not call a team empty when Factorial did not return its members', async () => {
    expect(await list({ team_id: 10 })).toContain(
      'Factorial did not return the members of team 10'
    );
  });

  it('pages within a team, and never more than 100 at a time', async () => {
    expect(listedIds(await list({ team_id: 7, limit: 2, page: 2 }))).toEqual(['296']);
    expect(listedIds(await list({ limit: 500 }))).toEqual(range(1, 100));
  });

  it('rounds a fractional page or limit down instead of starting in the middle of one', async () => {
    expect(listedIds(await list({ page: 1.5, limit: 20 }))).toEqual(range(1, 20));
    expect(listedIds(await list({ page: 2, limit: 2.5 }))).toEqual(range(3, 4));
  });

  it('keeps the organization chart complete', async () => {
    const client = await connect(registerEmployeeResources);
    const { contents } = await client.readResource({ uri: 'factorial://org-chart' });
    const [root, ...otherRoots] = JSON.parse((contents[0] as { text: string }).text);
    expect(otherRoots).toEqual([]);
    expect(root.id).toBe('1');
    expect(root.reports.map((r: { id: string }) => r.id)).toEqual(range(2, 300));
  });

  it('keeps the employee directory complete', async () => {
    const client = await connect(registerEmployeeResources);
    const { resources } = await client.listResources();
    const people = resources.filter(r => r.uri.startsWith('factorial://employees/'));
    expect(people).toHaveLength(300);
  });

  it('still lists the other resources when the employees cannot be read', async () => {
    clearCache();
    vi.stubGlobal('fetch', () =>
      Promise.resolve(Response.json({ errors: ['Unauthorized'] }, { status: 401 }))
    );
    const client = await connect(registerEmployeeResources);
    const { resources } = await client.listResources();
    expect(resources.map(r => r.uri)).toEqual(['factorial://org-chart']);
    await expect(client.readResource({ uri: 'factorial://org-chart' })).rejects.toThrow(
      /Invalid API key/
    );
  });
});
