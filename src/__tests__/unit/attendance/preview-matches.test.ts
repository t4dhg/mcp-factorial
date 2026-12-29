/** What a preview of an attendance write shows is what is then written */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearResolvedNames } from '../../../attendance/identity.js';
import { clearCache } from '../../../api.js';
import { registerAttendanceTool } from '../../../tools/attendance.js';
import { callText, connect } from '../../helpers/stand-in.js';
import openFixture from '../../fixtures/open-shifts.json' with { type: 'json' };
import shiftsFixture from '../../fixtures/shifts.json' with { type: 'json' };

type Body = Record<string, unknown>;
let open: Body[];
let writes: Array<{ path: string; body: Body }>;
/** Fields the stand-in ignores, as Factorial does with one it does not take */
let ignored: string[];
/** Values the stand-in answers whatever was sent */
let answered: Body;
let client: Awaited<ReturnType<typeof connect>>;

const openShift = (id: string, date: string, time: string): Body => ({
  ...openFixture.data[0],
  id,
  employee_id: '2',
  date,
  clock_in: `2000-01-01T${time}:00.000Z`,
});
const call = (args: Body) => callText(client, 'factorial_attendance', { employee_id: 2, ...args });
const tokenOf = (text: string) => /confirmation_token: ([0-9a-f]{32})/.exec(text)?.[1];

beforeEach(async () => {
  clearCache();
  clearResolvedNames();
  open = [];
  writes = [];
  ignored = [];
  answered = {};
  vi.stubEnv('FACTORIAL_API_KEY', 'test-key');
  vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '');
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2027-01-15T12:00:00Z'));
  vi.stubGlobal('fetch', (input: string, init?: RequestInit) => {
    const path = new URL(input).pathname.replace(/^.*\/resources/, '');
    const json = (body: unknown) => Promise.resolve(Response.json(body));
    if (init?.method && init.method !== 'GET') {
      const body = JSON.parse(String(init.body)) as Body;
      writes.push({ path, body });
      const saved = Object.fromEntries(Object.entries(body).filter(([k]) => !ignored.includes(k)));
      return json({
        ...shiftsFixture.data[0],
        ...saved,
        ...answered,
        id: '900',
        request_type: 'create_shift',
      });
    }
    if (path === '/employees/employees/2') return json({ id: '2', full_name: 'Person 2' });
    if (path === '/attendance/shifts/77') return json({ ...shiftsFixture.data[0], id: '77' });
    if (path === '/attendance/open_shifts') return json({ data: open });
    return json({ data: [] });
  });
  client = await connect(registerAttendanceTool);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('a declared clock_out', () => {
  const out = { action: 'clock_out', date: '2027-01-15', time: '06:00' };

  it('names the shift it closes, and keeps the day the shift began on', async () => {
    open = [openShift('801', '2027-01-14', '22:00')];
    const preview = await call(out);
    expect(preview).toContain('closing shift 801, open since 2027-01-14 22:00');
    await call({ ...out, confirmation_token: tokenOf(preview) });
    expect(writes).toEqual([
      { path: '/attendance/shifts/801', body: { date: '2027-01-14', clock_out: '06:00' } },
    ]);
  });

  it.each([
    ['another shift', () => openShift('802', '2027-01-15', '05:00')],
    ['the same shift with another start', () => openShift('801', '2027-01-14', '23:00')],
  ])('writes nothing when %s is open by the time it is confirmed', async (_, now) => {
    open = [openShift('801', '2027-01-14', '22:00')];
    const preview = await call(out);
    open = [now()];
    const answer = await call({ ...out, confirmation_token: tokenOf(preview) });
    expect(answer).toContain('The plan changed');
    expect(writes).toEqual([]);
  });

  it('asks which one when several are open, also for the own record', async () => {
    vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '2');
    open = [
      openShift('803', '2027-01-15', '09:00'),
      openShift('802', '2027-01-15', '05:00'),
      openShift('801', '2027-01-14', '22:00'),
    ];
    const preview = await call(out);
    expect(preview).toContain('closing shift 802, open since 2027-01-15 05:00. Other shifts are');
    expect(writes).toEqual([]);
    await call({ ...out, confirmation_token: tokenOf(preview) });
    expect(writes.map(w => w.path)).toEqual(['/attendance/shifts/802']);
  });

  it('writes nothing when the shift that the preview named was closed since, on the own record', async () => {
    vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '2');
    open = [openShift('801', '2027-01-14', '22:00'), openShift('802', '2027-01-15', '05:00')];
    const preview = await call(out);
    open.pop();
    const answer = await call({ ...out, confirmation_token: tokenOf(preview) });
    expect(answer).toContain('closing shift 801');
    expect(writes).toEqual([]);
  });

  it.each([
    ['06:00', false],
    ['06:01', true],
  ])('of a shift opened the day before at %s is written: %s', async (began, written) => {
    vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '2');
    open = [openShift('801', '2027-01-14', began)];
    const answer = await call(out);
    expect(writes).toHaveLength(written ? 1 : 0);
    if (!written) expect(answer).toContain('24 hours or more after open shift 801');
  });
});

const DETAILS = {
  observations: 'Inventory count',
  location_type: 'business_trip',
  workplace_id: 5,
  half_day: 'end_of_day',
  workable: false,
  reference_date: '2027-01-13',
};
const clocking = { observations: 'Inventory count', location_type: 'office', workplace_id: 5 };
const day = { date: '2027-01-14', clock_in: '09:00', clock_out: '13:00' };

describe('a preview', () => {
  it.each<[string, Body]>([
    ['create', { ...day, ...DETAILS }],
    ['update', { id: 77, ...DETAILS }],
    ['clock_in', clocking],
    ['clock_out', clocking],
    ['clock_in', { ...clocking, date: '2027-01-14', time: '09:00' }],
    ['clock_out', { ...clocking, date: '2027-01-14', time: '13:00' }],
    ['create_edit_request', { ...day, reason: 'Forgot', observations: 'Inventory count' }],
  ])('of %s shows every value that is sent', async (action, args) => {
    open = [openShift('801', '2027-01-14', '08:00')];
    const preview = await call({ action, ...args });
    expect(writes).toEqual([]);
    await call({ action, ...args, confirmation_token: tokenOf(preview) });
    expect(writes).toHaveLength(1);
    for (const [field, value] of Object.entries(writes[0].body)) {
      // `now` is an instant and is shown as a clock; `source` is always "api"
      if (field === 'now' || field === 'source') continue;
      expect(preview, field).toContain(String(value));
    }
    for (const value of Object.values(args)) expect(preview).toContain(String(value));
  });

  it.each<[string, Body]>([
    ['log_range', { start_on: '2027-01-14', end_on: '2027-01-14' }],
    ['log_days', { days: [{ date: '2027-01-14', segments: [day] }] }],
    ['create_edit_request', { ...day, reason: 'Forgot' }],
  ])('of %s names what it does not write', async (action, args) => {
    const text = await call({ action, segments: [day], ...args, ...DETAILS });
    expect(text).toContain(
      `Not written, ${action} does not take it: reference_date, location_type, workplace_id, half_day, workable.`
    );
  });
});

it.each(['clock_in', 'clock_out'])('%s names what it does not write', async action => {
  const args = { action, half_day: 'end_of_day', workable: false, reference_date: '2027-01-14' };
  const note = `Not written, ${action} does not take it: reference_date, half_day, workable.`;
  const preview = await call(args);
  expect(preview).toContain(note);
  expect(await call({ ...args, confirmation_token: tokenOf(preview) })).toContain(note);
});

it('a bulk result names what was not written', async () => {
  const args = {
    action: 'log_days',
    days: [{ date: '2027-01-14', segments: [day] }],
    workable: true,
  };
  const preview = await call(args);
  const result = await call({ ...args, confirmation_token: tokenOf(preview) });
  expect(result).toContain('Wrote 1 of 1');
  expect(result).toContain('log_days does not take it: workable.');
});

describe('the answer to a write', () => {
  const declared = { date: '2027-01-14', time: '13:00' };
  it.each<[string, Body, string]>([
    ['create', { ...day, ...DETAILS }, 'workable'],
    ['create', { ...day, ...DETAILS }, 'clock_out'],
    ['update', { id: 77, ...day, ...DETAILS }, 'half_day'],
    ['update', { id: 77, ...day, ...DETAILS }, 'date'],
    ['clock_in', clocking, 'workplace_id'],
    ['clock_in', { ...clocking, ...declared }, 'clock_in'],
    ['clock_out', { ...clocking, ...declared }, 'clock_out'],
    ['create_edit_request', { ...day, reason: 'Forgot' }, 'reason'],
  ])('of %s %j is compared: %s', async (action, args, field) => {
    open = [openShift('801', '2027-01-14', '08:00')];
    const write = async () => {
      const preview = await call({ action, ...args });
      return call({ action, ...args, confirmation_token: tokenOf(preview) });
    };
    ignored = [field];
    expect(await write()).toContain(`does not show the value given for: ${field}.`);
    ignored = [];
    expect(await write()).not.toContain('does not show');
    expect(writes).toHaveLength(2);
  });

  it('may spell or write a value in another way', async () => {
    vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '2');
    answered = {
      half_day: 'beginning_of_day',
      clock_in: '09:00:00',
      clock_out: '2000-01-01T13:00:00.000Z',
    };
    const args = { action: 'create', ...day, half_day: 'beggining_of_day' };
    expect(await call(args)).not.toContain('does not show');
    answered = { clock_in: '10:00' };
    const offset = { ...args, clock_in: '2027-01-14T09:00:00+00:00' };
    expect(await call(offset)).not.toContain('does not show');
  });
});

it('refuses a date-time on a day that does not exist', async () => {
  const text = await call({ action: 'update', id: 77, clock_in: '2026-02-30T09:00:00+01:00' });
  expect(text).toContain('with an offset on a day that exists at clock_in');
  expect(text).not.toContain('confirmation_token');
});

it('takes a leap day', async () => {
  expect(await call({ action: 'create', ...day, date: '2024-02-29' })).toMatch(
    /confirmation_token/
  );
});

it.each([
  ['create', { ...day, observations: 'a'.repeat(501) }],
  ['update', { id: 77, reference_date: '2027-02-30' }],
  ['create', { ...day, reference_date: '2026-02-29' }],
  ['clock_in', { observations: 'a'.repeat(501) }],
])('%s gives no token for what cannot be sent', async (action, args) => {
  expect(await call({ action, ...args })).toMatch(/^Error: (observations|reference_date): /);
});
