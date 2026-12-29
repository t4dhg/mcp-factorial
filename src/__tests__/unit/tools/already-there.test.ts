import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { clearCache } from '../../../api/index.js';
import { registerAttendanceTool } from '../../../tools/attendance.js';
import { registerTimeOffTool } from '../../../tools/time-off.js';
import {
  callText,
  connect,
  inventEmployees,
  standInFetch,
  type StandInRequest,
} from '../../helpers/stand-in.js';

const shift = (id: string, date: string, clock_in: string | null, clock_out: string | null) => ({
  id,
  employee_id: '2',
  date,
  clock_in,
  clock_out,
  minutes: 60,
  reference_date: date,
  in_source: 'api',
  out_source: 'api',
  observations: null,
  location_type: null,
  half_day: null,
  workable: true,
  workplace_id: null,
  time_settings_break_configuration_id: null,
});
const leave = (id: string, start_on: string, finish_on: string, more = {}) => ({
  id,
  employee_id: '2',
  leave_type_id: '1',
  start_on,
  finish_on,
  half_day: null,
  description: null,
  approved: null,
  deleted_at: null,
  ...more,
});

const SHIFTS = '/attendance/shifts';
const LEAVES = '/timeoff/leaves';

let client: Client;
let records: Record<string, Array<{ id: string } & Record<string, unknown>>>;
let requests: StandInRequest[];
/** Paths whose list cannot be read */
let broken: string[];

beforeEach(async () => {
  vi.stubEnv('FACTORIAL_API_KEY', 'test-key');
  vi.stubEnv('FACTORIAL_MAX_RETRIES', '1');
  clearCache();
  requests = [];
  broken = [];
  records = { '/employees/employees': inventEmployees(3), [SHIFTS]: [], [LEAVES]: [] };
  const read = standInFetch(records, requests);
  vi.stubGlobal('fetch', (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (broken.some(path => url.includes(path)) && (init?.method ?? 'GET') === 'GET')
      return Promise.resolve(Response.json({ errors: ['No'] }, { status: 403 }));
    if (init?.method !== 'POST') return read(input, init);
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    const path = url.includes(SHIFTS) ? SHIFTS : LEAVES;
    const saved = path === SHIFTS ? shift('90', '', null, null) : leave('90', '', '');
    const record = { ...saved, ...body, id: String(90 + records[path].length) };
    records[path].push(record);
    return Promise.resolve(Response.json(record, { status: 201 }));
  });
  client = await connect(registerAttendanceTool, registerTimeOffTool);
});

afterEach(async () => {
  await client.close();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const createShift = (more: Record<string, unknown> = {}) =>
  callText(client, 'factorial_attendance', {
    action: 'create',
    employee_id: 2,
    date: '2026-03-03',
    clock_in: '09:00',
    clock_out: '17:00',
    ...more,
  });
const createLeave = (more: Record<string, unknown> = {}) =>
  callText(client, 'factorial_time_off', {
    action: 'create',
    employee_id: 2,
    leave_type_id: 1,
    start_on: '2026-03-03',
    finish_on: '2026-03-05',
    ...more,
  });
const tokenIn = (text: string) => /confirmation_token: (\S+)/.exec(text)?.[1];

it.each([
  ['the same hours', shift('5', '2026-03-03', '09:00', '17:00'), '2026-03-03 09:00-17:00'],
  ['an hour of it', shift('5', '2026-03-03', '16:00', '18:00'), '2026-03-03 16:00-18:00'],
  ['last night', shift('5', '2026-03-02', '22:00', '09:30'), '2026-03-02 22:00-09:30'],
  ['open on that day', shift('5', '2026-03-03', '16:00', null), '2026-03-03 16:00-open'],
  [
    'written on a placeholder day',
    shift('5', '2026-03-03', '2000-01-01T16:00:00Z', '2000-01-01T18:00:00Z'),
    '2026-03-03 16:00-18:00',
  ],
])('names a shift in the way of a new one: %s', async (_, existing, line) => {
  records[SHIFTS].push(existing);
  const preview = await createShift();
  expect(preview).toContain(
    `There is already a shift at that time: shift 5, ${line}. The new one does not replace it.`
  );
  expect(await createShift({ confirmation_token: tokenIn(preview) })).toMatch(
    /^Shift created .*\n\nThere is already a shift at that time: shift 5/
  );
});

it.each([
  ['before it', shift('5', '2026-03-03', '07:00', '09:00')],
  ['after it', shift('5', '2026-03-03', '17:00', '18:00')],
  ['the day before', shift('5', '2026-03-02', '09:00', '17:00')],
  ['the next day', shift('5', '2026-03-04', '09:00', '17:00')],
  ['open the next day', shift('5', '2026-03-04', '09:00', null)],
  ['without a length, before it', shift('5', '2026-03-03', '08:00', '08:00')],
  ['of somebody else', { ...shift('5', '2026-03-03', '09:00', '17:00'), employee_id: '3' }],
])('says nothing of a shift that is not in the way: %s', async (_, existing) => {
  records[SHIFTS].push(existing);
  expect(await createShift()).not.toContain('already');
});

it('sees the next morning for a shift that ends then, and the whole day for one without hours', async () => {
  records[SHIFTS].push(shift('5', '2026-03-04', '05:00', '08:00'));
  expect(await createShift({ clock_in: '22:00', clock_out: '06:00' })).toContain('shift 5');
  expect(await createShift({ clock_in: '22:00', clock_out: '05:00' })).not.toContain('already');
  records[SHIFTS].push(shift('6', '2026-03-03', '20:00', '21:00'));
  expect(await createShift({ clock_out: undefined })).toContain('shift 6');
});

it('asks again when a shift appeared after the preview, so a repeated call does not write twice', async () => {
  const token = tokenIn(await createShift());
  // The first call was saved, but its answer was lost
  records[SHIFTS].push(shift('7', '2026-03-03', '09:00', '17:00'));
  const again = await createShift({ confirmation_token: token });
  expect(again).toContain('The plan changed');
  expect(again).toContain('shift 7');
  expect(records[SHIFTS]).toHaveLength(1);
});

it('names the leaves that share a day with a new one', async () => {
  records[LEAVES].push(
    leave('1', '2026-02-20', '2026-03-03', { approved: true }),
    leave('2', '2026-03-05', '2026-03-05', { half_day: 'end_of_day' }),
    leave('3', '2026-03-06', '2026-03-07'),
    leave('4', '2026-03-01', '2026-03-02'),
    leave('5', '2026-03-04', '2026-03-04', { approved: false }),
    leave('6', '2026-03-04', '2026-03-04', { deleted_at: '2026-03-01' }),
    leave('7', '2026-03-04', '2026-03-04', { employee_id: '3' })
  );
  expect((await createLeave()).split('\n\n')[0]).toBe(
    'Leave created for "Person 2" (employee 2). There are already 2 leaves at that time: ' +
      'leave 1, 2026-02-20 to 2026-03-03, approved; ' +
      'leave 2, 2026-03-05 to 2026-03-05, half a day (end_of_day), pending. ' +
      'The new one does not replace them.'
  );
});

it('says so when the same leave is created a second time', async () => {
  expect(await createLeave()).toMatch(/^Leave created for "Person 2" \(employee 2\):/);
  expect(await createLeave()).toContain('There is already a leave at that time: leave 90,');
});

it.each([
  ['start', 'end_of_day', false],
  ['finish', 'beggining_of_day', false],
  ['start', 'beggining_of_day', true],
  ['finish', 'end_of_day', true],
  ['all_day', 'end_of_day', true],
])('a new half day (%s) beside %s is on top of it: %s', async (half_day, existing, named) => {
  records[LEAVES].push(leave('1', '2026-03-03', '2026-03-03', { half_day: existing }));
  const text = await createLeave({ finish_on: '2026-03-03', half_day });
  expect(text.includes('already')).toBe(named);
});

it.each([
  ['open since yesterday', shift('5', '2026-03-02', '22:00', null), {}, '2026-03-02 22:00-open'],
  ['no start on that day', shift('5', '2026-03-03', null, '10:00'), {}, '2026-03-03 ?-10:00'],
  [
    'a new one with an offset',
    shift('5', '2026-03-03', '07:00', '08:00'),
    { clock_in: '2026-03-03T17:00:00+01:00', clock_out: '2026-03-03T18:00:00+01:00' },
    '2026-03-03 07:00-08:00',
  ],
  [
    'a new one with an offset after a night',
    shift('5', '2026-03-02', '22:00', '10:00'),
    { clock_in: '2026-03-03T09:00:00Z', clock_out: '2026-03-03T18:00:00Z' },
    '2026-03-02 22:00-10:00',
  ],
  [
    'a new one with an offset into the next day',
    shift('5', '2026-03-04', '01:00', '02:00'),
    { clock_in: '2026-03-03T22:00:00Z', clock_out: '2026-03-04T06:00:00Z' },
    '2026-03-04 01:00-02:00',
  ],
  [
    'a new one that starts with an offset and ends the next day',
    shift('5', '2026-03-04', '01:00', '02:00'),
    { clock_in: '2026-03-03T22:00:00+01:00', clock_out: '06:00' },
    '2026-03-04 01:00-02:00',
  ],
  [
    'a night, and no start on the next day',
    shift('5', '2026-03-04', null, '05:00'),
    { clock_in: '22:00', clock_out: '06:00' },
    '2026-03-04 ?-05:00',
  ],
  [
    'open since yesterday, and a new one with an offset',
    shift('5', '2026-03-02', '22:00', null),
    { clock_in: '2026-03-03T09:00:00Z', clock_out: '2026-03-03T18:00:00Z' },
    '2026-03-02 22:00-open',
  ],
  [
    'an end that cannot be read',
    shift('5', '2026-03-03', '07:00', 'later'),
    {},
    '2026-03-03 07:00-later',
  ],
  [
    'a new one without a start',
    shift('5', '2026-03-03', '07:00', '08:00'),
    { clock_in: undefined },
    '2026-03-03 07:00-08:00',
  ],
])('says that the times do not tell: %s', async (_, existing, more, line) => {
  records[SHIFTS].push(existing);
  const preview = await createShift(more);
  expect(preview).toContain(
    `There may already be a shift at that time, the times do not tell: shift 5, ${line}.`
  );
  expect(preview).not.toContain('is already');
});

it.each([
  ['a day shift of the day before', shift('5', '2026-03-02', '09:00', '17:00')],
  ['one of the day before without a start', shift('5', '2026-03-02', null, '17:00')],
  ['the next day', shift('5', '2026-03-04', '09:00', '17:00')],
])('leaves out what cannot meet a time with an offset: %s', async (_, existing) => {
  records[SHIFTS].push(existing);
  expect(
    await createShift({ clock_in: '2026-03-03T17:00:00+01:00', clock_out: undefined })
  ).not.toContain('already');
});

it('compares a shift without a length, and a new one without an end', async () => {
  records[SHIFTS] = [shift('6', '2026-03-03', '09:00', '09:00')];
  expect(await createShift({ clock_out: '09:00' })).toContain('is already a shift');
  expect(await createShift({ clock_in: '08:00', clock_out: '09:00' })).not.toContain('already');
  // A new one without an end takes the rest of its day, not the next one
  records[SHIFTS] = [shift('7', '2026-03-04', '01:00', '02:00')];
  expect(await createShift({ clock_out: undefined })).not.toContain('already');
});

it('names the sure ones and all of the possible ones', async () => {
  records[SHIFTS].push(
    shift('5', '2026-03-03', '16:00:00', '18:00:00'),
    shift('6', '2026-03-03', null, '10:00'),
    shift('7', '2026-03-02', '22:00', null)
  );
  const text = await createShift();
  expect(text).toContain('already a shift at that time: shift 5, 2026-03-03 16:00:00-18:00:00.');
  expect(text).toContain(
    'the times do not tell: shift 6, 2026-03-03 ?-10:00; shift 7, 2026-03-02 22:00-open.'
  );
});

it('does not write another shift than the one of the preview', async () => {
  const token = tokenIn(await createShift());
  const text = await createShift({ clock_out: '18:00', confirmation_token: token });
  expect(text).toContain('arguments differ');
  expect(records[SHIFTS]).toEqual([]);
});

it('shows the plan again when what is there could be read only one of the two times', async () => {
  const token = tokenIn(await createShift());
  broken = [SHIFTS];
  const text = await createShift({ confirmation_token: token });
  expect(text).toContain('what is there could be read only one of the two times');
  expect(await createShift({ confirmation_token: tokenIn(text) })).toMatch(/^Shift created/);
});

it('waits five seconds and one request for each read, then writes', async () => {
  vi.stubEnv('FACTORIAL_MAX_RETRIES', '3');
  const answer = globalThis.fetch;
  let reads = 0;
  vi.stubGlobal('fetch', (input: string, init?: RequestInit) => {
    if ((init?.method ?? 'GET') !== 'GET' || !/shifts|leaves/.test(String(input)))
      return answer(input, init);
    reads++;
    return new Promise(() => {});
  });
  vi.useFakeTimers();
  try {
    const leaveText = createLeave();
    await vi.advanceTimersByTimeAsync(5000);
    expect(await leaveText).toMatch(
      /^Leave created.*could not be read: look at the list of leaves/
    );
    const shiftText = createShift();
    await vi.advanceTimersByTimeAsync(5000);
    expect(await shiftText).toContain('could not be read: look at the list of shifts');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reads).toBe(2);
  } finally {
    vi.useRealTimers();
  }
});

it('does not repeat a read that failed', async () => {
  vi.stubEnv('FACTORIAL_MAX_RETRIES', '3');
  const answer = globalThis.fetch;
  let reads = 0;
  let shiftReads = 0;
  vi.stubGlobal('fetch', (input: string, init?: RequestInit) => {
    if ((init?.method ?? 'GET') !== 'GET') return answer(input, init);
    if (String(input).includes(LEAVES)) reads++;
    if (String(input).includes(SHIFTS)) shiftReads++;
    if (!/shifts|leaves/.test(String(input))) return answer(input, init);
    return Promise.resolve(Response.json({}, { status: 503 }));
  });
  expect(await createLeave()).toMatch(/^Leave created.*could not be read/);
  expect(reads).toBe(1);
  expect(await createShift()).toContain('could not be read');
  expect(shiftReads).toBe(1);
});

it('says so when the dates of a leave are not written as dates', async () => {
  records[LEAVES].push(leave('1', '2026-03-03', '2026-03-03'));
  expect(await createLeave({ start_on: '2026-3-3' })).toContain('could not be read');
  expect(await createLeave({ finish_on: '2026-3-5' })).toContain('could not be read');
});

it('writes and says so when what is there cannot be read', async () => {
  broken = [SHIFTS, LEAVES];
  expect(await createShift()).toContain('Whether there is already a shift at that time could not');
  expect(await createLeave()).toMatch(/^Leave created.*already a leave at that time could not/);
});

it('reads only the days and the person that matter', async () => {
  await createShift();
  await createLeave();
  const query = (path: string) => requests.find(r => r.path === path)?.query;
  expect(query(SHIFTS)?.get('start_on')).toBe('2026-03-02');
  expect(query(SHIFTS)?.get('end_on')).toBe('2026-03-04');
  expect(query(SHIFTS)?.getAll('employee_ids[]')).toEqual(['2']);
  expect(query(LEAVES)?.get('from')).toBe('2026-03-03');
  expect(query(LEAVES)?.get('to')).toBe('2026-03-05');
});
