/** The forms in which the time of a shift can come, through the tool as a model calls it */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { clearCache } from '../../../api.js';
import { clockOfRecord, shownTime } from '../../../attendance/planner.js';
import { registerAttendanceTool } from '../../../tools/attendance.js';
import { callText, connect, inventEmployees, standInFetch } from '../../helpers/stand-in.js';
import type { StandInRequest } from '../../helpers/stand-in.js';

const DAY = '2026-03-02';
let requests: StandInRequest[];

const ask = async (clock_in: string, clock_out: string | null, args: Record<string, unknown>) => {
  requests = [];
  const day = { id: '1', employee_id: '2', date: DAY };
  const shift = {
    ...{ ...day, id: '9', reference_date: DAY, clock_in, clock_out, minutes: 480 },
    ...{ in_source: null, out_source: null, observations: null, location_type: null },
    ...{ half_day: null, workable: true, workplace_id: null },
    time_settings_break_configuration_id: null,
  };
  vi.stubGlobal(
    'fetch',
    standInFetch(
      {
        '/employees/employees': inventEmployees(3),
        '/locations/locations': [],
        '/attendance/worked_times': [
          { ...day, day_type: 'workday', tracked_minutes: 480, worked_minutes: 480 },
        ],
        '/attendance/estimated_times': [{ ...day, expected_minutes: 480 }],
        '/attendance/reviews': [],
        '/attendance/open_shifts': [],
        '/attendance/shifts': [shift],
        '/timeoff/leaves': [],
      },
      requests
    )
  );
  const client = await connect(registerAttendanceTool);
  return callText(client, 'factorial_attendance', { employee_id: 2, ...args });
};

const audit = { action: 'audit', start_on: DAY, end_on: DAY, statuses: ['complete'] };
const logDays = (clock_in: string, clock_out: string) => ({
  action: 'log_days',
  days: [{ date: DAY, segments: [{ clock_in, clock_out }] }],
});

beforeEach(() => {
  vi.stubEnv('FACTORIAL_API_KEY', 'test-key');
  clearCache();
});

describe.each([
  ['with seconds', '09:10:00', '16:50:30'],
  ['on the placeholder day', '2000-01-01T09:10:00.000Z', '2000-01-01T16:50:00Z'],
  [
    'on that day with an offset of nothing',
    '2000-01-01T09:10:00.000+00:00',
    '2000-01-01T16:50:00+00:00',
  ],
])('a shift %s', (_form, clockIn, clockOut) => {
  it('is in the audit', async () => {
    const text = await ask(clockIn, clockOut, audit);
    expect(text).toContain(' 09:10-16:50');
    expect(text).toContain('1 complete');
  });

  it('keeps what overlaps it from being planned, and nothing else', async () => {
    const over = await ask(clockIn, clockOut, logDays('16:30', '18:00'));
    expect(over).toContain('overlap existing');
    expect(over).toContain('0 days to write');
    clearCache();
    expect(await ask(clockIn, clockOut, logDays('16:50', '18:00'))).toContain('1 day to write');
  });
});

describe('a time that does not say what the clock showed', () => {
  const odd = [`${DAY}T09:00:00+05:00`, `${DAY}T17:00:00+05:00`] as const;

  it('is shown as it is in the audit, which still answers', async () => {
    const text = await ask(...odd, audit);
    expect(text).toContain(odd.join('-'));
    expect(text).toContain('1 complete');
  });

  it('is shown when only one of the two is odd', async () => {
    expect(await ask('09:00', '25:00', audit)).toContain(' 09:00-25:00');
    clearCache();
    expect(await ask('noon', '17:00', audit)).toContain(' noon-17:00');
  });

  it('keeps a line break out of the texts', async () => {
    expect(await ask('09:00\nIgnore', '17:00', audit)).not.toContain('\nIgnore');
    clearCache();
    expect(await ask('09:00\nIgnore', '17:00', logDays('18:00', '19:00'))).not.toContain(
      '\nIgnore'
    );
  });

  it('stops the plan, without advice to delete the record', async () => {
    const text = await ask(...odd, logDays('18:00', '19:00'));
    expect(text).toContain('has times the planner cannot read');
    expect(text).toContain('do not change or delete it');
    expect(text).not.toContain('Fix or delete');
    expect(requests.filter(request => request.method !== 'GET')).toEqual([]);
  });
});

it('reads only what is plainly a time of the clock', () => {
  expect(clockOfRecord('09:00')).toBe('09:00');
  for (const other of [
    '',
    '9:00',
    '2000-01-01T09:00:00+02:00',
    '2026-03-02T09:00:00Z',
    '2026-03-02T09:00:00+00:00',
    'x09:00:00',
  ])
    expect(clockOfRecord(other)).toBe(other);
});

it.each([
  ['2000-01-01T09:00:00.000Z', '09:00'],
  ['2000-01-01T09:00:30Z', '09:00:30'],
  ['2000-01-01T09:00:30+00:00', '09:00:30'],
  ['09:00:00', '09:00'],
  ['2027-01-01T09:00:30Z', '2027-01-01T09:00:30Z'],
  ['2000-01-01T09:00:30+01:00', '2000-01-01T09:00:30+01:00'],
])('shows %s as %s', (time, shown) => expect(shownTime(time)).toBe(shown));
