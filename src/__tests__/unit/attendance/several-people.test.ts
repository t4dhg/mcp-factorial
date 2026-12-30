import { inventEmployees } from '../../helpers/stand-in.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

vi.stubEnv('FACTORIAL_API_KEY', 'test-key');

const { registerAttendanceTool } = await import('../../../tools/attendance.js');
const { clearResolvedNames } = await import('../../../attendance/identity.js');
const { clearCache, getEmployee, getEmployeesTogether } = await import('../../../api.js');

type Answer = { content: Array<{ text: string }>; isError?: boolean };
let handler: (args: Record<string, unknown>) => Promise<Answer>;
registerAttendanceTool({
  registerTool: (_name: string, _config: unknown, fn: typeof handler) => {
    handler = fn;
  },
} as unknown as McpServer);

/** Monday to Thursday, the last of them today */
const DAYS = ['2026-03-02', '2026-03-03', '2026-03-04', '2026-03-05'];
const window = { start_on: DAYS[0], end_on: DAYS[3] };

type Row = Record<string, unknown>;
let company: Record<string, Row[] | Row | number>;
let people: Record<string, Row | number>;
let asked: URL[];

const perDay = (employee_id: string, values: Array<number | null>, field: string): Row[] =>
  DAYS.flatMap((date, i) =>
    values[i] === null
      ? []
      : [{ id: `${employee_id}${i}`, employee_id, date, day_type: 'workday', [field]: values[i] }]
  );

const audit = async (args: Row = {}): Promise<string> =>
  (await handler({ action: 'audit', tolerance_minutes: 5, ...window, ...args })).content[0].text;

describe('audit of several people', () => {
  beforeEach(() => {
    clearCache();
    clearResolvedNames();
    asked = [];
    vi.stubEnv('TZ', 'UTC');
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-03-05T18:00:00Z') });
    people = {
      2: { ...inventEmployees(1)[0], id: '2', full_name: 'Person\nTwo' },
      3: {
        ...inventEmployees(1)[0],
        ...{ id: '3', full_name: 'Person Three', active: false, terminated_on: '2026-03-03' },
      },
    };
    company = {
      '/attendance/worked_times': [
        ...perDay('2', [480, 0, 300, 600], 'tracked_minutes'),
        ...perDay('3', [240, 240, 60, 0], 'tracked_minutes'),
        ...perDay('9', [999, 999, 999, 999], 'tracked_minutes'),
      ],
      '/attendance/estimated_times': [
        ...perDay('2', [480, 480, 480, 480], 'expected_minutes'),
        ...perDay('3', [240, 240, null, null], 'expected_minutes'),
      ],
      // Read when a person is not found by ID
      '/employees/employees': [{ id: '7', full_name: 'Person Seven', active: true }],
      '/attendance/shifts': [],
      '/timeoff/leaves': [],
      '/attendance/reviews': [{ id: '1', employee_id: '2', date: DAYS[0] }],
    };
    vi.stubGlobal('fetch', (input: string) => {
      const url = new URL(input);
      asked.push(url);
      const path = url.pathname.split('/resources')[1];
      const id = path.match(/^\/employees\/employees\/(\d+)$/)?.[1];
      const body = id ? people[id] : company[path];
      if (body === undefined || typeof body === 'number') {
        return Promise.resolve(new Response('{}', { status: (body as number) ?? 404 }));
      }
      return Promise.resolve(Response.json(Array.isArray(body) ? { data: body } : body));
    });
  });
  afterEach(() => vi.useRealTimers());

  it('gives the totals of each, from one read of the days', async () => {
    const lines = (await audit({ employee_ids: [3, 2, 3] })).split('\n');
    expect(lines[0]).toBe('Attendance of 2 people, 2026-03-02 to 2026-03-05');
    expect(lines.slice(lines.indexOf('') + 1)).toEqual([
      '- Person Three (3): target 8h, tracked 9h; days: 2 complete, 2 no_contract_data',
      '  Factorial gives no expected hours for 2 past days, which the target leaves out (tracked on them: 1h).',
      '  Days without contract data (2026-03-04 to 2026-03-05) are usually before the start or after the end of employment. If that is not the case here, the read is incomplete and these totals must not be trusted.',
      '  The last day of this person at the company is 2026-03-03: ask whether hours on a day after it are right.',
      '- Person Two (2): target 32h, tracked 23h; days: 1 complete, 1 missing, 1 short, 1 over; 1 signed off',
      '  Days missing: 2026-03-03.',
      '  Days short: 2026-03-04.',
    ]);
    const reads = asked.filter(({ pathname }) => pathname.endsWith('/worked_times'));
    expect(reads).toHaveLength(1);
    expect(reads[0].searchParams.getAll('employee_ids[]')).toEqual(['3', '2']);
    // One read of each person, whatever is looked up about them
    expect(asked.filter(({ pathname }) => /employees\/\d+$/.test(pathname))).toHaveLength(2);
  });

  it('gives each person the same totals as an audit of that person', async () => {
    const both = await audit({ employee_ids: [2, 3] });
    for (const [id, target, tracked] of [
      [2, '32h', '23h'],
      [3, '8h', '9h'],
    ]) {
      expect(await audit({ employee_id: id })).toMatch(
        new RegExp(`workday expected ${target}, .* tracked ${tracked};`)
      );
      expect(both).toContain(`(${id}): target ${target}, tracked ${tracked};`);
    }
  });

  it('takes approved leave of the person off, and says what is still open for whom', async () => {
    const leave = { description: null, half_day: null, deleted_at: null, leave_type_id: '1' };
    company['/timeoff/leaves'] = [
      {
        ...leave,
        id: '1',
        employee_id: '2',
        start_on: DAYS[1],
        finish_on: DAYS[1],
        approved: true,
      },
      {
        ...leave,
        id: '2',
        employee_id: '3',
        start_on: DAYS[0],
        finish_on: DAYS[0],
        approved: null,
      },
      {
        ...leave,
        id: '3',
        employee_id: '2',
        start_on: DAYS[2],
        finish_on: DAYS[2],
        approved: true,
        half_day: 'end_of_day',
      },
    ];
    company['/attendance/worked_times'] = perDay('2', [480, 0, 60, 480], 'tracked_minutes');
    const [two, three] = (await audit({ employee_ids: [2, 3] })).split('\n- ').slice(1);
    expect(two).toContain('target 20h, tracked 17h;');
    expect(two).toContain('half a day of leave: 2026-03-04.');
    vi.setSystemTime(new Date('2026-03-04T18:00:00Z'));
    clearCache();
    expect(await audit({ employee_ids: [2] })).toContain(
      'half a day of leave: 2026-03-04 (today, not over).'
    );
    expect(two).not.toContain('not decided yet');
    expect(three).toContain('Leave asked for and not decided yet: 2026-03-02 (leave 2)');
  });

  it('says once what holds for everybody', async () => {
    company['/attendance/reviews'] = 403;
    const text = await audit({ employee_ids: [2, 3] });
    for (const said of ['Signed-off days could not be read', 'Today, 2026-03-05, is not over']) {
      expect(text.split(said)).toHaveLength(2);
    }
    expect(text).not.toContain('format and statuses');
    for (const unused of [{ format: 'table' }, { statuses: ['missing'] }]) {
      expect(await audit({ employee_ids: [2], ...unused })).toMatch(/^format and statuses are/);
    }
  });

  it('says of a day that lacks hours that it is today, for the person whose day it is', async () => {
    company['/attendance/worked_times'] = perDay('2', [480, 480, 480, 0], 'tracked_minutes');
    expect(await audit({ employee_ids: [2] })).toContain(
      '\n  Days missing: 2026-03-05 (today, not over).'
    );
    company['/attendance/worked_times'] = perDay('2', [480, 0, 480, 60], 'tracked_minutes');
    const text = await audit({ employee_ids: [2] });
    expect(text).toContain('Days missing: 2026-03-03.');
    expect(text).toContain('Days short: 2026-03-05 (today, not over).');
    // Where this person works it is the next day already
    people[2] = { id: '2', full_name: 'Person Two', active: true, location_id: '7' };
    company['/locations/locations/7'] = { id: '7', timezone: 'Pacific/Auckland' };
    clearCache();
    expect(await audit({ employee_ids: [2] })).toContain('Days short: 2026-03-05.');
  });

  it('says once for each zone that today is not over, when it is in the window of all', async () => {
    for (const [id, location_id] of [
      [2, '7'],
      [3, '8'],
      [4, '8'],
    ] as const) {
      people[id] = { id: String(id), full_name: `Person ${id}`, active: true, location_id };
    }
    company['/locations/locations/7'] = { id: '7', timezone: 'Atlantic/Canary' };
    company['/locations/locations/8'] = { id: '8', timezone: 'Europe/Madrid' };
    const text = await audit({ employee_ids: [2, 3, 4] });
    const [top, ...rows] = text.split('\n- ');
    expect(top.match(/is not over: it is \d\d:00 in [\w/]+/g)).toEqual([
      'is not over: it is 18:00 in Atlantic/Canary',
      'is not over: it is 19:00 in Europe/Madrid',
    ]);
    expect(rows).toHaveLength(3);
    for (const row of rows) expect(row).not.toContain('is not over');
  });

  it('says of whom a day is not over, when they are in different places', async () => {
    people[3] = { id: '3', full_name: 'Person Three', active: true, location_id: '7' };
    people[4] = { id: '4', full_name: 'Person Four', active: true, location_id: '8' };
    company['/locations/locations/7'] = { id: '7', timezone: 'Pacific/Auckland' };
    company['/locations/locations/8'] = { id: '8', timezone: 'Europe/Madrid' };
    const [top, four, three, two] = (await audit({ employee_ids: [4, 3, 2] })).split('\n- ');
    expect(top).not.toContain('is not over');
    expect(top).not.toContain('time zone');
    expect(three).not.toContain('is not over');
    expect(three).not.toContain('time zone');
    expect(four).toContain('is not over: it is 19:00 in Europe/Madrid');
    expect(four).not.toContain('is not known');
    expect(two).toContain('is not over: it is 18:00');
    expect(two).toContain("The time zone of the person's location is not known");
  });

  it('keeps the shifts and the days that cannot be read with their person', async () => {
    const unsaid = [
      'reference_date',
      'in_source',
      'out_source',
      'observations',
      'location_type',
      'half_day',
      'minutes',
      'workplace_id',
      'time_settings_break_configuration_id',
    ].map(field => [field, null]);
    company['/attendance/shifts'] = [
      {
        ...Object.fromEntries(unsaid),
        id: '1',
        employee_id: '2',
        date: DAYS[0],
        clock_in: '09:00',
        clock_out: null,
        workable: true,
      },
    ];
    company['/attendance/worked_times'] = [
      ...perDay('2', [480, 480, 480, 480], 'tracked_minutes'),
      ...perDay('3', [240, 240, 0, 0], 'tracked_minutes').map((row, i) =>
        i === 1 ? { ...row, day_type: 'something_new' } : row
      ),
    ];
    const [two, three] = (await audit({ employee_ids: [2, 3] })).split('\n- ').slice(1);
    expect(two).toContain('Shifts without a clock-out: 2026-03-02 from 09:00.');
    expect(three).not.toContain('clock-out');
    expect(three).toContain('something_new');
    expect(two).not.toContain('something_new');
  });

  it('uses the tolerance that was asked for, and names it', async () => {
    company['/attendance/worked_times'] = perDay('2', [480, 470, 460, 480], 'tracked_minutes');
    const loose = await audit({ employee_ids: [2], tolerance_minutes: 10 });
    expect(loose).toContain('days: 3 complete, 1 short');
    expect(loose).toContain('within 10 minutes of');
    expect(await audit({ employee_ids: [2] })).toContain('days: 2 complete, 2 short');
    company['/timeoff/leaves'] = [
      {
        id: '3',
        employee_id: '2',
        leave_type_id: '1',
        description: null,
        deleted_at: null,
        start_on: DAYS[2],
        finish_on: DAYS[2],
        approved: true,
        half_day: 'end_of_day',
      },
    ];
    company['/attendance/worked_times'] = perDay('2', [480, 480, 235, 480], 'tracked_minutes');
    expect(await audit({ employee_ids: [2] })).not.toContain('Fewer hours than the half');
    expect(await audit({ employee_ids: [2], tolerance_minutes: 4 })).toContain(
      'Fewer hours than the half'
    );
  });

  it('refuses nobody, both ways of asking, and somebody who is not there', async () => {
    expect(await audit({ employee_ids: [] })).toContain('names nobody. Nothing was read.');
    expect(await audit({ employee_ids: [2], employee_id: 3 })).toContain('not both.');
    for (const id of [0, 9007199254740993]) {
      expect((await handler({ action: 'audit', ...window, employee_ids: [2, id] })).isError).toBe(
        true
      );
    }
    expect(asked).toEqual([]);
    expect(await audit({ employee_ids: [88] })).toContain('Employee 88 could not be resolved');
    expect(await audit({ employee_ids: [88, 89] })).toContain(
      'Factorial gives no employee for any of these IDs: 88, 89.'
    );
    // No hours are read for nobody
    expect(asked.some(({ pathname }) => pathname.endsWith('/worked_times'))).toBe(false);
  });

  it('gives the others when nobody has one of the IDs, and says which', async () => {
    const text = await audit({ employee_ids: [88, 2, 89, 3] });
    expect(text).toMatch(
      /^Not in this answer, because Factorial gives no employee for these IDs: 88, 89\.\n\nAttendance of 2 people/
    );
    expect([...text.matchAll(/^- .*\((\d+)\)/gm)].map(([, id]) => id)).toEqual(['2', '3']);
    const read = asked.find(({ pathname }) => pathname.endsWith('/worked_times'));
    expect(read?.searchParams.getAll('employee_ids[]')).toEqual(['2', '3']);
  });

  it('is an error when an employee cannot be read for another reason', async () => {
    for (const status of [400, 403, 422]) {
      people[3] = status;
      const text = await audit({ employee_ids: [2, 3] });
      expect(text).toMatch(/^Error: /);
      expect(text).not.toContain('gives no employee');
    }
    delete people[3];
    expect(await audit({ employee_ids: [2, 3] })).toContain('gives no employee for this ID: 3.');
    // Nobody can be said not to exist when the list of people cannot be read
    clearCache();
    company['/employees/employees'] = 404;
    expect(await audit({ employee_ids: [2, 3] })).toContain('Employee 3 could not be resolved');
  });

  describe('of many', () => {
    const ids = Array.from({ length: 12 }, (_, i) => 100 + i);
    const person = (id: number) => ({ id: String(id), full_name: `Person ${id}`, active: true });
    const readAlone = () =>
      asked.filter(({ pathname }) => /\/employees\/employees\/\d/.test(pathname)).length;
    const readList = () =>
      asked.filter(({ pathname }) => pathname.endsWith('/employees/employees')).length;

    const lines = (text: string) => ids.filter(id => text.includes(`- Person ${id} (${id}):`));

    it('reads the people in one request, and one by one only who is not in it', async () => {
      company['/employees/employees'] = [person(7), ...ids.slice(1).map(person)];
      people[100] = person(100);
      const text = await audit({ employee_ids: ids });
      expect(text).toContain('Attendance of 12 people');
      expect(lines(text)).toEqual(ids);
      expect([readList(), readAlone()]).toEqual([1, 1]);
      const { searchParams } = asked.find(({ pathname }) => pathname.endsWith('/employees'))!;
      expect(searchParams.getAll('ids[]')).toEqual(ids.map(String));
      expect(searchParams.get('limit')).toBe('100');
      await audit({ employee_ids: ids });
      expect([readList(), readAlone()]).toEqual([1, 1]);
    });

    it('asks only for who was not read before', async () => {
      company['/employees/employees'] = ids.map(person);
      ids.forEach(id => (people[id] = person(id)));
      await audit({ employee_ids: ids.slice(0, 8) });
      await audit({ employee_ids: ids.slice(0, 9) });
      expect([readList(), readAlone()]).toEqual([1, 1]);
      await audit({ employee_ids: ids });
      expect([readList(), readAlone()]).toEqual([2, 1]);
      expect(
        asked.map(({ searchParams }) => searchParams.getAll('ids[]')).filter(some => some.length)
      ).toEqual([ids.slice(0, 8).map(String), ids.slice(9).map(String)]);
    });

    it('asks for 100 at a time', async () => {
      const many = Array.from({ length: 101 }, (_, i) => 100 + i);
      many.forEach(id => (people[id] = person(id)));
      company['/employees/employees'] = many.map(person);
      await getEmployeesTogether(many);
      expect(asked.map(({ searchParams }) => searchParams.getAll('ids[]').length)).toEqual([
        100, 1,
      ]);
    });

    it('keeps an ID too large for a number apart from its neighbour', async () => {
      const [id, next] = ['9007199254740993', '9007199254740992'];
      company['/employees/employees'] = [next, id, '5'].map(one => ({
        id: one,
        full_name: `Person ${one}`,
        active: true,
      }));
      await getEmployeesTogether([id, next, 5]);
      expect((await getEmployee(id)).full_name).toBe(`Person ${id}`);
      expect(asked).toHaveLength(1);
    });

    it('does not keep what a write overtook', async () => {
      company['/employees/employees'] = ids.map(person);
      ids.forEach(id => (people[id] = person(id)));
      const reading = getEmployeesTogether(ids);
      clearCache();
      await reading;
      await getEmployee(ids[0]);
      expect(readAlone()).toBe(1);
    });

    it('reads two one by one', async () => {
      ids.forEach(id => (people[id] = person(id)));
      await audit({ employee_ids: ids.slice(0, 2) });
      expect([readList(), readAlone()]).toEqual([0, 2]);
    });

    it('reads them one by one when the list is refused or holds no records', async () => {
      ids.forEach(id => (people[id] = person(id)));
      for (const answer of [403, 500, [null] as unknown as Row[]]) {
        company['/employees/employees'] = answer;
        clearCache();
        clearResolvedNames();
        asked = [];
        expect(lines(await audit({ employee_ids: ids }))).toEqual(ids);
        expect([readList(), readAlone()], JSON.stringify(answer)).toEqual([1, 12]);
      }
    });

    it('waits 5 seconds at most for the list', async () => {
      ids.forEach(id => (people[id] = person(id)));
      vi.useFakeTimers();
      const answer = fetch;
      vi.stubGlobal('fetch', (input: string) =>
        input.includes('ids%5B%5D') || input.includes('ids[]')
          ? new Promise(() => undefined)
          : answer(input)
      );
      let done = false;
      const reading = getEmployeesTogether(ids).then(() => (done = true));
      await vi.advanceTimersByTimeAsync(4_900);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(200);
      await reading;
      expect(done).toBe(true);
    });

    it('still says who is nobody', async () => {
      company['/employees/employees'] = ids.slice(1).map(person);
      const text = await audit({ employee_ids: ids });
      expect(text).toMatch(/gives no employee for this ID: 100\.\n\nAttendance of 11 people/);
    });
  });

  it('keeps every one of many people, in the order asked for', async () => {
    const ids = Array.from({ length: 12 }, (_, i) => 100 + i);
    ids.forEach(id => (people[id] = { id: String(id), full_name: `Person ${id}`, active: true }));
    const text = await audit({ employee_ids: ids });
    expect([...text.matchAll(/^- .*\((\d+)\)/gm)].map(([, id]) => Number(id))).toEqual(ids);
  });
});
