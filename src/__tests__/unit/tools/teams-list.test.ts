import { afterEach, expect, it, vi } from 'vitest';
import { clearCache } from '../../../api.js';
import { registerTeamsTool } from '../../../tools/teams.js';
import { callText, connect, standInFetch } from '../../helpers/stand-in.js';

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
  expect([...text.matchAll(/"employee_count": (\w+)/g)].map(m => m[1])).toEqual(['null', '0', '2']);
});
