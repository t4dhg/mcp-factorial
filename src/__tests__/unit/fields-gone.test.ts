/**
 * A field that Factorial no longer sends
 *
 * Factorial sends these fields with every record, null when they are empty. One
 * that is absent was renamed or dropped, and an answer that relies on it says so.
 */
import { it, expect, vi, beforeEach, afterEach, describe } from 'vitest';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { clearCache } from '../../api.js';
import { registerAttendanceTool } from '../../tools/attendance.js';
import { registerTimeOffTool } from '../../tools/time-off.js';
import { registerEmployeeResources } from '../../resources/employees.js';
import { registerTeamPrompts } from '../../prompts/teams.js';
import { callText, connect, inventEmployees, standInFetch } from '../helpers/stand-in.js';

const DAY = '2026-03-02';
let people: Record<string, unknown>[];
let leave: Record<string, unknown>;
let team: Record<string, unknown>;

beforeEach(() => {
  clearCache();
  people = inventEmployees(3);
  team = { id: '1', name: 'Sales', description: null, lead_ids: [], employee_ids: ['2'] };
  leave = {
    id: '7',
    employee_id: '2',
    leave_type_id: '1',
    start_on: DAY,
    finish_on: DAY,
    half_day: null,
    start_time: null,
    hours_amount_in_cents: null,
    approved: true,
    description: null,
    deleted_at: null,
  };
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-03-10T09:00:00Z') });
  vi.stubEnv('FACTORIAL_API_KEY', 'test-key');
  vi.stubGlobal('fetch', (input: string | URL, init?: RequestInit) =>
    standInFetch({
      '/employees/employees': people,
      '/teams/teams': [team],
      '/timeoff/leaves': [leave],
      '/timeoff/leave-types': [],
      '/attendance/shifts': [],
      '/attendance/reviews': [],
      '/attendance/estimated_times': [
        { id: '1', employee_id: '2', date: DAY, expected_minutes: 480, time_unit: 'minute' },
      ],
      '/attendance/worked_times': [
        { id: '1', employee_id: '2', date: DAY, day_type: 'workday', tracked_minutes: 0 },
      ],
    })(input, init)
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const audit = async () => {
  clearCache();
  const args = { action: 'audit', employee_id: 2, start_on: DAY, end_on: DAY };
  return callText(await connect(registerAttendanceTool), 'factorial_attendance', args);
};

describe('a leave', () => {
  const SAID = 'Factorial did not send whether leave is for some hours only: 2026-03-02 (leave 7)';

  it.each(['start_time', 'hours_amount_in_cents'])('without %s', async field => {
    expect(await audit()).not.toContain('did not send');
    delete leave[field];
    expect(await audit()).toContain(SAID);
    leave.half_day = 'end_of_day';
    expect(await audit()).not.toContain('did not send');
    // A leave of several days is never for some hours only
    Object.assign(leave, { half_day: null, finish_on: '2026-03-03' });
    expect(await audit()).not.toContain('did not send');
    Object.assign(leave, { finish_on: DAY, approved: null });
    expect(await audit()).not.toContain(SAID);
    Object.assign(leave, { approved: true, deleted_at: '2026-03-01T09:00:00Z' });
    expect(await audit()).not.toContain(SAID);
  });

  it('is shown alone with that', async () => {
    const get = async () => {
      const client = await connect(registerTimeOffTool);
      return callText(client, 'factorial_time_off', { action: 'get_leave', id: 7 });
    };
    expect(await get()).not.toContain('did not send');
    delete leave.start_time;
    expect(await get()).toContain(
      'Factorial did not send whether this leave is for some hours only.'
    );
  });

  it('is asked about with the name that is there', async () => {
    delete people[1].full_name;
    Object.assign(people[1], { first_name: 'Ada', last_name: 'Invented' });
    const client = await connect(registerTimeOffTool);
    const asked = await callText(client, 'factorial_time_off', { action: 'cancel', id: 7 });
    expect(asked).toContain('Ada Invented');
    expect(asked).not.toContain('name not read');
  });

  it('is asked about with that before it is cancelled', async () => {
    const ask = async () => {
      const client = await connect(registerTimeOffTool);
      return callText(client, 'factorial_time_off', { action: 'cancel', id: 7 });
    };
    const words = "whether it is for some hours only is not in Factorial's answer";
    expect(await ask()).not.toContain(words);
    delete leave.start_time;
    expect(await ask()).toContain(words);
    leave.hours_amount_in_cents = 200;
    expect(await ask()).not.toContain(words);
    Object.assign(leave, { hours_amount_in_cents: null, half_day: 'end_of_day' });
    expect(await ask()).not.toContain(words);
  });

  it('is decided for another approver with that', async () => {
    vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '1');
    vi.stubEnv('FACTORIAL_ALLOW_COMPANY_KEY_APPROVALS', 'true');
    leave.approved = null;
    Object.assign(people[1], { timeoff_manager_id: '3' });
    const ask = async () =>
      callText(await connect(registerTimeOffTool), 'factorial_time_off', {
        ...{ action: 'approve', id: 7, override_approver: true, override_reason: 'Person 3 asked' },
      });
    const words = "whether it is for some hours only is not in Factorial's answer";
    expect(await ask()).not.toContain(words);
    delete leave.hours_amount_in_cents;
    expect(await ask()).toContain(words);
    leave.hours_amount_in_cents = 200;
    delete leave.start_time;
    const hours = await ask();
    expect(hours).toContain('2 hours');
    expect(hours).not.toContain(words);
  });
});

it('says when the first or the last day of a person was not sent', async () => {
  const first = 'did not send since when this person works at the company (seniority_calc';
  const last = 'did not send the last day of this person at the company (terminated_on)';
  expect(await audit()).not.toContain('did not send');
  delete people[1].terminated_on;
  const one = await audit();
  expect(one).toContain(last);
  expect(one).not.toContain(first);
  delete people[1].seniority_calculation_date;
  const both = await audit();
  expect(both).toContain(first);
  expect(both).toContain(last);
  people[1].terminated_on = null;
  expect(await audit()).not.toContain(last);
});

describe('the employees', () => {
  const chart = (client: Client) => client.readResource({ uri: 'factorial://org-chart' });

  it('are no chart and no list without their IDs', async () => {
    const client = await connect(registerEmployeeResources);
    for (const person of people) delete person.id;
    await expect(chart(client)).rejects.toThrow('without id');
    expect((await client.listResources()).resources.map(({ uri }) => uri)).toEqual([
      'factorial://org-chart',
    ]);
  });

  it('keep a name in the chart when only the full one is missing', async () => {
    const client = await connect(registerEmployeeResources);
    for (const person of people) delete person.full_name;
    people[0].full_name = '';
    Object.assign(people[0], { first_name: 'Ada', last_name: 'Invented' });
    const { contents } = await chart(client);
    const [top] = JSON.parse((contents[0] as { text: string }).text);
    expect(top.name).toBe('Ada Invented');
    expect(top.reports.map(({ name }: { name: unknown }) => name)).toEqual([null, null]);
  });
});

it('a team prompt tells what was not sent from what is empty', async () => {
  const client = await connect(registerTeamPrompts);
  const ask = async () => {
    clearCache();
    const { messages } = await client.getPrompt({
      name: 'summarize_team',
      arguments: { team_id: '1' },
    });
    return (messages[0].content as { text: string }).text;
  };
  people[1].email = null;
  const before = await ask();
  expect(before).toContain('Description: N/A');
  expect(before).toContain('(no email, employee 2)');
  delete team.description;
  delete people[1].email;
  const after = await ask();
  expect(after).toContain("Description: not in Factorial's answer");
  expect(after).toContain("(email not in Factorial's answer, employee 2)");
});
