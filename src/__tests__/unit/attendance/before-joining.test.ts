/** The days of an audit before the person joined the company */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearCache } from '../../../api.js';
import { clearResolvedNames } from '../../../attendance/identity.js';
import { registerAttendancePrompts } from '../../../prompts/attendance.js';
import { registerAttendanceTool } from '../../../tools/attendance.js';
import { callText, connect, inventEmployees, standInFetch } from '../../helpers/stand-in.js';

// Friday to Tuesday, all of them past
const DAYS = ['2026-03-06', '2026-03-07', '2026-03-08', '2026-03-09', '2026-03-10'];
const TYPES = ['workday', 'saturday', 'sunday', 'workday', 'workday'];
const FRIDAY = DAYS[0];
let joined: unknown;
let records: Parameters<typeof standInFetch>[0];
let tracked: Record<string, number>;
/** The hours of Factorial begin on the first day, but for what a test adds */
let expected: Record<string, object>;

const LEFT = (days: string, from = '2026-03-09') =>
  `${days} before ${from}, on which Factorial neither expects nor holds hours, ${days === '1 day' ? 'is' : 'are'} left out here.`;

const serve = () => {
  clearCache();
  clearResolvedNames();
  const row = (date: string, i: number) => ({ id: String(i + 1), employee_id: '2', date });
  const employees = inventEmployees(3);
  if (joined === 'unread')
    delete (employees[1] as Record<string, unknown>).seniority_calculation_date;
  else employees[1].seniority_calculation_date = joined;
  vi.stubGlobal(
    'fetch',
    standInFetch({
      '/employees/employees': employees,
      '/locations/locations': [],
      '/attendance/worked_times': DAYS.map((date, i) => ({
        ...row(date, i),
        day_type: TYPES[i],
        tracked_minutes: tracked[date] ?? 0,
      })),
      '/attendance/estimated_times': Object.entries(expected).map(([date, more], i) => ({
        ...row(date, i),
        time_unit: 'minute',
        ...more,
      })),
      '/attendance/shifts': [],
      '/attendance/reviews': [],
      '/timeoff/leaves': [],
      '/timeoff/leave-types': [],
      ...records,
    })
  );
};
const audit = async (more: object = {}) => {
  serve();
  const args = { action: 'audit', employee_id: 2, start_on: DAYS[0], end_on: DAYS[4], ...more };
  return callText(await connect(registerAttendanceTool), 'factorial_attendance', args);
};

beforeEach(() => {
  joined = '2026-03-09';
  records = {};
  tracked = { '2026-03-09': 480 };
  expected = { '2026-03-09': { expected_minutes: 480 }, '2026-03-10': { expected_minutes: 480 } };
  vi.stubEnv('FACTORIAL_API_KEY', 'test-key');
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-03-12T12:00:00Z') });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('leaves them out, and says so', async () => {
  const text = await audit();
  expect(text).toContain('; days: 1 complete, 1 missing.');
  expect(text).toContain('contract data for 2 of 2 days');
  expect(text).toContain('Factorial counts the seniority of this person from 2026-03-09');
  expect(text).toContain(LEFT('3 days'));
  expect(text).not.toContain('Days without contract data');
  const ledger = JSON.parse((await audit({ format: 'json' })).split('\n').at(-1)!) as object[];
  expect(ledger).toHaveLength(2);
  expect(await audit({ format: 'table' })).not.toContain(`${FRIDAY}  workday`);
});

it('leaves them out for several people too', async () => {
  const text = await audit({ employee_id: undefined, employee_ids: [2] });
  expect(text).toContain('days: 1 complete, 1 missing\n');
  expect(text).toContain(LEFT('3 days'));
  expect(text).not.toContain('no expected hours for');
});

const row = { id: '1', employee_id: '2' };
const shift = {
  ...{ ...row, date: FRIDAY, reference_date: FRIDAY, minutes: null, workable: true },
  ...{ in_source: null, out_source: null, observations: null, location_type: null },
  ...{ half_day: null, workplace_id: null, time_settings_break_configuration_id: null },
};
const leave = {
  ...{ ...row, leave_type_id: '5', approved: true, deleted_at: null, description: null },
  ...{ half_day: null, start_time: null, hours_amount_in_cents: null },
};
it.each([
  ['hours', () => (tracked[FRIDAY] = 60)],
  ['expected hours', () => (expected[FRIDAY] = { expected_minutes: 480 })],
  [
    'half days',
    () =>
      (expected[FRIDAY] = { expected_minutes: 0, time_unit: 'half_day', estimated_half_days: 2 }),
  ],
  ['a review', () => (records['/attendance/reviews'] = [{ ...row, date: FRIDAY }])],
  [
    'a shift',
    () => (records['/attendance/shifts'] = [{ ...shift, clock_in: '09:00', clock_out: null }]),
  ],
  [
    'a shift without a time',
    () => (records['/attendance/shifts'] = [{ ...shift, clock_in: null, clock_out: '10:00' }]),
  ],
  [
    'leave',
    () => (records['/timeoff/leaves'] = [{ ...leave, start_on: FRIDAY, finish_on: FRIDAY }]),
  ],
  [
    'leave that nobody decided yet',
    () =>
      (records['/timeoff/leaves'] = [
        { ...leave, approved: null, start_on: FRIDAY, finish_on: FRIDAY },
      ]),
  ],
])('keeps a day before with %s', async (_, set) => {
  set();
  const text = await audit({ format: 'table' });
  expect(text).toContain(`${FRIDAY}  workday`);
  expect(text).not.toContain('2026-03-07  saturday');
  expect(text).toContain(LEFT('2 days'));
});

it('leaves out a day of leave that was refused', async () => {
  const day = { start_on: FRIDAY, finish_on: FRIDAY };
  records['/timeoff/leaves'] = [{ ...leave, approved: false, ...day }];
  expect(await audit()).toContain(LEFT('3 days'));
});

it('answers when a leave ends before it starts, and says so of an approved one', async () => {
  const backwards = { ...leave, start_on: '2026-03-10', finish_on: '2026-03-09' };
  records['/timeoff/leaves'] = [{ ...backwards, approved: null }];
  const pending = await audit();
  expect(pending).toContain('days: 1 complete, 1 missing.');
  expect(pending).not.toContain('ends before it starts');
  records['/timeoff/leaves'] = [{ ...backwards, deleted_at: '2026-03-01T00:00:00Z' }];
  expect(await audit()).not.toContain('ends before it starts');
  // Of a type that is said to count as leave, which this one does not
  records['/timeoff/leave-types'] = [{ id: '5', name: 'Away', workable: true }];
  records['/timeoff/leaves'] = [backwards];
  const said =
    'Approved leave that ends before it starts: leave 1 from 2026-03-10 to 2026-03-09. Which days it is for is not known';
  for (const action of ['audit', 'gaps']) {
    const text = await audit({ action });
    expect(text).toContain(said);
    expect(text).not.toContain('is after end_on');
    expect(text).not.toContain('calls workable');
  }
});

it('keeps a day with leave asked for that has no end', async () => {
  records['/timeoff/leaves'] = [{ ...leave, approved: null, start_on: FRIDAY, finish_on: null }];
  expect(await audit({ format: 'table' })).toContain(`${FRIDAY}  workday`);
});

it('gives a weekend without data as the reason for skipping it', async () => {
  joined = null;
  serve();
  const text = await callText(await connect(registerAttendanceTool), 'factorial_attendance', {
    ...{ action: 'log_range', employee_id: 2, start_on: DAYS[1], end_on: DAYS[4] },
    segments: [{ clock_in: '09:00', clock_out: '17:00' }],
  });
  expect(text).toMatch(/Skipping 2 days:\n +2 weekend$/m);
});

it.each([null, 'unread', '09/03/2026', '2026-03-06'])(
  'keeps every day when the first one is %s',
  async first => {
    joined = first;
    const text = await audit();
    expect(text).toContain('contract data for 2 of 5 days');
    expect(text).not.toContain('left out here');
  }
);

it('says it of one day, and of a range that is all before', async () => {
  joined = '2026-03-07';
  expect(await audit()).toContain(LEFT('1 day', '2026-03-07'));
  joined = '2026-03-09';
  const text = await audit({ end_on: DAYS[2] });
  expect(text).toContain('days: none.');
  expect(text).toContain('(no day to compare)');
  expect(text).toContain(LEFT('3 days'));
  expect(await audit({ employee_id: undefined, employee_ids: [2], end_on: DAYS[2] })).toContain(
    'days: none\n'
  );
});

it('keeps them in the prompts that ask for days by date', async () => {
  serve();
  const client = await connect(registerAttendancePrompts);
  const promptText = async (name: string, args: Record<string, string>) => {
    const { messages } = await client.getPrompt({ name, arguments: args });
    return (messages[0].content as { text: string }).text;
  };
  const filled = await promptText('attendance_fill_days', {
    employee_id: '2',
    days: JSON.stringify([{ date: FRIDAY, segments: '09:00-17:00' }]),
  });
  expect(filled).toContain(`${FRIDAY}  workday`);
  expect(filled).toContain('they may not have worked there on the days before it');
  joined = '2026-03-20';
  serve();
  const today = await promptText('attendance_today', {
    employee_id: '2',
    segments: '09:00-17:00',
  });
  expect(today).toMatch(/Today 2026-03-1[123] for/);
});
