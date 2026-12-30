import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import shiftsFixture from '../../fixtures/shifts.json' with { type: 'json' };
import openShifts from '../../fixtures/open-shifts.json' with { type: 'json' };
import {
  buildBackfillPlan,
  formatPlanPreview,
  planFingerprint,
  type DayFacts,
  type PlanFacts,
} from '../../../attendance/planner.js';
import { clearCache } from '../../../api.js';
import { clearResolvedNames } from '../../../attendance/identity.js';
import { registerAttendanceTool } from '../../../tools/attendance.js';
import { installUnusedArguments } from '../../../tools/unused-arguments.js';
import {
  callText,
  connect,
  inventEmployees,
  standInFetch,
  type StandInRequest,
} from '../../helpers/stand-in.js';

const facts = (days: Record<string, Partial<DayFacts>>, more: Partial<PlanFacts> = {}) => ({
  today: '2026-03-31',
  days: new Map(
    Object.entries(days).map(([date, day]) => [
      date,
      { day_type: 'workday', expected_minutes: 480, tracked_minutes: 0, ...day },
    ])
  ),
  shifts: [],
  leaves: new Map(),
  reviews: new Set<string>(),
  ...more,
});

/** What log_days shows for 09:00-17:00 on each of the days */
function preview(given: PlanFacts, changes = {}) {
  const request = {
    mode: 'days' as const,
    employee_id: 2,
    days: [...given.days.keys()].map(date => ({
      date,
      segments: [{ clock_in: '09:00', clock_out: '17:00' }],
    })),
    ...changes,
  };
  const plan = buildBackfillPlan(request, given);
  const text = formatPlanPreview(
    plan,
    { id: 2, name: 'P' },
    { start: '2026-03-02', end: '2026-03-31' },
    request
  );
  return { text, plan, token: planFingerprint(2, plan.writes, undefined, plan) };
}

const UNLIKE = 'would not hold the hours that are expected';
const COUNTED = 'Factorial already counts more hours on these days';

describe('the hours that a plan would leave on a day', () => {
  it('are named where they are more or less than is expected, by the expected hours', () => {
    const { text } = preview(
      facts({
        '2026-03-02': {},
        '2026-03-03': { expected_minutes: 510 },
        '2026-03-04': { expected_minutes: 495 },
        '2026-03-05': { expected_minutes: 465 },
        '2026-03-06': { expected_minutes: 360 },
        '2026-03-13': { expected_minutes: 360, tracked_minutes: 10 },
      })
    );
    expect(text).toContain(`With the new records, 3 of these days ${UNLIKE}`);
    expect(text).toContain('    8h30 expected, 8h in all: 2026-03-03\n');
    expect(text).toContain('    6h expected, 8h to 8h10 in all: 2026-03-06, 2026-03-13\n');
  });

  it('keep more and less apart for the same expected hours', () => {
    const { text } = preview(
      facts({
        '2026-03-02': { expected_minutes: 540 },
        '2026-03-03': { expected_minutes: 540, tracked_minutes: 120 },
      })
    );
    expect(text).toContain('9h expected, 8h in all: 2026-03-02\n');
    expect(text).toContain('9h expected, 10h in all: 2026-03-03\n');
  });

  it('are measured against what leave leaves of the day, and not on a free day', () => {
    const leaves: PlanFacts['leaves'] = new Map([
      ['2026-03-02', 'end_of_day'],
      ['2026-03-03', '120min'],
      ['2026-03-05', 'full'],
    ]);
    const { text } = preview(
      facts(
        {
          '2026-03-02': {},
          '2026-03-03': { expected_minutes: 600 },
          '2026-03-04': { day_type: 'bank_holiday', expected_minutes: 300 },
          '2026-03-05': { expected_minutes: 300 },
          '2026-03-06': { expected_minutes: 0 },
          '2026-03-07': { day_type: 'saturday', expected_minutes: 0 },
          '2026-03-08': { day_type: 'sunday', expected_minutes: 510 },
        },
        { leaves }
      ),
      { skip_leave: false }
    );
    expect(text).toContain('4h expected, 8h in all: 2026-03-02\n');
    expect(text).toContain('2026-03-05 has');
    expect(text).not.toContain('5h expected');
    expect(text).toContain('0h expected, 8h in all: 2026-03-06\n');
    expect(text).toContain('8h30 expected, 8h in all: 2026-03-08\n');
    expect(text).toContain('3 of these days');
  });

  it('are not measured against 0 hours where leave in hours takes the whole day', () => {
    for (const cover of ['480min', '600min'] as const) {
      const { text } = preview(
        facts({ '2026-03-02': {} }, { leaves: new Map([['2026-03-02', cover]]) }),
        {
          skip_leave: false,
        }
      );
      expect(text).toContain('Approved leave on these days');
      expect(text).toContain('2026-03-02 has');
      expect(text).not.toContain(UNLIKE);
    }
  });

  it('are still measured on a day that expects none, whatever its leave', () => {
    const leaves: PlanFacts['leaves'] = new Map([['2026-03-02', '60min']]);
    const { text } = preview(facts({ '2026-03-02': { expected_minutes: 0 } }, { leaves }), {
      skip_leave: false,
    });
    expect(text).toContain('0h expected, 8h in all: 2026-03-02\n');
  });

  it('are not judged where nobody knows what is expected', () => {
    const { text, token } = preview(
      facts({
        '2026-03-02': { expected_minutes: null },
        '2026-03-03': { expected_minutes: 0, hours_not_counted: true },
        '2026-03-04': { expected_minutes: 0, day_type: 'other' },
      })
    );
    expect(text).not.toContain(UNLIKE);
    // The remark is no part of what is confirmed
    expect(preview(facts({ '2026-03-02': {}, '2026-03-03': {}, '2026-03-04': {} })).token).toBe(
      token
    );
  });

  it('are not judged on a day with an open shift', () => {
    const shifts = [{ date: '2026-03-02', clock_in: '18:00', clock_out: null }];
    const day = { expected_minutes: 540, tracked_minutes: 240 };
    const { text } = preview(facts({ '2026-03-02': day }, { shifts }));
    expect(text).toContain('2026-03-02 has 18:00-open\n');
    expect(text).not.toContain(UNLIKE);
    expect(text).not.toContain(COUNTED);
  });

  it('are one sum for a day, that of Factorial', () => {
    const shifts = [{ date: '2026-03-02', clock_in: '00:00', clock_out: '03:00' }];
    const { text } = preview(facts({ '2026-03-02': { expected_minutes: 540 } }, { shifts }));
    expect(text).toContain('2026-03-02 has 00:00-03:00\n');
    expect(text).toContain('9h expected, 8h in all: 2026-03-02');
    const same = preview(
      facts({ '2026-03-02': { expected_minutes: 540, tracked_minutes: 180 } }, { shifts })
    );
    expect(same.text).toContain('2026-03-02 has 00:00-03:00; 11h in all');
  });

  it('are listed for a month and counted beyond it', () => {
    const days = Object.fromEntries(
      [...Array(33).keys()].map(i => [
        new Date(Date.UTC(2026, 0, 5 + i)).toISOString().slice(0, 10),
        { expected_minutes: 240 },
      ])
    );
    const { text } = preview(facts(days));
    expect(text).toContain('4h expected, 8h in all: 2026-01-05, ');
    expect(text).toContain('2026-02-04 and 2 more');
  });
});

describe('hours that count for a day without a shift of that date', () => {
  it('are named before they are written again, and bind the token', () => {
    const night = facts({ '2026-03-05': { tracked_minutes: 480 } });
    const { text, token, plan } = preview(night);
    expect(plan.writes).toHaveLength(1);
    expect(text).toContain(COUNTED);
    expect(text).toContain(
      '2026-03-05 already counts 8h, and its shifts have 0h; 16h in all with the new records'
    );
    expect(text).toContain('8h expected, 16h in all: 2026-03-05');
    expect(token).not.toBe(preview(facts({ '2026-03-05': {} })).token);
  });

  it('replace the sum of the shifts with that date', () => {
    const shifts = [{ date: '2026-03-05', clock_in: '22:00', clock_out: '23:59' }];
    const { text } = preview(facts({ '2026-03-05': { tracked_minutes: 479 } }, { shifts }));
    expect(text).toContain('2026-03-05 has 22:00-23:59\n');
    expect(text).toContain('already counts 7h59, and its shifts have 1h59; 15h59 in all');
    expect(text).not.toContain('9h59');
  });

  it('are not said to be there when the shifts of the day explain them', () => {
    const shifts = [
      { date: '2026-03-05', clock_in: '18:00', clock_out: '20:00' },
      { date: '2026-03-05', clock_in: '20:00', clock_out: null },
    ];
    const explained = { '2026-03-05': { tracked_minutes: 135 } };
    expect(preview(facts(explained, { shifts })).text).not.toContain(COUNTED);
    const unplaced = [{ date: '2026-03-05', clock_in: null, clock_out: null }];
    expect(preview(facts(explained, { unplaced })).text).not.toContain(COUNTED);
  });
});

describe('clocking', () => {
  let requests: StandInRequest[];
  let shifts: Array<{ id: string } & Record<string, unknown>>;

  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-03-05T09:00:00Z'), toFake: ['Date'] });
    clearCache();
    clearResolvedNames();
    requests = [];
    shifts = [];
    vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
    vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '1');
    const open = {
      ...openShifts.data[0],
      id: '7',
      employee_id: '1',
      date: '2026-03-03',
      clock_in: '2000-01-01T09:00:00Z',
    };
    vi.stubGlobal('fetch', async (url: string | URL, init?: RequestInit) => {
      const records = {
        '/employees/employees': inventEmployees(2),
        '/attendance/open_shifts': [open],
        '/attendance/shifts': shifts,
      };
      const answer = await standInFetch(records, requests)(url, init);
      if ((init?.method ?? 'GET') === 'GET') return answer;
      const body = JSON.parse(String(init?.body)) as object;
      return Response.json({ ...shiftsFixture.data[0], id: '7', employee_id: '1', ...body });
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  const attendance = async (args: Record<string, unknown>) =>
    callText(
      await connect(server => {
        installUnusedArguments(server as unknown as Parameters<typeof installUnusedArguments>[0]);
        registerAttendanceTool(server);
      }),
      'factorial_attendance',
      args
    );
  const shift = (id: string, clock_in: string, clock_out: string) => ({
    ...shiftsFixture.data[0],
    id,
    employee_id: '1',
    date: '2026-03-03',
    clock_in: `2000-01-01T${clock_in}:00Z`,
    clock_out: `2000-01-01T${clock_out}:00Z`,
  });

  it('says that the closed shift shares its time with another, and not with itself', async () => {
    shifts = [shift('7', '09:00', '17:00'), shift('8', '14:00', '18:00')];
    const close = { action: 'clock_out', date: '2026-03-03' };
    const text = await attendance({ ...close, time: '17:00' });
    expect(text).toContain(
      'There is already a shift at that time: shift 8, 2026-03-03 14:00-18:00'
    );
    expect(text).not.toContain('shift 7, 2026-03-03');
    clearCache();
    expect(await attendance({ ...close, time: '14:00' })).not.toContain('already a shift');
  });

  it.each(['clock_in', 'clock_out'])(
    '%s records nothing when such a parameter was to choose the moment',
    async action => {
      const text = await attendance({ action, [action]: '18:00' });
      expect(text).toBe(
        `Error: ${action} does not take ${action}. ${action} would not choose the moment: the present one would be recorded. ` +
          'Give a declared moment as date (YYYY-MM-DD) and time (HH:MM), or neither to record the present one. Nothing was written.'
      );
      const declared = { action, date: '2026-03-03', time: '18:00', [action]: '18:00' };
      const other = await attendance(declared);
      expect(other).toContain(`does not take it: ${action}`);
      expect(other).not.toContain('choose the moment');
      expect(await attendance({ action: 'status', [action]: '18:00' })).not.toContain('the moment');
    }
  );
});
