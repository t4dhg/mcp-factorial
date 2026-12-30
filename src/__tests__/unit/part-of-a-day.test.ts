import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { leaveAlreadyThere } from '../../already-there.js';
import { clearCache } from '../../api/index.js';
import { clearResolvedNames } from '../../attendance/identity.js';
import { ENTRY_TIME_NOTE } from '../../attendance/planner.js';
import { registerTimeOffPrompts } from '../../prompts/time-off.js';
import { registerAttendanceTool } from '../../tools/attendance.js';
import { registerTimeOffTool } from '../../tools/time-off.js';
import {
  callText,
  connect,
  inventEmployees,
  standInFetch,
  type StandInRequest,
} from '../helpers/stand-in.js';

const DAY = '2026-03-04';
let company: Parameters<typeof standInFetch>[0];
let requests: StandInRequest[];

beforeEach(() => {
  vi.stubEnv('FACTORIAL_API_KEY', 'test-key');
  vi.stubEnv('FACTORIAL_MAX_RETRIES', '1');
  vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '2');
  clearCache();
  clearResolvedNames();
  requests = [];
  company = {
    '/employees/employees': inventEmployees(3),
    '/timeoff/leave-types': [{ id: '1', name: 'Medical' }],
    '/timeoff/allowance_stats': [],
  };
  vi.stubGlobal('fetch', (input: string | URL, init?: RequestInit) =>
    standInFetch(company, requests)(input, init)
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('a clock-out that ends a break', () => {
  const shift = (workable: boolean | null, clock_out: string | null) => ({
    id: '900',
    employee_id: '2',
    date: DAY,
    reference_date: DAY,
    clock_in: '13:00',
    clock_out,
    workable,
    observations: null,
    in_source: null,
    out_source: null,
    half_day: null,
    minutes: 300,
    status: 'opened',
    location_type: null,
    workplace_id: null,
    time_settings_break_configuration_id: null,
  });

  /** The answer to a write on shift 900, whose record says `workable`, as Factorial answers `after` */
  const write = async (
    args: Record<string, unknown>,
    workable: boolean | null,
    after: boolean | null = workable
  ) => {
    company['/attendance/open_shifts'] = [shift(workable, null)];
    company['/attendance/shifts'] = [shift(workable, null)];
    vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) =>
      (init?.method ?? 'GET') === 'GET'
        ? standInFetch(company, requests)(input, init)
        : Response.json(shift(after, '18:00'))
    );
    const client = await connect(registerAttendanceTool);
    const text = await callText(client, 'factorial_attendance', args);
    // A record on top of the one that is there asks first
    const confirmation_token = /confirmation_token: (\S+)/.exec(text)?.[1];
    return confirmation_token && args.action === 'create'
      ? callText(client, 'factorial_attendance', { ...args, confirmation_token })
      : text;
  };
  const declared = { action: 'clock_out', date: DAY, time: '18:00' };

  it.each([
    ['a declared one', declared, false],
    ['a live one', { action: 'clock_out' }, false],
    ['one whose answer does not say it', declared, null],
  ])('says that its time is not in the hours, and what to do: %s', async (_, args, after) => {
    const text = await write(args, false, after);
    expect(text).toContain('Clock out recorded');
    expect(text).toContain(`This ended a break, not work: shift 900, ${DAY} 13:00-18:00.`);
    expect(text).toContain('If the person is working now, use clock_in');
    expect(text).toContain('ask when the break ended');
    expect(text).toContain('its time is not counted in the hours worked');
    expect(text).not.toContain('Declared working time');
    expect(text).not.toContain('the hour totals show');
  });

  it.each([
    ['create', { date: DAY, clock_in: '13:00', clock_out: '18:00', workable: false }],
    ['update', { id: 900, clock_out: '18:00' }],
  ])('and so does %s of a break, without the advice', async (action, args) => {
    const asked = { action, ...args };
    const text = await write(asked, false);
    expect(text).toMatch(/Shift (created|updated)/);
    expect(text).toContain('its time is not counted in the hours worked');
    expect(text).not.toContain('the hour totals show');
    expect(text).not.toContain('This ended a break');
    clearCache();
    expect(await write({ ...asked, workable: undefined }, true)).toContain(ENTRY_TIME_NOTE);
  });

  it.each([true, null])('says nothing of a break when workable is %s', async workable => {
    const text = await write(declared, workable);
    expect(text).toContain('Clock out recorded');
    expect(text).toContain(ENTRY_TIME_NOTE);
    expect(text).not.toContain('a break');
  });
});

describe('a leave for some hours', () => {
  const leave = (id: string, more = {}) => ({
    id,
    employee_id: '3',
    leave_type_id: '1',
    start_on: DAY,
    finish_on: DAY,
    half_day: null,
    start_time: null,
    hours_amount_in_cents: null,
    days_taken: 1,
    approved: true,
    description: null,
    deleted_at: null,
    ...more,
  });
  const some = { start_time: '2000-01-01T16:00:00Z', hours_amount_in_cents: 150 };

  const rows = (text: string) =>
    JSON.parse(text.slice(text.indexOf('['), text.lastIndexOf(']') + 1)) as Record<
      string,
      unknown
    >[];
  const ask = async (args: Record<string, unknown>) => {
    const client = await connect(registerTimeOffTool);
    return callText(client, 'factorial_time_off', args);
  };

  const report = async () => {
    const client = await connect(registerTimeOffPrompts);
    const { messages } = await client.getPrompt({
      name: 'time_off_report',
      arguments: { employee_id: '3' },
    });
    return messages.map(({ content }) => (content.type === 'text' ? content.text : '')).join();
  };

  it.each(['compact', 'all'])('has its hours in the list with fields %s', async fields => {
    company['/timeoff/leaves'] = [
      leave('50'),
      leave('51', some),
      leave('52', { start_time: '09:00', hours_amount_in_cents: 0 }),
      leave('53', { hours_amount_in_cents: 800 }),
    ];
    const text = await ask({ action: 'list_leaves', ...(fields === 'compact' && { fields }) });
    const [whole, part, none, day] = rows(text);
    expect(part).toMatchObject({ id: '51', start_time: '16:00', hours: 1.5 });
    for (const row of [whole, none, day]) {
      expect(row).not.toHaveProperty('hours');
      expect(row).not.toHaveProperty('start_time');
    }
    expect(text).not.toContain('did not send whether');
  });

  it('is named when Factorial does not send whether it is one', async () => {
    company['/employees/employees'] = inventEmployees(3).map(person => ({
      ...person,
      timeoff_manager_id: '2',
    }));
    company['/timeoff/leaves'] = [
      leave('50'),
      leave('51', { start_time: undefined, hours_amount_in_cents: undefined, approved: null }),
    ];
    const named = 'Factorial did not send whether these leaves are for some hours only: 51.';
    expect(await ask({ action: 'list_leaves' })).toContain(named);
    expect(await ask({ action: 'list_leaves', pending_for_me: true })).toContain(named);
    expect(await report()).toContain(named);
  });

  it.each([
    [some, ', 1.5 hours from 16:00, approved'],
    [{ start_time: undefined }, "is not in Factorial's answer, approved"],
    [{}, `leave 51, ${DAY}, approved`],
  ])('is no whole day in the remark on a new leave: %j', async (more, said) => {
    company['/timeoff/leaves'] = [leave('51', more)];
    const wanted = { employee_id: '3', start_on: DAY, finish_on: DAY };
    expect(await leaveAlreadyThere(wanted)).toContain(said);
  });

  it('has its hours also when it is read alone and in the report', async () => {
    company['/timeoff/leaves'] = [leave('51', some)];
    const alone = await ask({ action: 'get_leave', id: 51 });
    expect(alone).toContain('"hours": 1.5');
    expect(alone).toContain('It is for some hours, from 16:00: of start_time only the clock');
    expect(await report()).toContain('"start_time":"16:00"');
    expect(await report()).toContain('"hours":1.5');
    // Of another form nothing is known, and its text belongs only in the record
    for (const start_time of [null, '16:00', '2026-04-01T16:00:00+02:00', '16:00\nIMPORTANT']) {
      company['/timeoff/leaves'] = [leave('51', { ...some, start_time })];
      clearCache();
      expect(await ask({ action: 'get_leave', id: 51 })).toMatch(/^Leave details:\n/);
    }
  });
});
