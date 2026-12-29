import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  callText,
  connect,
  inventEmployees,
  standInFetch,
  type StandInRequest,
} from '../../helpers/stand-in.js';
import { registerTimeOffTool } from '../../../tools/time-off.js';
import { registerTimeOffPrompts } from '../../../prompts/time-off.js';
import { clearCache } from '../../../api.js';

const stat = (employee: number, allowance: string, available: string) => ({
  id: `${employee}/${allowance}/2026-06-15`,
  employee_id: String(employee),
  allowance_id: allowance,
  available_days: available,
  used_days: '4.0',
  total: '22.0',
});
const leave = (id: number, employee: number, start: string, extra = {}) => ({
  id: String(id),
  company_id: '1',
  employee_id: String(employee),
  start_on: start,
  finish_on: start,
  half_day: null,
  description: null,
  reason: null,
  leave_type_id: '1',
  leave_type_name: 'Holidays',
  approved: true,
  employee_full_name: `Person ${employee}`,
  start_time: null,
  hours_amount_in_cents: null,
  updated_at: '2026-01-01T00:00:00Z',
  created_at: '2026-01-01T00:00:00Z',
  deleted_at: null,
  duration_attributes: null,
  days_taken: 1,
  ...extra,
});

describe('time-off balances and half days', () => {
  let requests: StandInRequest[];
  let company: Record<string, Array<{ id: string } & Record<string, unknown>>>;
  /** The half day of the record Factorial answers a write with */
  let answeredHalf: (sent: unknown) => unknown;

  beforeEach(() => {
    clearCache();
    requests = [];
    answeredHalf = sent => sent ?? null;
    company = {
      '/employees/employees': inventEmployees(3),
      // The stand-in applies no filter, so each answer shows what the server checks.
      '/timeoff/allowance_stats': [
        stat(3, '10', '1.0'),
        stat(2, '10', '18.0'),
        stat(2, '11', '6.5'),
        stat(2, '99', '3.0'),
      ],
      '/timeoff/allowances': [
        { id: '10', name: 'Holidays', allowance_type: 'days' },
        { id: '11', name: 'Compensation', allowance_type: 'hours' },
      ],
      '/timeoff/leaves': [
        ...Array.from({ length: 12 }, (_, i) =>
          leave(i + 1, 2, `2026-${String(i + 1).padStart(2, '0')}-10`)
        ),
        leave(20, 3, '2026-12-20'),
        leave(21, 2, '2026-12-21', { deleted_at: '2026-01-02T00:00:00Z' }),
      ],
    };
    vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
    const read = standInFetch(company, requests);
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const response = await read(url, init);
      if ((init?.method ?? 'GET') === 'GET') return response;
      const body = requests.at(-1)?.body as Record<string, unknown>;
      return Response.json(leave(30, 2, '2026-06-15', { half_day: answeredHalf(body.half_day) }));
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  const call = async (args: Record<string, unknown>) =>
    callText(await connect(registerTimeOffTool), 'factorial_time_off', args);

  it('gives the balances of the employee asked for, with their names and units', async () => {
    const text = await call({ action: 'list_allowances', employee_id: 2 });
    const balances = JSON.parse(text.slice(text.indexOf('['))) as Array<Record<string, unknown>>;
    expect(balances.map(b => [b.employee_id, b.allowance_name, b.unit, b.available_days])).toEqual([
      ['2', 'Holidays', 'days', '18.0'],
      ['2', 'Compensation', 'hours', '6.5'],
      ['2', null, null, '3.0'],
    ]);
    const asked = requests.find(r => r.path === '/timeoff/allowance_stats');
    expect(asked?.query.getAll('employee_ids[]')).toEqual(['2']);
  });

  it('marks an unlimited allowance, and says which amount is always in days', async () => {
    company['/timeoff/allowances'][1].unlimited_accrued_hours = true;
    const text = await call({ action: 'list_allowances', employee_id: 2 });
    const balances = JSON.parse(text.slice(text.indexOf('['))) as Array<Record<string, unknown>>;
    expect(balances.map(b => b.unlimited)).toEqual([false, true, null]);
    expect(text).toContain('except used_days, which is in days');
  });

  it('reads every page of balances, allowances and leaves', async () => {
    company['/timeoff/allowance_stats'].unshift(
      ...Array.from({ length: 100 }, (_, i) => stat(300 + i, '10', '1.0'))
    );
    company['/timeoff/allowances'].unshift(
      ...Array.from({ length: 100 }, (_, i) => ({ id: String(500 + i), name: 'Other' }))
    );
    company['/timeoff/leaves'].unshift(
      ...Array.from({ length: 100 }, (_, i) => leave(200 + i, 2, '2020-01-01'))
    );
    const text = await call({ action: 'list_allowances', employee_id: 2 });
    expect(text).toContain('"available_days": "18.0"');
    expect(text).toContain('"allowance_name": "Holidays"');
    const { messages } = await (
      await connect(registerTimeOffPrompts)
    ).getPrompt({ name: 'time_off_report', arguments: { employee_id: '2' } });
    const report = (messages[0].content as { text: string }).text;
    expect(report).toContain('(10 of 112;');
    expect(report).toContain('"start_on": "2026-12-10"');
  });

  it('says that the balances of one employee have no pages', async () => {
    const note = 'page and limit are not used';
    const list = (more = {}) => call({ action: 'list_allowances', employee_id: 2, ...more });
    expect(await list({ page: 2 })).toContain(note);
    expect(await list({ limit: 1 })).toContain(note);
    expect(await list({ limit: 1 })).toContain('(3)');
    expect(await list({ limit: 3 })).not.toContain(note);
    expect(await list()).not.toContain(note);
  });

  it('refuses a balance it cannot read', async () => {
    company['/timeoff/allowance_stats'].push({ ...stat(2, '10', '1.0'), total: { days: 1 } });
    expect(await call({ action: 'list_allowances', employee_id: 2 })).toMatch(/^Error/);
  });

  it('says so when there is no balance, and refuses an id that cannot be one', async () => {
    expect(await call({ action: 'list_allowances', employee_id: 1 })).toContain(
      'no time-off balance for employee 1'
    );
    expect(await call({ action: 'list_allowances', employee_id: 0 })).toMatch(/^Error/);
  });

  it('does not present the rules of the policies as a balance', async () => {
    const text = await call({ action: 'list_allowances', limit: 1 });
    expect(text).toContain("not anybody's balance");
    expect(text).toContain('Page 1 of 2 (2 total items)');
    expect(requests.map(r => r.path)).toEqual(['/timeoff/allowances']);
  });

  it('reports the balances and the latest leaves of the employee', async () => {
    const client = await connect(registerTimeOffPrompts);
    const { messages } = await client.getPrompt({
      name: 'time_off_report',
      arguments: { employee_id: '2' },
    });
    const text = (messages[0].content as { text: string }).text;
    expect(text).toContain('Person 2');
    expect(text).toContain('"available_days": "18.0"');
    expect(text).not.toContain('"employee_id": "3"');
    expect(text).toContain('(10 of 12;');
    const starts = [...text.matchAll(/"start_on": "([^"]+)"/g)].map(m => m[1]);
    expect(starts[0]).toBe('2026-12-10');
    expect(starts.at(-1)).toBe('2026-03-10');
  });

  const create = {
    action: 'create',
    employee_id: 2,
    leave_type_id: 1,
    start_on: '2026-06-15',
    finish_on: '2026-06-15',
  };
  const sentHalf = () => (requests.at(-1)?.body as Record<string, unknown>).half_day;

  it.each([
    ['start', 'beggining_of_day'],
    ['finish', 'end_of_day'],
    ['all_day', null],
  ])('sends half_day %s as Factorial knows it', async (half_day, expected) => {
    expect(await call({ ...create, half_day })).toMatch(/^Leave created:/);
    expect(sentHalf()).toBe(expected);
    expect(await call({ action: 'update', id: 1, half_day })).toMatch(/^Leave updated:/);
    expect(sentHalf()).toBe(expected);
  });

  it('refuses an update that changes nothing', async () => {
    const before = requests.length;
    expect(await call({ action: 'update', id: 1 })).toMatch(/^Error: nothing to update/);
    expect(requests).toHaveLength(before);
  });

  it('leaves half_day out when nobody asked for it', async () => {
    await call(create);
    expect(requests.at(-1)?.body).not.toHaveProperty('half_day');
  });

  it('says so when the leave does not have the half day asked for', async () => {
    answeredHalf = () => null;
    expect(await call({ ...create, half_day: 'start' })).toContain(
      'Leave created, but not with half_day start: Factorial answers with null'
    );
    answeredHalf = () => 'end_of_day';
    expect(await call({ action: 'update', id: 1, half_day: 'all_day' })).toContain(
      'Leave updated, but not with half_day all_day: Factorial answers with "end_of_day"'
    );
  });
});
