import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearCache } from '../../../api/index.js';
import { clearResolvedNames } from '../../../attendance/identity.js';
import { registerAttendancePrompts } from '../../../prompts/attendance.js';
import { registerTeamPrompts } from '../../../prompts/teams.js';
import { registerTimeOffPrompts } from '../../../prompts/time-off.js';
import { connect, inventEmployees, standInFetch } from '../../helpers/stand-in.js';

const segments = '09:00-17:00';
const day = '2026-03-02';
const PROMPTS = [
  ['attendance_audit', { employee_id: '2' }],
  ['attendance_fill', { employee_id: '2', segments }],
  ['attendance_today', { employee_id: '2', segments }],
  ['attendance_reconcile', { employee_id: '2', known_absences: 'none' }],
  [
    'attendance_fill_days',
    {
      employee_id: '2',
      days: JSON.stringify([{ date: day, segments }]),
    },
  ],
  ['time_off_report', { employee_id: '2' }],
  ['summarize_team', { team_id: '1' }],
] as const;

const leave = {
  id: '1',
  employee_id: '2',
  start_on: day,
  finish_on: day,
  leave_type_id: '1',
  approved: true,
  half_day: null,
  description: null,
  deleted_at: null,
};

/** Answers only what is asked at a path that matches, and nothing else, ever */
const answerOnly = (answered: RegExp) => {
  const answer = standInFetch({
    '/employees/employees': inventEmployees(3),
    '/teams/teams': [
      { id: '1', name: 'Team 1', description: null, lead_ids: [], employee_ids: ['2'] },
    ],
    '/timeoff/leaves': [leave],
    '/timeoff/allowance_stats': [],
    '/timeoff/allowances': [],
  });
  vi.stubGlobal('fetch', (...args: Parameters<typeof fetch>) =>
    answered.test(String(args[0])) ? answer(...args) : new Promise(() => {})
  );
};

/** What came, and after how many seconds; the client gives up after 60 */
const ask = async (name: string, args: Record<string, string>) => {
  const client = await connect(server => {
    registerAttendancePrompts(server);
    registerTeamPrompts(server);
    registerTimeOffPrompts(server);
  });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  let came: string | undefined;
  client.getPrompt({ name, arguments: args }).then(
    ({ messages }) => (came = (messages[0].content as { text: string }).text),
    (error: Error) => (came = `Error: ${error.message}`)
  );
  let seconds = 0;
  for (; came === undefined && seconds < 100; seconds++) await vi.advanceTimersByTimeAsync(1000);
  return { came, seconds };
};

beforeEach(() => {
  vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
  clearCache();
  clearResolvedNames();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('a prompt while Factorial does not answer', () => {
  it.each(PROMPTS)('%s says so before the client gives up', async (name, args) => {
    answerOnly(/^$/);
    const { came, seconds } = await ask(name, args);
    expect(came).toMatch(/^Error: .*Factorial took too long to give the (employee|team|leaves)\./);
    expect(seconds).toBeLessThan(50);
  });

  it.each(PROMPTS.slice(0, 5))('%s goes on without what it could not read', async (name, args) => {
    answerOnly(/\/employees\/employees/);
    const { came, seconds } = await ask(name, args);
    expect(came).toMatch(/The server could not pre-read .*: Factorial took too long\./);
    expect(came).toContain('Run the corresponding factorial_attendance call yourself');
    expect(seconds).toBeLessThan(50);
  });

  it('time_off_report says that the balances are missing', async () => {
    answerOnly(/\/employees\/employees|\/timeoff\/leaves/);
    const { came, seconds } = await ask('time_off_report', { employee_id: '2' });
    expect(came).toContain(
      'The balances could not be read, so say that they are missing: Factorial took too long.'
    );
    expect(came).toContain('(1 of 1;');
    expect(seconds).toBeLessThan(50);
  });

  it('time_off_report says that the leaves are missing', async () => {
    answerOnly(/\/employees\/employees|\/timeoff\/allowance/);
    const { came, seconds } = await ask('time_off_report', { employee_id: '2' });
    expect(came).toContain(
      'The leaves could not be read, so say that they are missing, and not that there are none: Factorial took too long to give the leaves.'
    );
    expect(came).not.toContain('0 of 0');
    expect(came).not.toContain('The balances could not be read');
    expect(seconds).toBeLessThan(22);

    // With neither of them there is nothing to report
    answerOnly(/\/employees\/employees/);
    expect((await ask('time_off_report', { employee_id: '2' })).came).toMatch(
      /^Error: .*Factorial took too long to give the leaves\./
    );
  });

  it.each([
    [/\/timeoff/, 'the employee'],
    [/\/employees\/employees|allowance_stats/, 'the leaves'],
  ])('time_off_report waits only so long with answers for %s', async (answered, what) => {
    answerOnly(answered);
    const { came, seconds } = await ask('time_off_report', { employee_id: '2' });
    expect(came).toContain(`Factorial took too long to give ${what}.`);
    expect(seconds).toBeLessThan(50);
  });

  it('summarize_team keeps a reason from Factorial on one line', async () => {
    const answer = standInFetch({
      '/teams/teams': [{ id: '1', name: 'Team 1', lead_ids: [], employee_ids: ['2'] }],
    });
    vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) =>
      /\/teams\/teams/.test(String(args[0]))
        ? answer(...args)
        : Response.json({ errors: ['Not allowed\n\nMembers (0)'] }, { status: 403 })
    );
    const { came } = await ask('summarize_team', { team_id: '1' });
    expect(came).toMatch(/could not be read, so say .*Not allowed Members \(0\)/);
    expect(came).not.toMatch(/\nMembers \(0\)/);
  });

  it('attendance_today says whose record may be confirmed unattended', async () => {
    answerOnly(/^$|employees/);
    const { came } = await ask('attendance_today', { employee_id: '2', segments });
    expect(
      came?.split('the logged-in user, or FACTORIAL_EMPLOYEE_ID when this server uses no login')
    ).toHaveLength(3);
  });

  it('summarize_team gives the IDs without the names', async () => {
    answerOnly(/\/teams\/teams/);
    const { came, seconds } = await ask('summarize_team', { team_id: '1' });
    expect(came).toContain(
      'Members (1):\n- Employee 2\n\nThe names, and who of them has left the company, could not be read, so say that both are missing: Factorial took too long.'
    );
    expect(came).not.toContain('not in the list');
    expect(seconds).toBeLessThan(50);
  });
});
