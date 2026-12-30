/** A contract with work on a Saturday, and leave of a type that Factorial calls workable */
import { beforeEach, expect, it, vi } from 'vitest';

import { clearCache } from '../../../api.js';
import { getWorkableLeaveTypes } from '../../../api/time-off.js';
import { registerAttendanceTool } from '../../../tools/attendance.js';
import { callText, connect, inventEmployees, standInFetch } from '../../helpers/stand-in.js';

// Friday to Monday; this person works from Tuesday to Saturday
const DAYS = [
  ['2026-03-06', 'workday', 480],
  ['2026-03-07', 'saturday', 480],
  ['2026-03-08', 'sunday', 0],
  ['2026-03-09', 'workday', 0],
] as const;
let tracked: Record<string, number>;
let holiday: string | undefined;
/** Bank holidays before those days */
let earlier: string[];
let leaves: object[];
let types: object[] | undefined;
let signedOff: string[];
/** Other values of the row with the expected hours of a day */
let estimates: Record<string, object>;
let asked: { path: string }[];

const SEGMENTS = [{ clock_in: '09:00', clock_out: '17:00' }];
const ask = async (action: string, more: object = {}) => {
  clearCache();
  const row = (date: string, i: number) => ({ id: String(i + 1), employee_id: '2', date });
  vi.stubGlobal(
    'fetch',
    standInFetch(
      {
        '/employees/employees': inventEmployees(3),
        '/locations/locations': [],
        '/attendance/worked_times': [
          ...DAYS,
          ...earlier.map(day => [day, 'bank_holiday'] as const),
        ].map(([date, day_type], i) => ({
          ...row(date, i),
          day_type: date === holiday ? 'bank_holiday' : day_type,
          tracked_minutes: tracked[date] ?? 0,
        })),
        '/attendance/estimated_times': DAYS.map(([date, , expected_minutes], i) => ({
          ...row(date, i),
          expected_minutes,
          time_unit: 'minute',
          ...estimates[date],
        })),
        '/attendance/reviews': signedOff.map(row),
        '/attendance/shifts': [],
        '/timeoff/leaves': leaves,
        ...(types && { '/timeoff/leave-types': types }),
      },
      asked
    )
  );
  const window = { employee_id: 2, start_on: DAYS[0][0], end_on: DAYS[3][0] };
  const client = await connect(registerAttendanceTool);
  return callText(client, 'factorial_attendance', { action, ...window, ...more });
};

const leave = (more: object) => ({
  ...{ id: '7', employee_id: '2', leave_type_id: '5', approved: true, deleted_at: null },
  ...{ start_on: '2026-03-06', finish_on: '2026-03-06', description: null },
  ...{ half_day: null, start_time: null, hours_amount_in_cents: null },
  ...more,
});

beforeEach(() => {
  tracked = {};
  leaves = [];
  types = [{ id: '5', name: 'Away', workable: true }];
  signedOff = [];
  asked = [];
  estimates = {};
  holiday = undefined;
  earlier = [];
  vi.stubEnv('FACTORIAL_API_KEY', 'test-key');
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-03-10T12:00:00Z') });
  return () => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  };
});

it('names a Saturday that lacks hours, and only the free weekend day is one', async () => {
  const text = await ask('audit');
  expect(text).toContain('workday expected 16h');
  expect(text).toContain('days: 2 missing, 1 weekend, 1 not_workable');
  expect(text).toMatch(/2026-03-07\s+saturday\s+missing\s+expected 8h/);
  expect(text).not.toMatch(/2026-03-08\s+sunday/);
});

it.each([
  [480, 'complete'],
  [240, 'short'],
  [600, 'over'],
])('judges %s minutes on it as %s', async (minutes, status) => {
  tracked = { '2026-03-07': minutes };
  expect(await ask('audit', { format: 'table' })).toMatch(
    new RegExp(`2026-03-07\\s+saturday\\s+${status} `)
  );
});

it('names it for several people too', async () => {
  const text = await ask('audit', { employee_id: undefined, employee_ids: [2] });
  expect(text).toContain('Days missing: 2026-03-06, 2026-03-07.');
});

it('has it in gaps, with the call that can write it', async () => {
  const text = await ask('gaps');
  expect(text).toContain('2 days with missing hours');
  expect(text).toContain('16h in total');
  expect(text).toContain('Use log_range with the same dates and your daily segments to fill them.');
  tracked = { '2026-03-06': 480 };
  const one = await ask('gaps');
  expect(one).toContain('1 day with missing hours');
  expect(one).toContain('Use log_range');
  tracked['2026-03-07'] = 480;
  expect(await ask('gaps')).toContain('No gaps');
});

it('does not send a signed-off one to log_days', async () => {
  signedOff = ['2026-03-07'];
  const text = await ask('gaps');
  expect(text).toMatch(/2026-03-07 .*signed off/);
  expect(text).not.toContain('on a weekend here');
});

const WRITTEN =
  'The contract expects hours on a weekend here, so the pattern is written on it too: ';

it('is written by log_range, which names it, and the free weekend day is not', async () => {
  const text = await ask('log_range', { segments: SEGMENTS });
  expect(text).toContain('2 days to write');
  expect(text).toContain(`${WRITTEN}2026-03-07. Put a day that was not worked in exclude_dates.`);
  expect(text).toMatch(/\n {4}2026-03-06 09:00-17:00\n {4}2026-03-07 09:00-17:00\n/);
  expect(text).toMatch(/\n {4}1 weekend\n/);
  // Named by date in the call, so there is no need to name them again
  const days = [{ date: '2026-03-07', segments: SEGMENTS }];
  const chosen = await ask('log_days', { days });
  expect(chosen).toContain('1 day to write');
  expect(chosen).not.toContain(WRITTEN);
});

it.each([
  ['excluded by the caller (2026-03-07)', () => undefined, ['2026-03-07']],
  ['signed off in Factorial', () => (signedOff = ['2026-03-07']), []],
  ['bank holiday (2026-03-07)', () => (holiday = '2026-03-07'), []],
  [
    'approved leave (2026-03-07)',
    () => (leaves = [leave({ start_on: '2026-03-07', finish_on: '2026-03-07' })]),
    [],
  ],
  [
    'half-day leave',
    () =>
      (leaves = [
        leave({ start_on: '2026-03-07', finish_on: '2026-03-07', half_day: 'end_of_day' }),
      ]),
    [],
  ],
  [
    'whose expected hours are not known',
    () =>
      (estimates = {
        '2026-03-07': { expected_minutes: 0, time_unit: 'half_day', estimated_half_days: 1 },
      }),
    [],
  ],
])('is skipped by log_range as another workday is: %s', async (why, set, exclude_dates) => {
  set();
  const text = await ask('log_range', { segments: SEGMENTS, exclude_dates });
  expect(text).toContain('1 day to write');
  expect(text).toContain(why);
  expect(text).not.toContain(WRITTEN);
});

it('warns when it has the hours already', async () => {
  tracked = { '2026-03-07': 480 };
  expect(await ask('log_range', { segments: SEGMENTS })).toContain('2026-03-07 already counts 8h');
});

it('counts it among the workdays when nothing is missing', async () => {
  tracked = { '2026-03-06': 480, '2026-03-07': 480 };
  // The count is told only when the hours of some day are not known
  estimates = { '2026-03-09': { time_unit: 'half_day', estimated_half_days: 2 } };
  expect(await ask('gaps')).toContain('2 of 3 past workdays');
  estimates['2026-03-07'] = { expected_minutes: 0 };
  expect(await ask('gaps')).toContain('1 of 2 past workdays');
});

it('names one with leave for a part of it only as such', async () => {
  leaves = [leave({ start_on: '2026-03-07', finish_on: '2026-03-07', half_day: 'end_of_day' })];
  const text = await ask('gaps');
  expect(text).toMatch(/2026-03-07 .*missing 4h/);
  expect(text).not.toContain('on a weekend here');
});

it('says that the hours of one counted in half days are not known', async () => {
  const half = { expected_minutes: 0, time_unit: 'half_day', estimated_half_days: 1 };
  estimates = { '2026-03-07': half };
  const text = await ask('audit', { format: 'table' });
  expect(text).toMatch(/2026-03-07\s+saturday\s+no_contract_data/);
  expect(text).toContain('0 expected minutes for 2026-03-07,');
  holiday = '2026-03-07';
  expect(await ask('audit')).not.toContain('0 expected minutes for');
  holiday = undefined;
  estimates = { '2026-03-07': { ...half, estimated_half_days: 0 } };
  expect(await ask('audit', { format: 'table' })).toMatch(/2026-03-07\s+saturday\s+weekend/);
});

it('is no gap with a whole day of leave', async () => {
  leaves = [leave({ start_on: '2026-03-07', finish_on: '2026-03-07' })];
  expect(await ask('gaps')).toContain('1 day with missing hours');
  expect(await ask('audit', { format: 'table' })).toMatch(/2026-03-07\s+saturday\s+on_leave/);
});

const WORKABLE = 'Leave of a type that Factorial calls workable';

it.each(['audit', 'gaps', 'log_range'])(
  '%s names approved leave of a workable type',
  async action => {
    const more = action === 'log_range' ? { segments: SEGMENTS } : {};
    const deleted_at = '2026-03-01T00:00:00Z';
    const others = [{ approved: null }, { leave_type_id: '6' }, { deleted_at }];
    leaves = [leave({}), ...others.map((other, i) => leave({ id: String(i + 8), ...other }))];
    const text = await ask(action, more);
    expect(text).toContain(
      `${WORKABLE}, which can be work somewhere else: 2026-03-06 (leave 7). It counts as leave here, so the hours that it covers`
    );
    types = [{ id: '5', name: 'Away', workable: false }];
    expect(await ask(action, more)).not.toContain(WORKABLE);
    types = undefined;
    expect(await ask(action, more)).toContain('Data read');
  }
);

it('says it under the person in an audit of several', async () => {
  leaves = [leave({})];
  expect(await ask('audit', { employee_id: undefined, employee_ids: [2] })).toContain(WORKABLE);
});

it('reads the types only when leave is approved', async () => {
  leaves = [leave({ approved: null })];
  await ask('audit');
  expect(asked.map(({ path }) => path)).not.toContain('/timeoff/leave-types');
  leaves = [leave({})];
  await ask('audit');
  expect(asked.map(({ path }) => path)).toContain('/timeoff/leave-types');
});

it('does not wait for the types longer than some seconds', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', () => new Promise(() => undefined));
  clearCache();
  const types = getWorkableLeaveTypes(Promise.resolve([leave({}) as never]));
  await vi.advanceTimersByTimeAsync(5_000);
  expect(await types).toEqual(new Set());
});

it.each([
  ['06/01/2027', '2026-3-6', '2026-03-06 ', '2026-03-06..2026-03-09'],
  // A real day, of another year
  ['2025-03-06'],
])('refuses to leave out what is no day of the range: %s', async (...wrong) => {
  const exclude_dates = ['2026-03-09', ...wrong];
  const text = await ask('log_range', { segments: SEGMENTS, exclude_dates });
  const named = wrong.map(date => JSON.stringify(date)).join('; ');
  const no = wrong.length > 1 ? 'are no days' : 'is no day';
  expect(text).toContain(`Error: exclude_dates has ${named}, which ${no} of this range`);
  expect(text).toContain('Nothing was written');
  expect(text).not.toContain('confirmation_token');
  // Nothing of the days was read either
  expect(asked.map(({ path }) => path)).not.toContain('/attendance/shifts');
  const right = await ask('log_range', { segments: SEGMENTS, exclude_dates: ['2026-03-09'] });
  expect(right).toContain('excluded by the caller (2026-03-09)');
  expect(right).toContain('confirmation_token');
});

it('names a bank holiday that log_days would write on, and binds the token to it', async () => {
  const days = [
    { date: '2026-03-06', segments: SEGMENTS },
    { date: '2026-03-07', segments: SEGMENTS },
  ];
  const before = await ask('log_days', { days });
  expect(before).not.toContain('Bank holidays');
  // One that nothing is written on
  holiday = '2026-03-08';
  const around = [days[0], { date: '2026-03-09', segments: SEGMENTS }];
  expect(await ask('log_days', { days: around })).not.toContain('Bank holidays');
  holiday = '2026-03-06';
  expect(await ask('log_days', { days })).toContain(
    'Bank holidays among these days: 2026-03-06. Check that the person worked on them.'
  );
  // Every one of them, because the records above can stand as one run of days
  earlier = [1, 2, 3, 4, 5].map(day => `2026-03-0${day}`);
  const all = [...earlier.map(date => ({ date, segments: SEGMENTS })), ...days];
  expect(await ask('log_days', { days: all })).toContain(
    `Bank holidays among these days: ${[...earlier, holiday].join('; ')}. Check`
  );
  earlier = [];
  const token = /confirmation_token: (\S+)/.exec(before)?.[1];
  const refused = await ask('log_days', { days, confirmation_token: token });
  expect(refused).toContain('Bank holidays among these days');
  expect(refused).not.toContain('Wrote');
});

it('reads a leave whose dates have a time', async () => {
  leaves = [leave({ start_on: '2026-03-06T00:00:00Z', finish_on: '2026-03-07T00:00:00Z' })];
  types = [{ id: '5', name: 'Away', workable: false }];
  expect(await ask('audit')).toContain('2 on_leave');
  expect(await ask('log_range', { segments: SEGMENTS })).toContain('approved leave (2026-03-06');
  expect(await ask('gaps')).not.toContain('Error');
  // For some hours of one day
  leaves = [
    leave({
      start_on: '2026-03-06T00:00:00Z',
      finish_on: '2026-03-06T00:00:00Z',
      start_time: '09:00',
      hours_amount_in_cents: 200,
    }),
  ];
  expect(await ask('log_days', { days: [{ date: '2026-03-06', segments: SEGMENTS }] })).toContain(
    '2h from 09:00'
  );
});
