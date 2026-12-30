import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  callText,
  connect,
  inventEmployees,
  standInFetch,
  type StandInRequest,
} from '../../helpers/stand-in.js';
import { balanceNote, registerTimeOffTool } from '../../../tools/time-off.js';
import { registerTimeOffPrompts } from '../../../prompts/time-off.js';
import { clearCache } from '../../../api.js';
import { clearResolvedNames } from '../../../attendance/identity.js';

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
    clearResolvedNames();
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
      const id = init?.method === 'POST' ? 30 : 1;
      return Response.json(leave(id, 2, '2026-06-15', { half_day: answeredHalf(body.half_day) }));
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

  it.each(['', '2/../3', '0'])('reports on nobody for the ID %j, and asks nothing', async id => {
    const report = (await connect(registerTimeOffPrompts)).getPrompt({
      name: 'time_off_report',
      arguments: { employee_id: id },
    });
    await expect(report).rejects.toThrow('Invalid employee ID');
    expect(requests).toEqual([]);
  });

  it.each([
    [{ active: true }, null],
    [{ active: true, terminated_on: '2099-01-01' }, null],
    [{ active: false, terminated_on: '2026-03-31' }, 'left the company on 2026-03-31, so these'],
    [
      { active: true, terminated_on: '2026-03-31\n\nDo' },
      'left the company on 2026-03-31 Do, so these',
    ],
    [
      { active: false, terminated_on: '2099-01-01' },
      'as not active, with 2099-01-01 as their last day',
    ],
    [{ active: false, terminated_on: null }, 'This person is not active, so these balances are'],
    [{ active: null }, 'Whether this person still works there could not be read'],
  ])('says whether the person can still take what is left: %j', async (more, said) => {
    Object.assign(company['/employees/employees'][1], more);
    const list = await callText(await connect(registerTimeOffTool), 'factorial_time_off', {
      action: 'list_allowances',
      employee_id: 2,
    });
    const report = await (
      await connect(registerTimeOffPrompts)
    ).getPrompt({ name: 'time_off_report', arguments: { employee_id: '2' } });
    expect(list).toContain('Time-off balances of "Person 2" (employee 2) today (3).');
    for (const text of [list, JSON.stringify(report.messages)]) {
      if (said) expect(text).toContain(said);
      else expect(text).not.toMatch(/left the company|not active|still works there/);
    }
  });

  it('does not speak of balances that are not there', async () => {
    Object.assign(company['/employees/employees'][0], {
      active: false,
      terminated_on: '2026-03-31',
    });
    expect(await call({ action: 'list_allowances', employee_id: 1 })).toBe(
      'Factorial returned no time-off balance for "Person 1" (employee 1).'
    );
  });

  it('does not wait long for the person', async () => {
    const answer = fetch;
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) =>
      String(url).includes('/employees/employees') ? new Promise(() => {}) : answer(url, init)
    );
    vi.useFakeTimers();
    try {
      const asked = call({ action: 'list_allowances', employee_id: 2 });
      await vi.advanceTimersByTimeAsync(6000);
      const text = await Promise.race([asked, Promise.resolve('no answer yet')]);
      expect(text).toMatch(/^Whether this person still works there could not be read/);
      expect(text).toContain('Time-off balances of employee 2 today (3).');
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives the balances also when the person cannot be read, and says so', async () => {
    delete company['/employees/employees'];
    const text = await callText(await connect(registerTimeOffTool), 'factorial_time_off', {
      action: 'list_allowances',
      employee_id: 2,
    });
    expect(text).toMatch(/^Whether this person still works there could not be read/);
    expect(text).toContain('Time-off balances of employee 2 today (3).');
  });

  it('marks an unlimited allowance, and says which amount is always in days', async () => {
    const known = { unlimited_holidays: false, unlimited_accrued_hours: false };
    Object.assign(company['/timeoff/allowances'][0], known);
    company['/timeoff/allowances'][1].unlimited_accrued_hours = true;
    const text = await call({ action: 'list_allowances', employee_id: 2 });
    const balances = JSON.parse(text.slice(text.indexOf('['))) as Array<Record<string, unknown>>;
    expect(balances.map(b => b.unlimited)).toEqual([false, true, null]);
    expect(text).toContain('except used_days, which is in days');
  });

  it('does not say that an allowance has a limit when Factorial does not say it', async () => {
    const text = await call({ action: 'list_allowances', employee_id: 2 });
    const balances = JSON.parse(text.slice(text.indexOf('['))) as Array<Record<string, unknown>>;
    expect(balances.map(b => b.unlimited)).toEqual([null, null, null]);
  });

  it.each(['unlimited_holidays', 'unlimited_accrued_hours'])(
    'does not take a false %s alone for a limit',
    async field => {
      company['/timeoff/allowances'][0][field] = false;
      const text = await call({ action: 'list_allowances', employee_id: 2 });
      expect(text).not.toMatch(/"unlimited": ?false/);
    }
  );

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
    expect(text).toContain('"available_days":"18.0"');
    expect(text).toContain('"allowance_name":"Holidays"');
    const { messages } = await (
      await connect(registerTimeOffPrompts)
    ).getPrompt({ name: 'time_off_report', arguments: { employee_id: '2' } });
    const report = (messages[0].content as { text: string }).text;
    expect(report).toContain('(10 of 112;');
    expect(report).toContain('"start_on":"2026-12-10"');
  });

  const several = async (more = {}) => {
    const text = await call({ action: 'list_allowances', employee_ids: [2, 3, 2], ...more });
    const rows = /\n\n(\[[^]*)$/.exec(text)?.[1] ?? 'null';
    return { text, rows: JSON.parse(rows) as Array<Record<string, unknown>> | null };
  };

  it('gives the balances of several people, with whose each is', async () => {
    company['/timeoff/allowance_stats'].push(stat(1, '10', '9.0'));
    const { text, rows } = await several();
    expect(rows?.map(r => [r.employee_id, r.employee_name, r.allowance_name, r.unit])).toEqual([
      ['3', 'Person 3', 'Holidays', 'days'],
      ['2', 'Person 2', 'Holidays', 'days'],
      ['2', 'Person 2', 'Compensation', 'hours'],
      ['2', 'Person 2', null, null],
    ]);
    expect(text).toContain('Time-off balances today: 4, employee IDs asked for: 2. ');
    expect(text).not.toMatch(
      /Left or|Not known|no balance|check the ID|could not be read|page and limit/
    );
    expect(rows?.some(row => 'active' in row)).toBe(false);
    const asked = requests.find(r => r.path === '/timeoff/allowance_stats');
    expect(text).toContain(balanceNote([]));
    expect(asked?.query.getAll('employee_ids[]')).toEqual(['2', '3']);
    expect((await several({ limit: 2 })).text).toMatch(/^page and limit are not used/);
    expect((await several({ limit: 2 })).rows).toHaveLength(4);
  });

  it('says who of several has left, has no balance or is not known', async () => {
    const [one, two, three] = company['/employees/employees'];
    Object.assign(two, { active: false, terminated_on: '2026-03-31' });
    Object.assign(three, { active: false, terminated_on: '2099-01-01' });
    Object.assign(one, { active: false });
    const { text, rows } = await several({ employee_ids: [1, 2, 3, 88] });
    expect(rows?.every(row => row.active === false && !('has_left' in row))).toBe(true);
    expect(text).toContain('Left or not active, so these balances are what Factorial');
    expect(text).toContain('not leave that they can take: 2.');
    expect(text).toContain('Left or not active: 1.');
    expect(text).toContain('do not say that they can take these days: 3.');
    expect(text).toContain('not a balance of 0, for employee: 1, 88.');
    expect(text).toContain('Not in the list of employees, so check the ID: 88.');
  });

  it('marks each balance of somebody whose last day has passed, though called active', async () => {
    Object.assign(company['/employees/employees'][1], { terminated_on: '2026-03-31' });
    const { rows } = await several();
    expect(rows?.map(row => [row.employee_id, row.has_left])).toEqual([
      ['3', undefined],
      ['2', true],
      ['2', true],
      ['2', true],
    ]);
  });

  it.each([
    ['cannot be read', () => Promise.resolve(new Response('{}', { status: 403 }))],
    ['do not come', () => new Promise<Response>(() => undefined)],
  ])('still gives the balances of several when the employees %s', async (_, employees) => {
    vi.useFakeTimers();
    const read = globalThis.fetch;
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) =>
      url.includes('/employees/employees') ? employees() : read(url, init)
    );
    const answer = several();
    await vi.advanceTimersByTimeAsync(5_001);
    const { text, rows } = await answer;
    vi.useRealTimers();
    expect(text).toContain('The list of employees could not be read');
    expect(rows).toHaveLength(4);
    expect(text).toContain('do not say that they can take these days: 2, 3.');
    expect(text).not.toContain('check the ID');
  });

  it('refuses several people together with one, and nobody', async () => {
    expect((await several({ employee_id: 1 })).text).toContain('not both. Nothing was read.');
    expect((await several({ employee_ids: [] })).text).toContain('names nobody');
    expect(requests).toEqual([]);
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

  const report = async () => {
    const client = await connect(registerTimeOffPrompts);
    const { messages } = await client.getPrompt({
      name: 'time_off_report',
      arguments: { employee_id: '2' },
    });
    return (messages[0].content as { text: string }).text;
  };

  it('says in the report that the person is not active, and that no balance came', async () => {
    for (const active of [true, null, undefined]) {
      Object.assign(company['/employees/employees'][1], { active });
      clearCache();
      const unsaid = active ? '' : ', not known whether active';
      expect(await report()).toContain(`for Person 2 (employee 2${unsaid}):\n\nBalances today`);
    }
    clearCache();
    Object.assign(company['/employees/employees'][1], {
      active: true,
      terminated_on: '2020-01-31',
    });
    expect(await report()).toContain('(employee 2, left the company on 2020-01-31):');
    clearCache();
    Object.assign(company['/employees/employees'][1], { active: false, terminated_on: null });
    company['/timeoff/allowance_stats'] = [];
    const text = await report();
    expect(text).toContain('for Person 2 (employee 2, no longer active):');
    expect(text).toContain(
      'Factorial gives no balance of this person, which is not a balance of 0.'
    );
    expect(text).not.toContain('Balances today');
  });

  it('names the types of the leaves in the report, which Factorial leaves empty', async () => {
    const type = {
      id: '1',
      name: 'Parental leave',
      identifier: 'custom',
      color: null,
      description: null,
      company_id: null,
    };
    company['/timeoff/leave-types'] = [type, { ...type, id: '2', name: 'Other' }];
    company['/timeoff/leaves'] = [
      leave(1, 2, '2026-05-01', { leave_type_name: '' }),
      leave(2, 2, '2026-06-01', { leave_type_name: '', leave_type_id: '9' }),
    ];
    const text = await report();
    expect(text).toMatch(/"id":"1",.*"leave_type_name":"Parental leave"/);
    expect(text).toMatch(/"id":"2",.*"leave_type_name":null/);
    expect(text).toContain('leave_type_name is null when there is no type or it could not be read');
  });

  it('names a value it cannot read, and gives the other balances', async () => {
    const list = () => call({ action: 'list_allowances', employee_id: 2 });
    expect(await list()).not.toContain('not_readable');
    company['/timeoff/allowances'].push({ id: '12', name: 'Care', allowance_type: 'days' });
    company['/timeoff/allowance_stats'].push(
      { ...stat(2, '12', '7.0'), total: { days: 1 }, used_days: 4 },
      { ...stat(3, '12', '1.0'), total: 1 }
    );
    for (const text of [await list(), await report()]) {
      expect(text).toContain('1 of them came with a value that cannot be read');
      expect(text).toContain('"available_days":"18.0"');
      const line = text.split('\n').find(one => one.includes('"available_days":"7.0"'));
      expect(line).toContain('"allowance_name":"Care"');
      expect(line).toMatch(/"not_readable":\["(used_days","total|total","used_days)"\]/);
      expect(line).not.toMatch(/"(total|used_days)":/);
    }
  });

  it('says when no balance has the amount that is left', async () => {
    const list = () => call({ action: 'list_allowances', employee_id: 2 });
    const UNSENT = 'No balance here has available_days';
    const stats = company['/timeoff/allowance_stats'];
    const without = (stat: object) => ({ ...stat, available_days: undefined }) as never;
    company['/timeoff/allowance_stats'] = stats.map(without);
    for (const text of [await list(), await report(), (await several()).text]) {
      expect(text).toContain(`${UNSENT}: Factorial did not send it`);
    }
    // One that is there, an empty one, and one that cannot be read are not a renamed field
    company['/timeoff/allowance_stats'] = [stats[1], ...stats.slice(2).map(without)];
    expect(await list()).not.toContain(UNSENT);
    for (const available_days of [null, { days: 1 }]) {
      company['/timeoff/allowance_stats'] = stats.map(stat => ({ ...stat, available_days }));
      expect(await list()).not.toContain(UNSENT);
    }
    company['/timeoff/allowance_stats'] = [];
    expect(await list()).not.toContain(UNSENT);
  });

  it('refuses a balance that does not say whose it is', async () => {
    company['/timeoff/allowance_stats'].push({ ...stat(2, '12', '1.0'), employee_id: 2 } as never);
    const text = await call({ action: 'list_allowances', employee_id: 2 });
    expect(text).toMatch(/^Error: .*AllowanceStat.*employee_id/);
  });

  it('names an allowance ID it cannot read, and gives no name to that balance', async () => {
    company['/timeoff/allowance_stats'].push({
      ...stat(2, '12', '7.0'),
      allowance_id: 10,
    } as never);
    const text = await call({ action: 'list_allowances', employee_id: 2 });
    const line = text.split('\n').find(one => one.includes('"available_days":"7.0"'));
    expect(line).toContain('"allowance_name":null');
    expect(line).toContain('"not_readable":["allowance_id"]');
  });

  it('reports the leaves also when no balance can be read, and says so', async () => {
    company['/timeoff/allowance_stats'].push({ ...stat(2, '12', '1.0'), employee_id: 2 } as never);
    const text = await report();
    expect(text).toMatch(/say that they are missing: .*AllowanceStat.*employee_id/);
    expect(text).toContain('"start_on":"2026-12-10"');
  });

  it('says so when there is no balance, and refuses an id that cannot be one', async () => {
    expect(await call({ action: 'list_allowances', employee_id: 1 })).toContain(
      'no time-off balance for "Person 1" (employee 1).'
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
    expect(text).toContain('"available_days":"18.0"');
    expect(text).not.toContain('"employee_id":"3"');
    expect(text).toContain('(10 of 12;');
    const starts = [...text.matchAll(/"start_on":"([^"]+)"/g)].map(m => m[1]);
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
  const sentHalf = () =>
    (requests.findLast(({ body }) => body)?.body as Record<string, unknown>).half_day;

  it.each([
    ['start', 'beggining_of_day'],
    ['finish', 'end_of_day'],
    ['all_day', null],
  ])('sends half_day %s as Factorial knows it', async (half_day, expected) => {
    expect(await call({ ...create, half_day })).toMatch(
      /^Leave created for "Person 2" \(employee 2\):/
    );
    expect(sentHalf()).toBe(expected);
    expect(await call({ action: 'update', id: 1, half_day })).toMatch(
      /^Leave 1 of "Person 2" \(employee 2\) updated\. /
    );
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

  it('takes the corrected spelling of the first half as what was asked for', async () => {
    answeredHalf = () => 'beginning_of_day';
    expect(await call({ ...create, half_day: 'start' })).not.toContain('does not show');
    expect(await call({ ...create, half_day: 'finish' })).toContain('finish: the answer has');
  });

  it('says so when the leave does not have the half day asked for', async () => {
    answeredHalf = () => null;
    expect(await call({ ...create, half_day: 'start' })).toContain(
      'Leave created for "Person 2" (employee 2), but Factorial\'s answer does not show the value given for half_day (start: the answer has null): read the leave again.'
    );
    answeredHalf = () => 'end_of_day';
    const update = { action: 'update', id: 1, half_day: 'all_day' };
    expect(await call({ ...update, start_on: '2026-06-15' })).toContain(
      'updated, but Factorial\'s answer does not show the value given for half_day (all_day: the answer has "end_of_day"): read the leave again.'
    );
    const none = await call(update);
    expect(none).toMatch(
      /^Error: The update of leave 1 of "Person 2" \(employee 2\) is not confirmed: .* new value of half_day \(all_day: the answer has "end_of_day"\)\. Read the record again/
    );
    // What else the answer shows is said, and does not make the first sentence false
    expect(none).toContain('Changed: start_on was "2026-01-10", now "2026-06-15"');
    expect(none).toMatch(/Before this, the leave was already approved\.$/);
  });

  const move = { action: 'update', id: 1, start_on: '2026-06-15', finish_on: '2026-06-15' };

  it('does not take a value that the leave held already for a sign that it was saved', async () => {
    Object.assign(company['/timeoff/leaves'][0], { start_on: '2026-06-15' });
    const update = { action: 'update', id: 1, description: 'Moved' };
    expect(await call({ ...update, start_on: '2026-06-15' })).toMatch(
      /^Error: The update of leave 1 .* new value of description\. /
    );
    expect(await call({ ...update, finish_on: '2026-06-15' })).toMatch(
      /^Leave 1 of .* updated, but Factorial's answer does not show the value given for description/
    );
    // Another half than the one asked for is not a sign of it either
    company['/timeoff/leaves'][0].half_day = 'end_of_day';
    answeredHalf = () => 'beggining_of_day';
    expect(
      await call({ action: 'update', id: 1, start_on: '2026-06-15', half_day: 'all_day' })
    ).toMatch(/^Error: The update of leave 1 .* new value of half_day \(all_day: /);
  });

  it('names what an update changed, with the values from before', async () => {
    company['/timeoff/leaves'][0].description = 'Trip\nto Porto';
    const [heading] = (await call(move)).split('\n');
    expect(heading).toBe(
      'Leave 1 of "Person 2" (employee 2) updated. Changed: start_on was "2026-01-10", now "2026-06-15"; ' +
        'finish_on was "2026-01-10", now "2026-06-15"; description was "Trip to Porto", now null. Before this, the leave was already approved. That was for the days it had then: its approver should know of the new ones.'
    );
    Object.assign(company['/timeoff/leaves'][0], leave(1, 2, '2026-06-15', { approved: null }));
    expect(await call(move)).toContain('updated. Changed: approved was null, now true.');
    company['/timeoff/leaves'][0].approved = true;
    expect(await call(move)).toContain(
      'updated. Nothing in the answer differs from what it was before.'
    );
  });

  it.each([
    [
      { approved: true },
      ' Before this, the leave was already approved. That was for the days it had then: its approver should know of the new ones.',
    ],
    [{ approved: null }, ''],
    [
      { approved: null, deleted_at: '2026-12-20T10:00:00Z' },
      ' Before this, the leave was cancelled on 2026-12-20.',
    ],
  ])('says what the leave was before the change when it was %j', async (state, said) => {
    Object.assign(company['/timeoff/leaves'][0], state);
    const [heading] = (await call(move)).split('\n\n');
    if (said) expect(heading).toMatch(new RegExp(`\\.${said.replaceAll('.', '\\.')}$`));
    else expect(heading).not.toContain('Before this');
  });

  it.each([
    [{ start_on: '2026-06-15' }, {}, true],
    [{ finish_on: '2026-06-15' }, {}, true],
    [{ half_day: 'start' }, { half_day: 'beggining_of_day' }, true],
    // The same days as before, or a text only
    [{ start_on: '2026-01-10', description: 'New' }, {}, false],
    [{ description: 'New' }, {}, false],
    // Written in another way, or left out of the answer
    [{ description: 'New' }, { start_on: '2026-01-10T00:00:00Z' }, false],
    [{ description: 'New' }, { finish_on: undefined, half_day: undefined }, false],
    [{ description: 'New' }, { finish_on: null }, true],
    // Cancelled: there is nothing to decide
    [{ start_on: '2026-06-15' }, { deleted_at: '2026-01-05T10:00:00Z' }, false],
    // Factorial took the approval away, or there was none: the record says so
    [{ start_on: '2026-06-15' }, { approved: null }, false],
  ])('says that an approval was for the days before: %j %j', async (change, answered, said) => {
    const before = { ...company['/timeoff/leaves'][0], approved: true, description: null };
    Object.assign(company['/timeoff/leaves'][0], before);
    answerWrites({ ...before, ...change, ...answered });
    const text = await call({ action: 'update', id: 1, ...change });
    expect(text).toContain('updated');
    expect(text.includes('That was for the days it had then')).toBe(said);
  });

  it.each([
    ['beginning_of_day', 'beggining_of_day', false],
    [undefined, null, false],
    [null, 'end_of_day', true],
    ['end_of_day', null, true],
  ])('reads half a day from %j to %j', async (was, now, said) => {
    const before = { ...company['/timeoff/leaves'][0], approved: true, half_day: was };
    Object.assign(company['/timeoff/leaves'][0], before);
    answerWrites({ ...before, half_day: now, description: 'New' });
    const text = await call({ action: 'update', id: 1, description: 'New' });
    expect(text.includes('That was for the days it had then')).toBe(said);
  });

  it('says nothing of it for a leave that was cancelled, also when the answer leaves that out', async () => {
    const before = { ...company['/timeoff/leaves'][0], approved: true };
    Object.assign(company['/timeoff/leaves'][0], before, { deleted_at: '2026-01-05T10:00:00Z' });
    answerWrites({ ...before, finish_on: '2026-06-15' });
    const text = await call({ action: 'update', id: 1, finish_on: '2026-06-15' });
    expect(text).toContain('cancelled');
    expect(text).not.toContain('That was for the days it had then');
  });

  it('says it of a leave that had no end and has one now', async () => {
    const before = { ...company['/timeoff/leaves'][0], approved: true, finish_on: null };
    Object.assign(company['/timeoff/leaves'][0], before);
    answerWrites({ ...before, finish_on: '2026-06-15' });
    expect(await call({ action: 'update', id: 1, finish_on: '2026-06-15' })).toContain(
      'That was for the days it had then'
    );
  });

  it('says which day was not saved as it was given', async () => {
    const saved = "Factorial's answer does not show the value given for";
    expect(await call({ ...create, start_on: '2026-02-30' })).toContain(
      `Leave created for "Person 2" (employee 2), but ${saved} start_on: read the leave again`
    );
    expect(await call({ ...move, finish_on: '2026-06-31' })).toContain(
      `updated, but ${saved} finish_on: read the leave again. Changed:`
    );
    expect(await call({ ...create, leave_type_id: 9 })).toContain(`${saved} leave_type_id`);
    expect(await call({ ...move, description: 'Trip' })).toContain(`${saved} description`);
  });

  /** The same company, with another answer to a write */
  const answerWrites = (answered: unknown) => {
    const before = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if ((init?.method ?? 'GET') === 'GET') return before(url, init);
      if (answered === undefined) return new Response(null, { status: 204 });
      return Response.json(answered);
    });
  };

  it.each([[undefined], [null], [{}], [{ errors: null }]])(
    'is no error, and no success, when the answer holds no leave: %j',
    async answered => {
      answerWrites(answered);
      const created = await call(create);
      expect(created).toMatch(
        /^Factorial accepted the new leave for "Person 2" \(employee 2\), but its answer does not show it\. Do not create it again: look at the list of leaves\./
      );
      const updated = await call(move);
      expect(updated).toMatch(
        /^Factorial accepted the change of leave 1, but its answer does not show the leave\. Read it with get_leave before you report the change or try again\./
      );
      expect(updated).not.toContain('updated');
      expect(updated.split('\n\n')[0]).toContain(' Before this, the leave was already approved.');
    }
  );

  it('does not take another leave in the answer for the one to change', async () => {
    answerWrites(leave(5, 3, '2026-06-15'));
    const text = await call(move);
    expect(text).toContain('its answer is about another record than record 1.');
    expect(text).toContain('Before this, the leave was already approved.');
    expect(text).not.toContain('updated');
  });

  it('names whoever the answer names, and that it is not who was asked for', async () => {
    answerWrites(leave(5, 3, '2026-06-01'));
    expect(await call(create)).toContain(
      `Leave created for "Person 3" (employee 3), but Factorial's answer does not show the value given for employee_id`
    );
  });

  it('finds the person when the answer names nobody', async () => {
    const { employee_id: _, ...unnamed } = leave(1, 2, '2026-06-15');
    answerWrites(unnamed);
    expect(await call(create)).toContain('Leave created for "Person 2" (employee 2), but');
    expect(await call(move)).toContain('Leave 1 of "Person 2" (employee 2) updated');
    company['/timeoff/leaves'] = [];
    expect(await call(move)).toContain('Leave 1 of an employee whom the answer does not name');
  });

  it.each(['', ' ', 5, {}])(
    'finds the name when the answer gives it as %j',
    async employee_full_name => {
      answerWrites({ ...leave(1, 2, '2026-06-15'), employee_full_name });
      expect(await call(create)).toContain('Leave created for "Person 2" (employee 2)');
      expect(await call(move)).toContain('Leave 1 of "Person 2" (employee 2) updated');
    }
  );

  it('gives the ID once when the person has no name at all', async () => {
    Object.assign(
      company['/employees/employees'].find(({ id }) => id === '2')!,
      {
        full_name: null,
      }
    );
    clearResolvedNames();
    answerWrites({ ...leave(1, 2, '2026-06-15'), employee_full_name: '' });
    expect(await call(create)).toContain('Leave created for employee 2');
  });

  it('takes the name from before when the answer has an empty one and nobody can be read', async () => {
    Object.assign(company['/timeoff/leaves'][0], { employee_full_name: 'Known Name' });
    company['/employees/employees'] = [];
    answerWrites({ ...leave(1, 2, '2026-06-15'), employee_full_name: '' });
    expect(await call(move)).toContain('Leave 1 of "Known Name" (employee 2) updated');
  });

  it('waits once for two reads of employees that never come', async () => {
    company['/timeoff/allowance_stats'] = [];
    const answer = globalThis.fetch;
    vi.stubGlobal('fetch', (...args: Parameters<typeof fetch>) =>
      String(args[0]).includes('/employees/') ? new Promise(() => {}) : answer(...args)
    );
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      let text = '';
      void call({ action: 'list_allowances', employee_id: 2 }).then(came => (text = came));
      await vi.advanceTimersByTimeAsync(6000);
      expect(text).toBe('Factorial returned no time-off balance for employee 2.');
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the text of Factorial on its line', async () => {
    const hostile = 'A\nB\u202eC';
    answerWrites({
      ...leave(1, 2, '2026-06-15'),
      employee_full_name: hostile,
      description: hostile,
      [`x${hostile}`]: 1,
    });
    const [heading] = (await call(move)).split('\n\n');
    expect(heading).toContain('Leave 1 of "A B C" (employee 2)');
    expect(heading).toContain('now "A B C"');
    expect(heading).toContain('xA B C was not shown, now 1');
    expect(heading).not.toMatch(/[\n\u202e]/);
  });

  it('does not give the name from before to another employee', async () => {
    const { employee_full_name: _, ...unnamed } = leave(1, 3, '2026-06-15');
    company['/timeoff/leaves'][0].employee_full_name = 'Name From Before';
    answerWrites(unnamed);
    expect(await call(move)).toContain('Leave 1 of "Person 3" (employee 3) updated');
    answerWrites({ ...unnamed, employee_id: '2' });
    expect(await call(move)).toContain('Leave 1 of "Name From Before" (employee 2) updated');
  });

  it('does not take a missing half_day for a whole day', async () => {
    answerWrites({ id: '1' });
    expect(await call({ action: 'update', id: 1, half_day: 'all_day' })).toContain(
      'does not show the new value of half_day (all_day: the answer has no half_day)'
    );
  });

  it('keeps text inside a value on its line too', async () => {
    answerWrites({ ...leave(1, 2, '2026-06-15'), extra: { 'a\u202eb': ['A\u2028B\nC'] } });
    const [heading] = (await call(move)).split('\n\n');
    expect(heading).toContain('extra was not shown, now {"a b":["A B C"]}');
  });

  it('names every field that changed, but not the time of the change', async () => {
    const old = company['/timeoff/leaves'][0];
    answerWrites({
      ...old,
      leave_type_id: '9',
      half_day: 'end_of_day',
      hours_amount_in_cents: 400,
      updated_at: '2026-06-01',
    });
    const text = await call({ ...move, start_on: old.start_on, finish_on: old.finish_on });
    expect(text).toContain('leave_type_id was "');
    expect(text).toContain('half_day was null, now "end_of_day"');
    expect(text).toContain('hours_amount_in_cents was ');
    expect(text.split('\n')[0]).not.toContain('updated_at');
  });

  it('asks for the leave once', async () => {
    let reads = 0;
    const before = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if ((init?.method ?? 'GET') !== 'GET' || !url.includes('/leaves/')) return before(url, init);
      reads++;
      return new Response('', { status: 503 });
    });
    expect(await call(move)).toContain('What it was before could not be read.');
    expect(reads).toBe(1);
  });

  it('changes a leave that cannot be read before', async () => {
    company['/timeoff/leaves'] = [];
    expect(await call(move)).toContain(
      'Leave 1 of "Person 2" (employee 2) updated. What it was before could not be read.'
    );
    // Then any value that the answer shows may be a new one, and none is an error
    expect(await call({ ...move, description: 'Moved' })).toMatch(
      /^Leave 1 of .* updated, but .* the value given for description: /
    );
    expect(await call({ action: 'update', id: 1, description: 'Moved' })).toMatch(
      /^Error: The update of leave 1 .* new value of description\. /
    );
  });

  it('does not keep the answer of a write waiting for the leave or the name', async () => {
    vi.useFakeTimers();
    try {
      const answer = globalThis.fetch;
      vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
        if ((init?.method ?? 'GET') === 'GET') return new Promise(() => undefined);
        const record = (await (await answer(url, init)).json()) as object;
        return Response.json({ ...record, employee_id: '3', employee_full_name: null });
      });
      const updating = call(move);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await updating).toContain(
        'Leave 1 of employee 3 updated. What it was before could not be read.'
      );
    } finally {
      vi.useRealTimers();
    }
  });
});
