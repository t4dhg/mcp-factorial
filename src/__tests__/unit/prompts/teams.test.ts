import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearCache } from '../../../api/index.js';
import { registerTeamPrompts } from '../../../prompts/teams.js';
import {
  connect,
  inventEmployees,
  standInFetch,
  type StandInRequest,
} from '../../helpers/stand-in.js';

let requests: StandInRequest[];
const team = (id: string, more: Record<string, unknown> = {}) => ({
  id,
  name: `Team ${id}`,
  description: null,
  lead_ids: [],
  employee_ids: [],
  ...more,
});

beforeEach(() => {
  vi.stubEnv('FACTORIAL_API_KEY', 'test-key');
  clearCache();
  requests = [];
  const people = inventEmployees(120);
  Object.assign(people[2], { active: false });
  Object.assign(people[3], { email: null });
  Object.assign(people[4], { full_name: null, first_name: 'Ann', last_name: 'Five', active: null });
  vi.stubGlobal(
    'fetch',
    standInFetch(
      {
        '/employees/employees': people,
        '/teams/teams': [
          team('1', { lead_ids: ['110'], employee_ids: ['2', '3', '4', '110', '999'] }),
          team('2', { description: 'Nobody yet' }),
          team('3', { employee_ids: ['5'] }),
          { id: '4', name: 'Team 4', description: null },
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

const summary = async (team_id: string) => {
  const client = await connect(registerTeamPrompts);
  const { messages } = await client.getPrompt({ name: 'summarize_team', arguments: { team_id } });
  return (messages[0].content as { text: string }).text;
};

it('names leads and members, also one that cannot be read', async () => {
  expect(await summary('1')).toBe(
    [
      'Please summarize this team:',
      '',
      'Team: Team 1',
      'Description: N/A',
      '',
      'Leads (1):',
      '- Person 110 (person110@example.com, employee 110)',
      '',
      'Members (5):',
      '- Person 2 (person2@example.com, employee 2)',
      '- Person 3 (person3@example.com, employee 3, no longer active)',
      '- Person 4 (no email, employee 4)',
      '- Person 110 (person110@example.com, employee 110)',
      '- Employee 999 (not in the list of employees that can be read)',
    ].join('\n')
  );
});

it('reads the list of employees, not one record for each member', async () => {
  await summary('1');
  expect(requests.filter(({ path }) => /employees\/\d/.test(path))).toEqual([]);
  expect(requests.length).toBeLessThan(6);
});

it('reads no employee for a team without people, or for an id that is not a team', async () => {
  expect(await summary('2')).toContain(
    'Description: Nobody yet\n\nLeads (0):\nNone\n\nMembers (0):\nNone'
  );
  await expect(summary('abc')).rejects.toThrow('Invalid team ID');
  await expect(summary('77')).rejects.toThrow();
  expect(requests.filter(({ path }) => path.startsWith('/employees'))).toEqual([]);
});

it('names those whose state Factorial does not give', async () => {
  const unsaid =
    /\n\nWhether these are still active is not in Factorial's answer: employee (.*)\.$/;
  const who = async (id: string) => unsaid.exec(await summary(id))?.[1];
  // Person 5 has null, and nobody else of these teams is unknown
  for (const id of ['1', '2', '4']) expect(await who(id)).toBeUndefined();
  expect(await who('3')).toBe('5');
  clearCache();
  const people = inventEmployees(3).map(one => ({ ...one, active: undefined }));
  const teams = [team('1', { lead_ids: ['1'], employee_ids: ['2', 1, '999'] }), team('2')];
  vi.stubGlobal('fetch', standInFetch({ '/employees/employees': people, '/teams/teams': teams }));
  expect(await who('1')).toBe('1, 2');
  expect(await who('2')).toBeUndefined();
});

it('does not say that a person left, or that a team is empty, when the answer lacks it', async () => {
  expect(await summary('3')).toContain('- Ann Five (person5@example.com, employee 5)');
  expect(await summary('4')).toContain(
    "Leads: not in Factorial's answer\n\nMembers: not in Factorial's answer"
  );
});

it('says who has left though called active', async () => {
  const [, two] = inventEmployees(2);
  const people = [
    { ...two, active: true, terminated_on: '2020-01-31' },
    { ...two, id: '3', active: null, terminated_on: '2020-01-31' },
    { ...two, id: '4', active: true, terminated_on: '2099-01-31' },
  ];
  vi.stubGlobal(
    'fetch',
    standInFetch({
      '/employees/employees': people,
      '/teams/teams': [team('1', { employee_ids: ['2', '3', '4'] })],
    })
  );
  const text = await summary('1');
  expect(text).toContain('employee 2, left the company on 2020-01-31)');
  expect(text).toContain('employee 3, left the company on 2020-01-31)');
  expect(text).toContain('employee 4)');
  expect(text).not.toContain('not in Factorial');
});
