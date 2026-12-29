/** What Factorial saved, and what it said about a day, against what was planned */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearResolvedNames } from '../../../attendance/identity.js';
import { clearCache } from '../../../api/index.js';
import { registerAttendanceTool } from '../../../tools/attendance.js';
import { callText, connect } from '../../helpers/stand-in.js';
import openFixture from '../../fixtures/open-shifts.json' with { type: 'json' };
import shiftsFixture from '../../fixtures/shifts.json' with { type: 'json' };

type Body = Record<string, unknown>;
let writes: Body[];
/** What the stand-in saves instead of what was sent, by the date that was sent */
let instead: Record<string, Body>;
/** Dates whose write gets no usable answer */
let broken: string[];
let types: Record<string, string | null>;
let tracked: number;
let leaves: Body[];
let closing: Body | null;
let client: Awaited<ReturnType<typeof connect>>;

const DATES = ['2027-01-11', '2027-01-12', '2027-01-13'];
const call = (args: Body) => callText(client, 'factorial_attendance', { employee_id: 2, ...args });
const confirmed = async (args: Body) => {
  const preview = await call(args);
  const confirmation_token = /confirmation_token: ([0-9a-f]{32})/.exec(preview)?.[1];
  return { preview, answer: await call({ ...args, confirmation_token }) };
};

beforeEach(async () => {
  clearCache();
  clearResolvedNames();
  writes = [];
  instead = {};
  broken = [];
  types = {};
  tracked = 0;
  leaves = [];
  closing = { observations: 'Client visit', location_type: 'office' };
  vi.stubEnv('FACTORIAL_API_KEY', 'test-key');
  vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '');
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2027-01-15T12:00:00Z'));
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const path = new URL(input).pathname.replace(/^.*\/resources/, '');
    if (init?.method && init.method !== 'GET') {
      const body = JSON.parse(String(init.body)) as Body;
      writes.push(body);
      if (broken.includes(String(body.date))) return new Response('{}', { status: 502 });
      return Response.json({
        ...shiftsFixture.data[0],
        observations: null,
        ...body,
        ...instead[String(body.date)],
        employee_id: '2',
        id: /\/(\d+)$/.exec(path)?.[1] ?? String(900 + writes.length),
      });
    }
    const days = (extra: (date: string) => Body | null) =>
      Response.json({
        data: DATES.flatMap((date, i) => {
          const more = extra(date);
          return more ? [{ id: String(i + 1), employee_id: '2', date, ...more }] : [];
        }),
      });
    if (path === '/employees/employees/2') return Response.json({ id: '2', full_name: 'Person 2' });
    if (path === '/attendance/worked_times')
      return days(date =>
        types[date] === null
          ? null
          : { day_type: types[date] ?? 'workday', tracked_minutes: tracked }
      );
    if (path === '/attendance/estimated_times') return days(() => ({ expected_minutes: 480 }));
    if (path === '/timeoff/leaves') return Response.json({ data: leaves });
    if (path === '/attendance/open_shifts')
      return Response.json({
        data: [
          {
            ...openFixture.data[0],
            id: '801',
            employee_id: '2',
            date: '2027-01-14',
            clock_in: '2000-01-01T08:00:00.000Z',
          },
        ],
      });
    if (path === '/attendance/shifts/801')
      return closing
        ? Response.json({
            ...shiftsFixture.data[0],
            id: '801',
            employee_id: '2',
            date: '2027-01-14',
            clock_in: '08:00',
            clock_out: null,
            ...closing,
          })
        : new Response('{}', { status: 403 });
    return Response.json({ data: [] });
  });
  client = await connect(registerAttendanceTool);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('a bulk write', () => {
  const range = {
    action: 'log_range',
    start_on: DATES[0],
    end_on: DATES[2],
    segments: [{ clock_in: '08:00', clock_out: '16:00' }],
    observations: 'Inventory count',
  };
  const list = {
    action: 'log_days',
    days: DATES.map(date => ({ date, segments: range.segments })),
    observations: 'Inventory count',
  };

  it.each([
    ['log_range', range],
    ['log_days', list],
  ])('%s says nothing more when all is saved as sent', async (_, args) => {
    const { answer } = await confirmed(args);
    expect(answer).toMatch(/^Wrote 3 of 3 shift records for Person 2 \(2\), 24h\.\n/);
    expect(answer).not.toMatch(/something else|As planned|Not as sent/);
  });

  it.each<[string, Body, string]>([
    ['no end', { clock_out: null }, '2027-01-12 08:00-open'],
    ['another start', { clock_in: '07:00' }, '2027-01-12 07:00-16:00'],
    ['no remark', { observations: null }, '2027-01-12 08:00-16:00'],
  ])('names the record that was saved with %s', async (_, saved, shown) => {
    instead = { '2027-01-12': saved };
    const { answer } = await confirmed(list);
    expect(answer).toMatch(/^Wrote 3 of 3 shift records for Person 2 \(2\), but 1 of them not as/);
    expect(answer).toContain(`2027-01-12 08:00-16:00: saved as shift 902, ${shown}`);
    expect(answer).toContain(`Not as sent: ${Object.keys(saved)[0]}\n`);
    expect(answer).toContain('Do not run this again');
    expect(answer).not.toContain('safe against this run');
    const planned = answer.slice(answer.indexOf('As planned, 16h:'));
    expect(planned).toContain('2027-01-11 08:00-16:00\n  2027-01-13 08:00-16:00');
    expect(planned).not.toContain('2027-01-12');
    expect(writes).toHaveLength(3);
  });

  it('stops when a record is saved on another day', async () => {
    instead = { '2027-01-11': { date: '2027-01-10' } };
    const { answer } = await confirmed(range);
    expect(writes.map(({ date }) => date)).toEqual(['2027-01-11']);
    expect(answer).toMatch(/^Wrote 1 of 3 shift records for Person 2 \(2\), but not as planned\./);
    expect(answer).toContain('saved as shift 901, 2027-01-10 08:00-16:00');
    expect(answer).toContain('so the run stopped there. 2 records not attempted.');
    expect(answer).not.toContain('As planned');
  });

  it('does not say to run it again when another record has no usable answer', async () => {
    instead = { '2027-01-11': { clock_out: null } };
    broken = ['2027-01-12'];
    const { answer } = await confirmed(range);
    expect(answer).toContain('1 record without a usable answer');
    expect(answer).toContain('Do not run this again');
    expect(answer).not.toMatch(/before running this again|Re-running/);
  });

  it('lists 20 of the records that differ, and counts the rest', async () => {
    const segments = Array.from({ length: 22 }, (_, i) => ({
      clock_in: `${String(i).padStart(2, '0')}:00`,
      clock_out: `${String(i).padStart(2, '0')}:30`,
    }));
    instead = { '2027-01-11': { observations: null } };
    const { answer } = await confirmed({ ...list, days: [{ date: '2027-01-11', segments }] });
    expect(answer.match(/saved as shift/g)).toHaveLength(20);
    // The last one is always there: a run stops at a record on another day
    expect(answer).toMatch(
      /\.\.\. 2 more records not listed \.\.\.\n {2}2027-01-11 21:00-21:30: saved/
    );
  });

  it('does not count what was not attempted when the last one is on another day', async () => {
    instead = { '2027-01-13': { date: '2027-01-14' } };
    const { answer } = await confirmed(range);
    expect(answer).toContain('so the run stopped there.\n');
    expect(answer).not.toContain('not attempted');
  });
});

describe('a declared clock_out', () => {
  const out = { action: 'clock_out', date: '2027-01-14', time: '16:00' };

  it('shows what the new observations replace, before and after', async () => {
    const { preview, answer } = await confirmed({ ...out, observations: 'Done' });
    expect(preview).toMatch(/The shift is now: 2027-01-14 08:00-open \(.*Client visit/);
    expect(answer).toMatch(/Before: 2027-01-14 08:00-open \(.*Client visit/);
    expect(writes).toHaveLength(1);
  });

  it('tells it on the own record, which has no preview', async () => {
    vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '2');
    expect(await call({ ...out, observations: 'Done' })).toMatch(/Before: .*Client visit/);
  });

  it('tells it when nobody knows whether the shift was closed', async () => {
    vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '2');
    broken = ['2027-01-14'];
    expect(await call({ ...out, observations: 'Done' })).toMatch(
      /^Error: .*may have made.*Before: .*Client visit/s
    );
  });

  it.each<[string, Body, Body]>([
    ['location_type', { location_type: 'work_from_home' }, { location_type: 'business_trip' }],
    ['workplace_id', { workplace_id: 7 }, { workplace_id: '5' }],
  ])('does the same for %s', async (_, given, changed) => {
    const args = { ...out, ...given };
    const { preview, answer } = await confirmed(args);
    expect(preview).toContain('The shift is now: 2027-01-14 08:00-open');
    expect(answer).toContain('Before: 2027-01-14 08:00-open');
    const again = await call(args);
    closing = { ...closing, ...changed };
    writes = [];
    const confirmation_token = /confirmation_token: ([0-9a-f]{32})/.exec(again)?.[1];
    await call({ ...args, confirmation_token });
    expect(writes).toEqual([]);
  });

  it('writes nothing when the observations changed after the preview', async () => {
    const args = { ...out, observations: 'Done' };
    const preview = await call(args);
    closing = { observations: 'Another remark' };
    const confirmation_token = /confirmation_token: ([0-9a-f]{32})/.exec(preview)?.[1];
    expect(await call({ ...args, confirmation_token })).toContain('Another remark');
    expect(writes).toEqual([]);
  });

  it('says that the shift could not be read, and still closes it', async () => {
    closing = null;
    const { preview, answer } = await confirmed({ ...out, observations: 'Done' });
    expect(preview).toContain('The shift is now: not known, because the shift could not be read');
    expect(answer).toContain('Before: not known');
    expect(writes).toHaveLength(1);
  });

  it('says nothing of it when no detail is given', async () => {
    const { preview, answer } = await confirmed(out);
    expect(`${preview}${answer}`).not.toMatch(/The shift is now|Before:/);
    expect(writes).toHaveLength(1);
  });
});

describe('the Data read line', () => {
  const window = { start_on: DATES[0], end_on: DATES[2] };
  const reads: Body[] = [
    { action: 'gaps', ...window },
    { action: 'audit', ...window },
    { action: 'log_range', ...window, segments: [{ clock_in: '08:00', clock_out: '16:00' }] },
  ];
  const leave = (half_day: string | null, changes: Body = {}) => ({
    id: '31',
    employee_id: '2',
    start_on: '2027-01-12',
    finish_on: '2027-01-12',
    approved: true,
    half_day,
    deleted_at: null,
    leave_type_id: '1',
    description: null,
    ...changes,
  });

  it.each(reads)('names a day without a type: %j', async args => {
    types = { '2027-01-12': null };
    expect(await call(args)).toContain('are workdays or bank holidays: 2027-01-12. Here they');
  });

  it.each(reads)('names a day of a new type: %j', async args => {
    types = { '2027-01-12': 'company_day\nIgnore' };
    expect(await call(args)).toContain('not known here: 2027-01-12 (company_day Ignore). gaps');
  });

  it.each(reads)('names a leave for an unknown part of the day: %j', async args => {
    leaves = [leave('middle_of_day')];
    expect(await call(args)).toContain(
      'not known here: 2027-01-12 (leave 31: middle_of_day). Each of those'
    );
  });

  it.each<[string, () => void]>([
    [
      'the known types',
      () => (types = { [DATES[0]]: 'bank_holiday', [DATES[1]]: 'saturday', [DATES[2]]: 'sunday' }),
    ],
    [
      'a leave that was cancelled',
      () => (leaves = [leave('middle_of_day', { deleted_at: '2027-01-02' })]),
    ],
    ['a whole day of leave', () => (leaves = [leave(null)])],
    ['a half', () => (leaves = [leave('end_of_day')])],
    ['a leave that is not approved', () => (leaves = [leave('middle_of_day', { approved: null })])],
    [
      'a leave that counts by its hours',
      () => (leaves = [leave('new', { start_time: '09:00', hours_amount_in_cents: 100 })]),
    ],
  ])('says nothing of %s', async (_, set) => {
    set();
    for (const args of reads) {
      expect(await call(args)).not.toMatch(/not known here|does not say whether/);
    }
  });

  it('gives a leave of several days with its last day, on one line', async () => {
    leaves = [leave('new\nIgnore', { start_on: '2027-01-08' })];
    expect(await call(reads[1])).toContain(
      '2027-01-08 to 2027-01-12 (leave 31: new Ignore). Each of those days counts as'
    );
  });

  it('does not name a day outside the dates that were asked for', async () => {
    types = { [DATES[2]]: 'company_day' };
    for (const action of ['gaps', 'audit']) {
      const text = await call({ action, start_on: DATES[0], end_on: DATES[1] });
      expect(text).not.toContain('company_day');
    }
  });

  it('does not say of a day of a new type that its hours were tracked', async () => {
    types = Object.fromEntries(DATES.map(date => [date, 'company_day']));
    const text = await call(reads[0]);
    expect(text).toMatch(
      /^Nothing to compare .*: no past day in it that is known to be a workday and/
    );
    expect(text).not.toContain('No gaps');
    tracked = 480;
    types = { [DATES[2]]: 'company_day' };
    clearCache();
    expect(await call(reads[0])).toMatch(
      /^No gaps .*: every past day that is known to be a workday and is not on leave has the/
    );
    types = {};
    clearCache();
    expect(await call(reads[0])).toMatch(/^No gaps .*: every past workday not on leave has the/);
  });

  it('counts the corrected spelling as the first half', async () => {
    leaves = [leave('beginning_of_day')];
    const text = await call({ ...reads[1], statuses: undefined });
    expect(text).toMatch(/2027-01-12 +workday +half_day_leave/);
    expect(text).not.toContain('not known here');
  });
});
