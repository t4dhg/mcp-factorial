import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { leavesOnTop } from '../../../already-there.js';
import { clearCache } from '../../../api/index.js';
import { clearResolvedNames } from '../../../attendance/identity.js';
import { registerTimeOffPrompts } from '../../../prompts/time-off.js';
import { registerAttendanceTool } from '../../../tools/attendance.js';
import { registerTimeOffTool } from '../../../tools/time-off.js';
import { callText, connect, inventEmployees, standInFetch } from '../../helpers/stand-in.js';

const DAYS = ['2026-03-02', '2026-03-03', '2026-03-04', '2026-03-05'];
const leave = (id: string, more = {}) => ({
  id,
  employee_id: '2',
  leave_type_id: '1',
  start_on: '2026-03-04',
  finish_on: null,
  half_day: null,
  approved: true,
  description: null,
  deleted_at: null,
  ...more,
});

/** Some leave types allow a leave with no end, and one of those must not stop the others */
describe('a leave with no end', () => {
  let company: Parameters<typeof standInFetch>[0];

  beforeEach(() => {
    vi.stubEnv('FACTORIAL_API_KEY', 'test-key');
    vi.stubEnv('FACTORIAL_MAX_RETRIES', '1');
    vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '1');
    vi.stubEnv('FACTORIAL_ALLOW_COMPANY_KEY_APPROVALS', 'true');
    clearCache();
    clearResolvedNames();
    company = {
      '/employees/employees': inventEmployees(3).map(e => ({
        ...e,
        timeoff_manager_id: '3',
        terminated_on: null,
      })),
      '/timeoff/leaves': [leave('7'), leave('8', { employee_id: '3', finish_on: '2026-03-04' })],
      '/timeoff/leave-types': [{ id: '1', name: 'Sick leave' }],
      '/timeoff/allowance_stats': [],
      '/attendance/worked_times': DAYS.map((date, i) => ({
        id: String(i + 1),
        employee_id: '2',
        date,
        day_type: 'workday',
        tracked_minutes: 0,
      })),
      '/attendance/estimated_times': DAYS.map((date, i) => ({
        id: String(i + 1),
        employee_id: '2',
        date,
        expected_minutes: 480,
      })),
      '/attendance/shifts': [],
      '/attendance/reviews': [],
    };
    vi.stubGlobal('fetch', standInFetch(company));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  const timeOff = async (args: Record<string, unknown>) =>
    callText(await connect(registerTimeOffTool), 'factorial_time_off', args);
  const attendance = async (args: Record<string, unknown>) =>
    callText(await connect(registerAttendanceTool), 'factorial_attendance', {
      employee_id: 2,
      start_on: DAYS[0],
      end_on: DAYS[3],
      ...args,
    });
  const NOTE = 'finish_on is null for a leave without an end date';

  it('is in a list, which says so', async () => {
    const whole = await timeOff({ action: 'list_leaves' });
    expect(whole).toContain('Found 2 leaves');
    expect(whole).toContain('"finish_on":null');
    expect(whole).toContain(NOTE);
    expect(await timeOff({ action: 'get_leave', id: 7 })).toContain(NOTE);
    expect(whole).toContain('while it is approved and not cancelled, it counts on every day');
    company['/timeoff/leaves'].shift();
    expect(await timeOff({ action: 'get_leave', id: 8 })).not.toContain(NOTE);
    expect(await timeOff({ action: 'list_leaves' })).not.toContain(NOTE);
  });

  it('is in every window that begins after it, and in none that ends before it', async () => {
    const list = (start_on: string, finish_on: string) =>
      timeOff({ action: 'list_leaves', start_on, finish_on });
    const later = await list('2027-01-01', '2027-01-31');
    expect(later).toContain('Found 1 leaves');
    expect(later).toContain(NOTE);
    expect(later).toContain('part of it is outside the days asked for in: 7.');
    expect(await list('2026-03-04', '2026-03-31')).toContain('for in: 7.');
    expect(await list('2026-03-01', '2026-03-03')).toContain('Found 0 leaves');
  });

  it('covers the days that were asked for from its start on', async () => {
    const gaps = await attendance({ action: 'gaps' });
    expect(gaps).toContain('2026-03-02');
    expect(gaps).toContain('2026-03-03');
    expect(gaps).not.toMatch(/2026-03-0[45].*8h/);
    const plan = await attendance({
      action: 'log_range',
      segments: [{ clock_in: '09:00', clock_out: '17:00' }],
    });
    expect(plan).toMatch(/2 (shift )?records?/);
    expect(await attendance({ action: 'gaps', start_on: DAYS[0], end_on: DAYS[1] })).toContain(
      '2026-03-03'
    );
  });

  it('is named with the days that it covers, so that a forgotten one is seen', async () => {
    const said = 'Approved leave without an end date: from 2026-03-04 with no end date (leave 7).';
    for (const action of ['gaps', 'audit']) expect(await attendance({ action })).toContain(said);
    const segments = [{ clock_in: '09:00', clock_out: '17:00' }];
    expect(await attendance({ action: 'log_range', segments })).toContain(said);
    for (const more of [
      { approved: false },
      { approved: null },
      { deleted_at: '2026-03-05T00:00:00Z' },
      { finish_on: '2026-03-04' },
    ]) {
      company['/timeoff/leaves'] = [leave('7', more)];
      expect(await attendance({ action: 'gaps' })).not.toContain('Approved leave without');
    }
  });

  it('is not one that comes without the field', async () => {
    delete (company['/timeoff/leaves'][0] as Record<string, unknown>).finish_on;
    expect(await timeOff({ action: 'list_leaves' })).toContain('finish_on');
    expect(await timeOff({ action: 'list_leaves' })).not.toContain('Found');
  });

  it('is said to have no end while it waits, before it is cancelled or decided, and in the report', async () => {
    const days = 'from 2026-03-04 with no end date';
    expect(await timeOff({ action: 'cancel', id: 7 })).toContain(days);
    company['/timeoff/leaves'][0].approved = null;
    expect(await attendance({ action: 'audit' })).toContain(`${days} (leave 7)`);
    expect(await timeOff({ action: 'approve', id: 7 })).toContain(days);
    const client = await connect(registerTimeOffPrompts);
    const { messages } = await client.getPrompt({
      name: 'time_off_report',
      arguments: { employee_id: '2' },
    });
    expect(JSON.stringify(messages)).toContain(
      'approved is null while a leave is pending and false when it was not granted, so do not count it as time off; ' +
        'leave_type_name is null when there is no type or it could not be read, finish_on while a leave has no end)'
    );
  });

  it('is named before another one on a later day, and checked against the last day', async () => {
    vi.stubGlobal('fetch', (input: string | URL, init?: RequestInit) =>
      init?.method === 'POST' || init?.method === 'PATCH'
        ? Promise.resolve(
            Response.json(
              init.method === 'POST'
                ? { ...leave('9'), start_on: '2026-05-04', finish_on: '2026-05-05' }
                : leave('7', { half_day: 'beggining_of_day' })
            )
          )
        : standInFetch(company)(input, init)
    );
    const create = (start_on: string, finish_on: string) =>
      timeOff({ action: 'create', employee_id: 2, leave_type_id: 1, start_on, finish_on });
    expect(await create('2026-05-04', '2026-05-05')).toContain('leave 7, from 2026-03-04 with no');
    expect(await create('2026-03-02', '2026-03-03')).not.toContain('leave 7');
    const wanted = { employee_id: 2, start_on: '2026-03-02' };
    expect(leavesOnTop([leave('7')], { ...wanted, finish_on: '2026-03-03' })).toEqual([]);
    expect(leavesOnTop([leave('7')], { ...wanted, finish_on: '2026-03-04' })).toHaveLength(1);
    company['/employees/employees'][1].terminated_on = '2099-01-31';
    clearCache();
    const updated = await timeOff({ action: 'update', id: 7, half_day: 'start' });
    expect(updated).toContain(
      'The last day of this person at the company is 2099-01-31, and the leave goes past it'
    );
    expect(updated).toContain('the leave is of several days, from 2026-03-04 with no end date');
  });

  it('is read when it has no leave type either, and says so before it is changed', async () => {
    company['/timeoff/leaves'][0].leave_type_id = null;
    const whole = await timeOff({ action: 'list_leaves', fields: 'full' });
    expect(whole).toContain('Found 2 leaves');
    expect(whole).toContain('"leave_type_id":null,"leave_type_name":null');
    expect(whole).not.toContain('No name was found');
    expect(await timeOff({ action: 'list_leaves', fields: 'compact' })).toContain(
      '"leave_type_id":null'
    );
    expect(await timeOff({ action: 'list_leaves', leave_type_id: 1 })).toContain('Found 1 leaves');
    company['/timeoff/leaves'][0].approved = null;
    company['/employees/employees'][1].timeoff_manager_id = '1';
    clearCache();
    const waiting = { action: 'list_leaves', pending_for_me: true };
    expect(await timeOff(waiting)).toContain('"id":"7"');
    expect(await timeOff({ ...waiting, leave_type_id: 1 })).not.toContain('"id":"7"');
    company['/timeoff/leaves'][0].approved = true;
    company['/employees/employees'][1].timeoff_manager_id = '3';
    clearCache();
    expect(await attendance({ action: 'gaps' })).toContain('leave 7');
    const cancel = await timeOff({ action: 'cancel', id: 7 });
    expect(cancel).toContain('without a leave type');
    expect(cancel).not.toContain('null');
    const override = { override_approver: true, override_reason: 'They are away' };
    const reject = await timeOff({ action: 'reject', id: 7, ...override });
    expect(reject).toContain('(without a leave type');
    expect(reject).not.toContain('type null');
  });
});
