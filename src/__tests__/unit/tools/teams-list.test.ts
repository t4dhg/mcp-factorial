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
