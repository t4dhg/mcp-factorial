/** Shifts whose time of the day is not known, and days that were not asked for */
import { beforeEach, expect, it, vi } from 'vitest';

import { clearCache } from '../../../api.js';
import { registerAttendanceTool } from '../../../tools/attendance.js';
import {
  callText,
  connect,
  inventEmployees,
  standInFetch,
  type StandInRequest,
} from '../../helpers/stand-in.js';

const EVE = '2026-03-02';
const DAY = '2026-03-03';
type Times = {
  date: string;
  clock_in: string | null;
  clock_out: string | null;
  workable?: boolean;
};

let requests: StandInRequest[] = [];
const sent = () => requests.filter(({ method }) => method !== 'GET');

const ask = async (args: Record<string, unknown>, shifts: Times[] = [], tracked = 0) => {
  clearCache();
  // What a Factorial that ignores the dates of a request would send
  const days = ['2026-02-27', EVE, DAY, '2026-03-04'].map((date, i) => ({
    ...{ id: String(i + 1), employee_id: '2', date, day_type: 'workday', expected_minutes: 480 },
    ...{ tracked_minutes: tracked, worked_minutes: tracked },
  }));
  vi.stubGlobal(
    'fetch',
    standInFetch(
      {
        '/employees/employees': inventEmployees(3),
        '/locations/locations': [],
        '/attendance/worked_times': days,
        '/attendance/estimated_times': days,
        '/attendance/reviews': [],
        '/timeoff/leaves': [],
        '/attendance/shifts': shifts.map((shift, i) => ({
          ...{
            id: String(i + 1),
            employee_id: '2',
            reference_date: shift.date,
            workable: true,
            ...shift,
          },
          ...{ in_source: null, out_source: null, observations: null, location_type: null },
          ...{ half_day: null, workplace_id: null, minutes: 60 },
          time_settings_break_configuration_id: null,
        })),
      },
      requests
    )
  );
  const client = await connect(registerAttendanceTool);
  return callText(client, 'factorial_attendance', { employee_id: 2, ...args });
};
const early = {
  action: 'log_days',
  days: [{ date: DAY, segments: [{ clock_in: '01:00', clock_out: '03:00' }] }],
};
const tokenIn = (text: string) => /confirmation_token[^0-9a-f]*([0-9a-f]{8,})/.exec(text)?.[1];

beforeEach(() => {
  requests = [];
  vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
});

it.each<[string, Times]>([
  [
    'with an offset',
    { date: EVE, clock_in: `${EVE}T22:00:00+01:00`, clock_out: `${DAY}T02:00:00+01:00` },
  ],
  ['with an end past 24:00', { date: EVE, clock_in: '22:00', clock_out: '26:00' }],
  ['without a start', { date: DAY, clock_in: null, clock_out: '02:00' }],
])('names a shift %s that the records may overlap', async (_what, shift) => {
  const text = await ask(early, [shift]);
  expect(text).toContain('1 day to write');
  expect(text).toContain(
    `cannot be read: ${shift.date} ${shift.clock_in ?? '?'}-${shift.clock_out}. The records may overlap`
  );
  // The token of a preview without that shift is not good when there is one
  const without = await ask(early);
  expect(without).not.toContain('cannot be read');
  const confirmation_token = tokenIn(without);
  expect(confirmation_token).toBeDefined();
  expect(await ask({ ...early, confirmation_token }, [shift])).toContain('cannot be read');
  expect(sent()).toEqual([]);
  // And it is good when nothing changed
  await ask({ ...early, confirmation_token: tokenIn(text) }, [shift]);
  expect(sent()).toHaveLength(1);
});

it('gives no sum of a day that holds one', async () => {
  const known = { date: DAY, clock_in: '09:00', clock_out: '10:00' };
  expect(await ask(early, [known], 60)).toContain('09:00-10:00; 3h in all with the new records');
  const text = await ask(early, [known, { date: DAY, clock_in: null, clock_out: '18:00' }], 60);
  expect(text).toContain(`${DAY} has 09:00-10:00`);
  expect(text).not.toContain('in all with the new records');
});

it('names an open one of the day before once', async () => {
  const text = await ask(early, [{ date: EVE, clock_in: 'late', clock_out: null }]);
  expect(text.split(`${EVE} late-open`)).toHaveLength(2);
  expect(text).not.toContain('is still open');
});

it('does not name one of another day, nor one that is read', async () => {
  const text = await ask(early, [
    { date: '2026-03-04', clock_in: null, clock_out: null },
    { date: EVE, clock_in: '09:00:00', clock_out: '17:00:00' },
  ]);
  expect(text).toContain('1 day to write');
  expect(text).not.toContain('cannot be read');
});

it('shows since when a shift is open on the clock', async () => {
  const open = { date: DAY, clock_in: '2000-01-01T09:10:00.000Z', clock_out: null };
  const text = await ask({ action: 'gaps', start_on: DAY, end_on: DAY }, [open]);
  expect(text).toContain(`Shifts without a clock-out: ${DAY} from 09:10.`);
});

it('does not call an open break a shift without a clock-out', async () => {
  const open = { date: DAY, clock_in: '13:00:00', clock_out: null, workable: false };
  const text = await ask({ action: 'gaps', start_on: DAY, end_on: DAY }, [open]);
  expect(text).toContain(`Breaks without an end: ${DAY} from 13:00`);
  expect(text).not.toContain('without a clock-out');
});

it('finds missing hours only on the days that were asked for', async () => {
  const text = await ask({ action: 'gaps', start_on: EVE, end_on: DAY });
  expect(text).toContain(EVE);
  expect(text).toContain(DAY);
  expect(text).toContain('16h');
  expect(text).not.toContain('2026-02-27');
  expect(text).not.toContain('2026-03-04');
});
