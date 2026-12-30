import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearCache } from '../../../api.js';
import { registerAttendanceTool } from '../../../tools/attendance.js';
import {
  callText,
  connect,
  inventEmployees,
  standInFetch,
  type StandInRequest,
} from '../../helpers/stand-in.js';

/**
 * A day of 23 or 25 hours in the zone of this computer. In Santiago midnight
 * itself is skipped in spring, so a day counted with local hours is lost or
 * comes twice.
 */
const CHANGES = [
  ['Europe/Madrid', '2026-03-27', ['27', '30', '31']],
  ['Europe/Madrid', '2026-10-23', ['23', '26', '27']],
  ['America/Santiago', '2026-09-04', ['04', '07', '08']],
  ['America/Santiago', '2026-04-03', ['03', '06', '07']],
  ['Pacific/Auckland', '2026-09-25', ['25', '28', '29']],
] as const;

/** Friday to Tuesday, with the change on the Sunday or in the night before it */
function fiveDays(friday: string) {
  return ['workday', 'saturday', 'sunday', 'workday', 'workday'].map((day_type, i) => {
    const day = String(Number(friday.slice(8)) + i).padStart(2, '0');
    const date = `${friday.slice(0, 8)}${day}`;
    const expected_minutes = day_type === 'workday' ? 480 : 0;
    return { id: date, employee_id: '2', date, day_type, expected_minutes, tracked_minutes: 0 };
  });
}

describe('a week in which the clocks change', () => {
  const requests: StandInRequest[] = [];

  beforeEach(() => {
    vi.stubEnv('FACTORIAL_API_KEY', 'test-key');
    vi.useFakeTimers({ now: new Date('2026-12-01T09:00:00Z'), toFake: ['Date'] });
    requests.length = 0;
    clearCache();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  function serve(days: ReturnType<typeof fiveDays>) {
    vi.stubGlobal(
      'fetch',
      standInFetch(
        {
          '/employees/employees': inventEmployees(2),
          '/attendance/worked_times': days,
          '/attendance/estimated_times': days,
          '/attendance/shifts': [],
          '/attendance/open_shifts': [],
          '/attendance/reviews': [],
          '/timeoff/leaves': [],
        },
        requests
      )
    );
  }

  it.each(CHANGES)('gets each workday once in %s from %s', async (zone, start_on, written) => {
    vi.stubEnv('TZ', zone);
    // Without this the test proves nothing: the days have to differ in length here
    const midnight = (day: number) => new Date(2026, Number(start_on.slice(5, 7)) - 1, day);
    const first = Number(start_on.slice(8));
    const hours = (Number(midnight(first + 4)) - Number(midnight(first))) / 3_600_000;
    expect([95, 97]).toContain(hours);

    const days = fiveDays(start_on);
    serve(days);
    const client = await connect(registerAttendanceTool);
    const window = { employee_id: 2, start_on, end_on: days[4].date };
    const audit = await callText(client, 'factorial_attendance', {
      action: 'audit',
      format: 'table',
      ...window,
    });
    for (const { date } of days) expect(audit.split(`\n  ${date} `)).toHaveLength(2);

    const entry = {
      action: 'log_range',
      ...window,
      segments: [{ clock_in: '02:15', clock_out: '10:15' }],
    };
    const preview = await callText(client, 'factorial_attendance', entry);
    const confirmation_token = /confirmation_token\W+([\w-]{8,})/.exec(preview)?.[1];
    await callText(client, 'factorial_attendance', { ...entry, confirmation_token });
    const sent = requests.filter(({ method }) => method === 'POST').map(({ body }) => body);
    expect(sent).toEqual(
      written.map(day =>
        expect.objectContaining({
          date: `${start_on.slice(0, 8)}${day}`,
          clock_in: '02:15',
          clock_out: '10:15',
        })
      )
    );
  });

  // 02:15 on the day in spring on which the clocks go from 02:00 to 03:00
  it.each([
    ['Europe/Madrid', '2026-03-27', '2026-03-29'],
    ['Pacific/Auckland', '2026-09-25', '2026-09-27'],
  ])('sends the hour that %s skips as it was given', async (zone, friday, date) => {
    vi.stubEnv('TZ', zone);
    expect(new Date(`${date}T02:15`).getHours()).toBe(3);
    serve(fiveDays(friday));
    const client = await connect(registerAttendanceTool);
    const shift = { clock_in: '02:15', clock_out: '10:15' };
    const entry = { action: 'log_days', employee_id: 2, days: [{ date, segments: [shift] }] };
    const preview = await callText(client, 'factorial_attendance', entry);
    const confirmation_token = /confirmation_token\W+([\w-]{8,})/.exec(preview)?.[1];
    await callText(client, 'factorial_attendance', { ...entry, confirmation_token });
    const sent = requests.filter(({ method }) => method === 'POST').map(({ body }) => body);
    expect(sent).toEqual([expect.objectContaining({ date, ...shift })]);
  });
});
