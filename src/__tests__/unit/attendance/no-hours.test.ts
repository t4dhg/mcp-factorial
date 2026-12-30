/** Expected time that Factorial does not give in hours: 0 minutes is then not a day without work */
import { beforeEach, expect, it, vi } from 'vitest';

import { clearCache } from '../../../api.js';
import { notKnown } from '../../../attendance/planner.js';
import { registerAttendanceTool } from '../../../tools/attendance.js';
import { callText, connect, inventEmployees, standInFetch } from '../../helpers/stand-in.js';

const DAYS = ['2026-03-02', '2026-03-03', '2026-03-04'];
type Expected = {
  expected_minutes: number;
  estimated_half_days?: number | null;
  source?: string;
  time_unit?: string;
};
const HALF_DAYS = { expected_minutes: 0, estimated_half_days: 2, time_unit: 'half_day' };
const HOURS = { expected_minutes: 480, estimated_half_days: 0, time_unit: 'minute' };

const OLD_CAUSE = /before the start|must not be trusted|without contract data/;
/** The rows of worked_times and the leaves, unless a test sets others */
let dayTypes: Array<string | undefined> = [];
let leaves: object[] = [];
let noContract = false;

const ask = async (action: string, ...given: Array<Expected | { skip_leave: boolean }>) => {
  const expected = given.filter(day => 'expected_minutes' in day);
  const more = given.find(argument => 'skip_leave' in argument);
  clearCache();
  const day = (date: string, i: number) => ({ id: String(i + 1), employee_id: '2', date });
  vi.stubGlobal(
    'fetch',
    standInFetch({
      '/employees/employees': inventEmployees(3),
      '/locations/locations': [],
      '/attendance/worked_times': DAYS.map((date, i) => ({
        ...day(date, i),
        ...{ day_type: dayTypes[i] ?? 'workday', tracked_minutes: 0 },
      })).filter(({ day_type }) => day_type !== 'none'),
      '/attendance/estimated_times': DAYS.map((date, i) => ({
        ...day(date, i),
        ...(expected[i] ?? expected[0]),
      })),
      ...(noContract && { '/attendance/estimated_times': [] }),
      '/attendance/reviews': [],
      '/timeoff/leaves': leaves,
      '/attendance/shifts': [],
    })
  );
  const client = await connect(registerAttendanceTool);
  return callText(client, 'factorial_attendance', {
    ...{ action, employee_id: 2, start_on: DAYS[0], end_on: DAYS[2] },
    ...more,
    ...(action === 'log_range' && { segments: [{ clock_in: '09:00', clock_out: '17:00' }] }),
  });
};

beforeEach(() => {
  noContract = false;
  dayTypes = [];
  leaves = [];
  vi.stubEnv('FACTORIAL_API_KEY', 'test-key');
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-03-10T12:00:00Z') });
  return () => vi.useRealTimers();
});

it.each([
  ['half days', HALF_DAYS],
  ['half days that are not given', { ...HALF_DAYS, estimated_half_days: null }],
  ['no unit', { expected_minutes: 0, estimated_half_days: 0, time_unit: 'none' }],
  ['no source', { expected_minutes: 0, time_unit: 'minute', source: 'none' }],
])('says that the expected hours are not known: %s', async (_, expected) => {
  const gaps = await ask('gaps', expected);
  expect(gaps).toContain('Missing hours cannot be told');
  expect(gaps).toContain('0 expected minutes for 2026-03-02; 2026-03-03; 2026-03-04');
  expect(gaps).not.toContain('No gaps');
  expect(gaps).toContain('contract data for 3 of 3 days, ');
  expect(gaps).not.toMatch(OLD_CAUSE);

  const audit = await ask('audit', expected);
  expect(audit).toContain('no_contract_data');
  expect(audit).not.toContain('not_workable');
  expect(audit).not.toMatch(OLD_CAUSE);

  const range = await ask('log_range', expected);
  expect(range).not.toContain('confirmation_token:');
  expect(range).not.toContain('not workable');
  expect(range).toContain(
    '3 whose expected hours are not known: Factorial counts the day in half days or has no ' +
      'schedule for it (not written: 2026-03-02, 2026-03-03, 2026-03-04)'
  );
  expect(range).not.toMatch(OLD_CAUSE);
});

it('gives leave as the reason only of a day that is counted in half days', async () => {
  leaves = [
    {
      ...{ id: '1', employee_id: '2', start_on: DAYS[0], finish_on: DAYS[0], half_day: null },
      ...{ leave_type_id: '1', approved: true, deleted_at: null, description: null },
    },
  ];
  noContract = true;
  const range = await ask('log_range', HOURS);
  expect(range).not.toContain('approved leave');
  expect(range).toContain('without contract data in Factorial');
});

it('judges the other days', async () => {
  const gaps = await ask('gaps', HOURS, HALF_DAYS, HOURS);
  expect(gaps).toMatch(/2026-03-02 .*missing 8h/);
  expect(gaps).toMatch(/2026-03-04 .*missing 8h/);
  expect(gaps).toContain('0 expected minutes for 2026-03-03,');
});

it.each([
  ['0 minutes', { ...HOURS, expected_minutes: 0 }],
  ['0 half days', { ...HALF_DAYS, estimated_half_days: 0 }],
  ['0 minutes, with neither unit nor source', { expected_minutes: 0 }],
])('takes a day without work as one: %s', async (_, expected) => {
  expect(await ask('audit', expected)).toContain('not_workable');
  expect(await ask('gaps', expected)).not.toContain('0 expected minutes for');
});

it('keeps the minutes that Factorial gives beside half days', async () => {
  const gaps = await ask('gaps', { ...HALF_DAYS, expected_minutes: 480 });
  expect(gaps).toMatch(/2026-03-02 .*missing 8h/);
});

it('says nothing of days on which no hours are expected in any case', async () => {
  dayTypes = ['saturday', 'sunday', 'bank_holiday'];
  for (const action of ['gaps', 'audit', 'log_range']) {
    const answer = await ask(action, { ...HOURS, expected_minutes: 0, time_unit: 'none' });
    expect(answer, action).not.toContain('0 expected minutes for');
    expect(answer, action).toContain('contract data for 3 of 3 days, ');
  }
  dayTypes = [];
  leaves = [
    {
      ...{ id: '1', employee_id: '2', start_on: DAYS[0], finish_on: DAYS[1], half_day: null },
      ...{ leave_type_id: '1', approved: true, deleted_at: null, description: null },
    },
  ];
  expect(await ask('gaps', HALF_DAYS)).toContain('0 expected minutes for 2026-03-04,');
  const range = await ask('log_range', HALF_DAYS);
  expect(range).toContain('2 approved leave (2026-03-02, 2026-03-03)');
  expect(range).toContain('(not written: 2026-03-04)');
  const kept = await ask('log_range', HALF_DAYS, { skip_leave: false });
  expect(kept).toContain('(not written: 2026-03-02, 2026-03-03, 2026-03-04)');
  leaves = [{ ...leaves[0], half_day: 'end_of_day' }];
  expect(await ask('gaps', HALF_DAYS)).toContain('2026-03-02; 2026-03-03; 2026-03-04,');
  const half = await ask('log_range', HALF_DAYS);
  expect(half).toContain('(not written: 2026-03-02, 2026-03-03, 2026-03-04)');
  expect(half).not.toContain('approved leave (');
  vi.setSystemTime(new Date('2026-03-03T09:00:00Z'));
  leaves = [];
  expect(await ask('gaps', HALF_DAYS)).toContain('0 expected minutes for 2026-03-02; 2026-03-03,');
});

it('does not know the hours of a day of a new type, or without worked time', async () => {
  dayTypes = ['something_new', 'none', 'workday'];
  const audit = await ask('audit', HALF_DAYS);
  expect(audit).toContain('0 expected minutes for 2026-03-02; 2026-03-03; 2026-03-04,');
  expect(audit).not.toContain('not_workable');
});

it('names the first days in their order, and says how many more there are', () => {
  const days = ['07', '03', '02', '06', '05', '04'].map(day => `2026-03-${day}`);
  expect(notKnown([], [], days)).toContain(
    '2026-03-02; 2026-03-03; 2026-03-04; 2026-03-05; 2026-03-06; and 1 more, but'
  );
});
