import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearCache, listTeams, updateTeam } from '../../../api.js';
import { registerTeamsTool } from '../../../tools/teams.js';
import { callText, connect, listedIds, standInFetch } from '../../helpers/stand-in.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('does not count the members of a team that came without them', async () => {
  clearCache();
  vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
  const teams = [
    { id: '1', name: 'A' },
    { id: '2', name: 'B', employee_ids: [] },
    { id: '3', name: 'C', employee_ids: ['5', '6'] },
  ];
  vi.stubGlobal('fetch', standInFetch({ '/teams/teams': teams }));
  const text = await callText(await connect(registerTeamsTool), 'factorial_teams', {
    action: 'list',
  });
  expect([...text.matchAll(/"employee_count":(\w+)/g)].map(m => m[1])).toEqual(['null', '0', '2']);
});

describe('people of a team who are not active', () => {
  const person = (id: number | string, active?: boolean | null) => ({ id: String(id), active });
  const three = [
    { id: '1', name: 'A', lead_ids: ['5', '6'], employee_ids: ['5', '6', '7'] },
    { id: '2', name: 'B', lead_ids: [], employee_ids: [5] },
    { id: '3', name: 'C', lead_ids: ['6'] },
  ];
  const list = async (employees?: Array<{ id: string }>, teams: Array<{ id: string }> = three) => {
    clearCache();
    vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
    const company = {
      '/teams/teams': teams,
      ...(employees && { '/employees/employees': employees }),
    };
    vi.stubGlobal('fetch', standInFetch(company as Record<string, Array<{ id: string }>>));
    const text = await callText(await connect(registerTeamsTool), 'factorial_teams', {
      action: 'list',
    });
    const rows = JSON.parse(/\[\n[\s\S]*?\n\]/.exec(text)?.[0] ?? '[]') as Array<
      Record<string, unknown>
    >;
    return { text, rows };
  };

  it('are counted apart, and a lead among them is named', async () => {
    const { text, rows } = await list([person(5, true), person(6, false), person(7, false)]);
    expect(rows).toEqual([
      {
        id: '1',
        name: 'A',
        lead_ids: ['5', '6'],
        inactive_lead_ids: ['6'],
        employee_count: 3,
        inactive_count: 2,
      },
      { id: '2', name: 'B', lead_ids: [], employee_count: 1 },
      { id: '3', name: 'C', lead_ids: ['6'], inactive_lead_ids: ['6'], employee_count: null },
    ]);
    expect(text).toContain('inactive_count of them are not active');
    expect(text).not.toContain('No answer');
  });

  it('are those too whose last day has passed, also when they are called active', async () => {
    const gone = (id: number, active: boolean | null, terminated_on: string) => ({
      ...person(id, active),
      terminated_on,
    });
    const people = [
      gone(5, true, '2099-01-31'),
      gone(6, true, '2020-01-31'),
      gone(7, null, '2020-01-31'),
    ];
    const { text, rows } = await list(people);
    expect(rows[0]).toMatchObject({ inactive_lead_ids: ['6'], inactive_count: 2 });
    expect(rows[1]).not.toHaveProperty('inactive_count');
    expect(text).toContain('or their last day has passed');
    expect(text).not.toContain('No answer');
    const one = await callText(await connect(registerTeamsTool), 'factorial_teams', {
      ...{ action: 'get', id: 1 },
    });
    expect(one).toMatch(/"id": "1",\n\s+"name": "A"/);
    expect(one.match(/"id":"[67]".*"has_left":true/g)).toHaveLength(2);
    expect(one.match(/has_left/g)).toHaveLength(2);
  });

  it('are not said to be there when all are active', async () => {
    const { text } = await list([person(5, true), person(6, true), person(7, true)]);
    expect(text).not.toMatch(/inactive|No answer/);
  });

  it('may be there when the employees cannot be read, or do not say it', async () => {
    const said = (count: number) =>
      `No answer from Factorial says of ${count} of the people and leads of these teams whether they are active`;
    expect((await list()).text).toContain(said(3));
    const { text, rows } = await list([person(5, true), person(6, null)]);
    expect(text).toContain(said(2));
    // Not known is not the same as not active
    expect(rows.some(row => 'inactive_count' in row || 'inactive_lead_ids' in row)).toBe(false);
  });

  it('are looked for among the leads of a team without members too', async () => {
    const teams = [{ id: '1', name: 'A', lead_ids: ['6', '8'], employee_ids: [] }];
    const { text, rows } = await list([person(6, false)], teams);
    expect(rows[0]).toMatchObject({ inactive_lead_ids: ['6'], employee_count: 0 });
    expect(text).toContain('says of 1 of the people and leads');
  });
});

describe('the teams of one person', () => {
  const list = async (args: Record<string, unknown>, teams: Array<Record<string, unknown>>) => {
    clearCache();
    vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
    vi.stubGlobal('fetch', standInFetch({ '/teams/teams': teams as Array<{ id: string }> }));
    return callText(await connect(registerTeamsTool), 'factorial_teams', {
      action: 'list',
      ...args,
    });
  };
  // Person 5 leads team 3 and is in team 150; 15 and 55 are others
  const teams = Array.from({ length: 160 }, (_, i) => ({
    id: String(i + 1),
    name: `Team ${i + 1}`,
    lead_ids: i === 2 ? ['5'] : [],
    employee_ids: i === 0 || i === 149 ? ['15', '5'] : ['15', '55'],
  }));

  it('are those that hold the ID, from every page, and the total is theirs', async () => {
    const text = await list({ employee_id: 5 }, teams);
    expect(listedIds(text)).toEqual(['1', '150']);
    expect(text).toContain('Found 2 teams with employee_id 5');
    expect(text).toContain('2 total');
    expect(listedIds(await list({ employee_id: 5, page: 2, limit: 1 }, teams))).toEqual(['150']);
  });

  it('are none for somebody without a team', async () => {
    expect(await list({ employee_id: 7 }, teams)).toContain('Found 0 teams with employee_id 7');
  });

  it('are not "none" when Factorial no longer sends the members', async () => {
    const text = await list({ employee_id: 5 }, [{ id: '1', name: 'A', members: ['5'] }]);
    expect(text).toMatch(/^Error: .*without employee_ids/);
  });

  it('names the teams whose members did not come', async () => {
    const some = [
      { id: '1', name: 'A', employee_ids: ['5'] },
      { id: '2', name: 'B' },
      { id: '3', name: 'C', employee_ids: null },
    ];
    const text = await list({ employee_id: 5 }, some);
    expect(text).toContain('Found 1 teams with employee_id 5');
    expect(text).toContain('no members for team(s) 2, 3, so whether employee 5 is in them');
    // All of them, whatever page is asked for
    for (const page of [1, 2]) {
      expect(await list({ employee_id: 5, page, limit: 1 }, some)).toContain('for team(s) 2, 3,');
    }
    expect(await list({ employee_id: 5 }, teams)).not.toContain('is not known');
    // Without a person only those of the page, whose number of members is empty
    expect(await list({}, some)).toContain(
      'no members for team(s) 2, 3, so how many people are in them is not known.'
    );
    expect(await list({ limit: 1 }, some)).not.toContain('is not known');
    expect(await list({}, teams)).not.toContain('is not known');
  });

  it('are read again after a team was changed', async () => {
    clearCache();
    vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
    const records = [{ id: '1', name: 'A', employee_ids: ['5'] }];
    vi.stubGlobal('fetch', standInFetch({ '/teams/teams': records }));
    expect((await listTeams({ employee_id: 6 })).data).toEqual([]);
    records[0].employee_ids.push('6');
    await updateTeam(1, { employee_ids: [5, 6] });
    expect((await listTeams({ employee_id: 6 })).data).toHaveLength(1);
  });

  it('are not asked for with an ID that nobody can have', async () => {
    expect(await list({ employee_id: 0 }, teams)).toMatch(/^Error: /);
  });
});
