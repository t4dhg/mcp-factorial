/**
 * A token confirms the record that the preview showed
 *
 * A shift or a leave can change between the preview and the confirmation. The
 * token must not carry the old decision over to the new record.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  callAnswered,
  connect,
  inventEmployees,
  type StandInRequest,
} from '../../helpers/stand-in.js';
import { registerAttendanceTool } from '../../../tools/attendance.js';
import { registerTimeOffTool } from '../../../tools/time-off.js';
import { clearCache } from '../../../api.js';
import { clearResolvedNames } from '../../../attendance/identity.js';
import shiftsFixture from '../../fixtures/shifts.json' with { type: 'json' };

const TOKEN = /confirmation_token: (\S+)/;
const base = shiftsFixture.data[0];
let shift: Record<string, unknown>;
let leave: Record<string, unknown>;
let shiftStatus: number;
let approver: string;
let gone: Record<string, Record<string, unknown>>;
let personStatus = 200;
let openStatus: number;
let leaves: Record<string, unknown>[];
let worked: Record<string, unknown>[];
let open: Record<string, unknown>[];
let writes: StandInRequest[];

beforeEach(() => {
  clearCache();
  clearResolvedNames();
  writes = [];
  shiftStatus = 200;
  approver = '4';
  gone = {};
  personStatus = 200;
  openStatus = 200;
  leaves = [];
  worked = [];
  open = [];
  shift = {
    ...base,
    id: '555',
    employee_id: '3',
    date: '2026-03-02',
    clock_in: '09:00',
    clock_out: '17:00',
    reference_date: '2026-03-02',
    observations: null,
    location_type: null,
    workplace_id: null,
    half_day: null,
    workable: true,
  };
  leave = {
    id: '301',
    employee_id: '3',
    leave_type_id: '12',
    leave_type_name: 'Holidays',
    start_on: '2026-04-01',
    finish_on: '2026-04-01',
    start_time: null,
    hours_amount_in_cents: null,
    half_day: 'beggining_of_day',
    approved: null,
    description: null,
    deleted_at: null,
  };
  vi.stubEnv('FACTORIAL_API_KEY', 'test-key');
  vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '1');
  vi.stubEnv('FACTORIAL_ALLOW_COMPANY_KEY_APPROVALS', 'true');
  vi.stubGlobal('fetch', (input: string | URL, init?: RequestInit) => {
    const url = new URL(input);
    const path = url.pathname.replace(/^.*\/resources/, '');
    const method = init?.method ?? 'GET';
    if (method !== 'GET') {
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      writes.push({ method, path, query: url.searchParams, body });
      if (path.startsWith('/timeoff')) return Promise.resolve(Response.json(leave));
      if (path.startsWith('/attendance/edit')) {
        return Promise.resolve(Response.json({ id: '9', ...body }));
      }
      return Promise.resolve(Response.json({ ...shift, ...body }));
    }
    const people = inventEmployees(4).map(person => ({
      ...person,
      timeoff_manager_id: approver,
      ...gone[person.id],
    }));
    const id = path.split('/').at(-1);
    if (path.startsWith('/attendance/shifts/')) {
      return Promise.resolve(Response.json(shift, { status: shiftStatus }));
    }
    if (path.startsWith('/timeoff/leaves/')) return Promise.resolve(Response.json(leave));
    if (path.startsWith('/employees/employees/')) {
      return Promise.resolve(
        Response.json(people.find(person => person.id === id) ?? {}, {
          status: Number(id) > 4 ? 404 : personStatus,
        })
      );
    }
    if (path === '/attendance/open_shifts' && (open.length > 0 || openStatus !== 200)) {
      return Promise.resolve(
        Response.json({ data: open, meta: { has_next_page: false } }, { status: openStatus })
      );
    }
    const plans = /^\/(attendance\/(shifts|estimated_times|worked_times|reviews)|timeoff\/leaves)$/;
    if ((url.searchParams.has('start_on') || url.searchParams.has('from')) && plans.test(path)) {
      const data = path.endsWith('leaves') ? leaves : path.endsWith('worked_times') ? worked : [];
      return Promise.resolve(Response.json({ data, meta: { has_next_page: false } }));
    }
    const isOpen = /^\/attendance\/(open_)?shifts$/.test(path) && shift.clock_out === null;
    return Promise.resolve(
      Response.json({
        data: isOpen ? [{ ...shift, status: 'opened' }] : people,
        meta: { has_next_page: false },
      })
    );
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const shiftCalls = [
  ['update', { action: 'update', id: 555, clock_out: '18:00' }],
  ['delete', { action: 'delete', id: 555, confirm: true }],
  [
    'edit request',
    {
      action: 'create_edit_request',
      request_type: 'delete_shift',
      employee_id: 3,
      attendance_shift_id: 555,
      reason: 'entered twice',
    },
  ],
] as const;

const changes: Array<[string, Record<string, unknown>, string]> = [
  ['owner', { employee_id: '2' }, 'Person 2'],
  ['day', { date: '2026-03-09' }, '2026-03-09 09:00-17:00'],
  ['start', { clock_in: '08:00' }, '08:00-17:00'],
  ['end', { clock_out: '23:00' }, '09:00-23:00'],
  ['observations', { observations: 'Visit\u2028\u202eto' }, 'observations="Visit  to"'],
  ['place', { location_type: 'business_trip' }, 'location_type="business_trip"'],
  ['workplace', { workplace_id: '7' }, 'workplace_id="7"'],
  ['day it counts for', { reference_date: '2026-03-01' }, 'reference_date="2026-03-01"'],
  ['half day', { half_day: 'end_of_day' }, 'half_day="end_of_day"'],
  ['kind', { workable: false }, 'workable=false'],
];

const confirmed = async (args: Record<string, unknown>, between: () => void) => {
  const client = await connect(registerAttendanceTool);
  const preview = await callAnswered(client, 'factorial_attendance', args);
  between();
  const answer = await callAnswered(client, 'factorial_attendance', {
    ...args,
    confirmation_token: TOKEN.exec(preview)?.[1],
  });
  return { preview, answer };
};

describe('a shift that changed after the preview', () => {
  describe.each(shiftCalls)('%s', (_name, args) => {
    it.each(changes)('another %s: the token is refused and the change shown', async (...row) => {
      const [, change, shown] = row;
      const { preview, answer } = await confirmed(args, () => Object.assign(shift, change));
      expect(preview).not.toContain(shown);
      expect(answer).toContain('The plan changed');
      expect(answer).toContain(shown);
      expect(writes).toEqual([]);
    });

    it('shows the clock time and not the placeholder day of Factorial', async () => {
      const times = { clock_in: '2000-01-01T09:00:00Z', clock_out: '2000-01-01T17:00:00.000Z' };
      Object.assign(shift, times);
      const { preview, answer } = await confirmed(args, () =>
        Object.assign(shift, { clock_out: '2000-01-01T17:00:30Z' })
      );
      expect(preview).toContain('2026-03-02 09:00-17:00');
      expect(preview).not.toContain('2000-01-01');
      expect(answer).toContain('2026-03-02 09:00-17:00:30');
      expect(answer).toContain('The plan changed');
      expect(writes).toEqual([]);
    });

    it('goes through when only the time of the last change differs', async () => {
      await confirmed(args, () => Object.assign(shift, { updated_at: '2026-03-10T10:00:00Z' }));
      expect(writes).toHaveLength(1);
    });
  });

  it.each(shiftCalls)('%s: goes through when nothing changed', async (_name, args) => {
    const client = await connect(registerAttendanceTool);
    const preview = await callAnswered(client, 'factorial_attendance', args);
    await callAnswered(client, 'factorial_attendance', {
      ...args,
      confirmation_token: TOKEN.exec(preview)?.[1],
    });
    expect(writes).toHaveLength(1);
  });
});

describe('a token of another call', () => {
  const day = { employee_id: 3, date: '2026-03-03' };
  const update = { action: 'update', id: 555, clock_out: '18:00' };
  const create = { action: 'create', ...day, clock_in: '09:00', clock_out: '13:00' };
  const request = { ...shiftCalls[2][1], request_type: 'update_shift', clock_out: '18:00' };
  const clockIn = { action: 'clock_in', ...day, time: '09:00' };
  const clockOut = { action: 'clock_out', employee_id: 3, date: '2026-03-02', time: '18:00' };
  const cases: Array<[Record<string, unknown>, Array<Record<string, unknown>>]> = [
    [
      update,
      [
        { clock_out: '23:00' },
        { clock_in: '07:00' },
        { date: '2026-03-04' },
        { observations: 'x' },
        { location_type: 'work_from_home' },
        { workable: false },
        { reference_date: '2026-03-04' },
      ],
    ],
    [
      create,
      [
        { clock_out: '23:00' },
        { clock_in: '07:00' },
        { date: '2026-03-04' },
        { employee_id: 2 },
        { observations: 'x' },
        { workable: false },
      ],
    ],
    [request, [{ clock_out: '23:00' }, { reason: 'x' }, { employee_id: 2 }, { observations: 'x' }]],
    [clockIn, [{ time: '07:00' }, { date: '2026-03-04' }, { employee_id: 2 }]],
    [clockOut, [{ time: '23:00' }, { observations: 'x' }]],
  ];

  it.each(cases.flatMap(([args, others]) => others.map(other => ({ args, other }))))(
    'confirms nothing: $args.action with $other',
    async ({ args, other }) => {
      if (args.action === 'clock_out') shift.clock_out = null;
      const client = await connect(registerAttendanceTool);
      const preview = await callAnswered(client, 'factorial_attendance', args);
      const confirmation_token = TOKEN.exec(preview)?.[1];
      expect(confirmation_token, preview).toBeDefined();
      const changed = { ...args, ...other, confirmation_token };
      const answer = await callAnswered(client, 'factorial_attendance', changed);
      expect(TOKEN.exec(answer)?.[1]).not.toBe(confirmation_token);
      expect(answer).toMatch(TOKEN);
      expect(writes).toEqual([]);
    }
  );
});

it('asks before a shift is deleted, and says what it was, with the clock time', async () => {
  Object.assign(shift, {
    employee_id: '1',
    clock_in: '2000-01-01T09:00:00Z',
    clock_out: '2000-01-01T17:00:00Z',
  });
  const client = await connect(registerAttendanceTool);
  for (const confirm of [undefined, true]) {
    const text = await callAnswered(client, 'factorial_attendance', {
      action: 'delete',
      id: 555,
      confirm,
    });
    expect(text).toContain('2026-03-02 09:00-17:00');
    expect(text).not.toContain('2000-01-01');
  }
  expect(writes).toHaveLength(1);
});

describe('clocking somebody else out now', () => {
  const args = { action: 'clock_out', employee_id: 3 };
  const work = () => ({ ...shift, clock_out: null, status: 'opened' });

  it('names what is open, and the confirmation goes through', async () => {
    open = [work()];
    const { preview, answer } = await confirmed(args, () => {});
    expect(preview).toContain('Open now: shift 555, since 2026-03-02 09:00.');
    expect(preview).not.toContain('Factorial decides which one');
    expect(answer).toContain('Clock out recorded for Person 3 (3)');
    expect(writes).toHaveLength(1);
  });

  it.each([
    ['a break', () => (open = [{ ...work(), id: '556', workable: false }]), 'shift 556, since'],
    ['another start', () => (open = [{ ...work(), clock_in: '10:00' }]), '2026-03-02 10:00'],
    ['a second one', () => open.push({ ...work(), id: '557' }), 'Factorial decides which one'],
    ['a failed read', () => (openStatus = 403), 'could not be read: look at status first'],
    ['a kind', () => (open = [{ ...work(), workable: false }]), '09:00 (a break).'],
  ])('refuses the token when what is open became %s', async (_, between, shown) => {
    open = [work()];
    const { preview, answer } = await confirmed(args, between);
    expect(preview).not.toContain(shown);
    expect(answer).toContain('The plan changed');
    expect(answer).toContain('could be read only one of the two times');
    expect(answer).toContain(shown);
    expect(writes).toEqual([]);
  });

  it('does not mind the order in which Factorial gives them', async () => {
    open = [work(), { ...work(), id: '557' }];
    await confirmed(args, () => open.reverse());
    expect(writes).toHaveLength(1);
  });

  it('says that nothing is open', async () => {
    const client = await connect(registerAttendanceTool);
    shift.employee_id = '2';
    open = [work()];
    const preview = await callAnswered(client, 'factorial_attendance', args);
    expect(preview).toContain('Nothing is open for this person');
  });

  it('asks nothing more for the own record', async () => {
    openStatus = 500;
    const client = await connect(registerAttendanceTool);
    const own = { action: 'clock_out', employee_id: 1 };
    const answer = await callAnswered(client, 'factorial_attendance', own);
    expect(answer).not.toContain('look at status first');
    expect(writes).toHaveLength(1);
  });
});

it.each([
  [
    'log_days',
    { days: [{ date: '2026-03-03', segments: [{ clock_in: '09:00', clock_out: '13:00' }] }] },
  ],
  ['create', { date: '2026-03-03', clock_in: '09:00', clock_out: '13:00' }],
  ['update', { id: 555, date: '2026-03-03' }],
  ['clock_in', { date: '2026-03-03', time: '09:00' }],
  ['clock_in', {}],
  ['clock_out', {}],
  ['create_edit_request', { date: '2026-03-03', clock_in: '09:00', reason: 'forgot' }],
])('%s: the token is refused when the person has left since', async (action, more) => {
  const { preview, answer } = await confirmed({ action, employee_id: 3, ...more }, () => {
    gone = { 3: { terminated_on: '2026-03-02' } };
  });
  expect(preview).toMatch(TOKEN);
  expect(answer).toContain('The plan changed');
  expect(answer).toContain('The last day of this person at the company is 2026-03-02');
  expect(writes).toEqual([]);
});

it.each([
  ['update', { id: 555, clock_out: '16:00' }],
  ['update', { id: 555, reference_date: '2026-03-02' }],
  ['clock_out', { date: '2026-03-02', time: '17:00' }],
  [
    'create_edit_request',
    { request_type: 'delete_shift', attendance_shift_id: 555, reason: 'entered twice' },
  ],
])('%s: the day of the shift is compared with the last day of the person', async (action, more) => {
  if (action === 'clock_out') {
    shift.clock_out = null;
    open = [{ ...shift, status: 'opened' }];
  }
  const args = { action, employee_id: 3, ...more };
  const { preview, answer } = await confirmed(args, () => {
    gone = { 3: { terminated_on: '2026-02-27' } };
  });
  expect(preview).toMatch(TOKEN);
  expect(preview).not.toContain('The last day of this person');
  expect(answer).toContain('The plan changed');
  expect(answer).toContain('The last day of this person at the company is 2026-02-27');
  expect(answer).toContain('could be read only one of the two times');
  expect(writes).toEqual([]);
});

it('an edit request that was filed says that the day is after the last one', async () => {
  gone = { 3: { terminated_on: '2026-02-27' } };
  const args = { date: '2026-03-02', clock_in: '09:00', reason: 'forgot' };
  const { answer } = await confirmed(
    { action: 'create_edit_request', employee_id: 3, ...args },
    () => {}
  );
  expect(answer).toContain('Edit request 9 filed');
  expect(answer).toContain('The last day of this person at the company is 2026-02-27');
});

it('takes a shift that ends after midnight as one of the day on which it began', async () => {
  gone = { 3: { terminated_on: '2026-03-02' } };
  Object.assign(shift, { clock_in: '22:00', clock_out: null });
  open = [{ ...shift, status: 'opened' }];
  const args = { action: 'clock_out', employee_id: 3, date: '2026-03-03', time: '06:00' };
  const { preview } = await confirmed(args, () => {});
  expect(preview).toContain('closing shift 555');
  expect(preview).not.toContain('The last day of this person');
  expect(writes).toHaveLength(1);
});

it.each([
  ['update', { id: 555 }],
  ['create', { date: '2026-03-02', clock_in: '09:00', clock_out: '17:00' }],
])('%s: the day that the shift counts for is compared too', async (action, more) => {
  gone = { 3: { seniority_calculation_date: '2026-03-02', terminated_on: '2026-03-02' } };
  const said = async (reference_date: string) =>
    (await confirmed({ action, employee_id: 3, ...more, reference_date }, () => {})).preview;
  const [before, same, after] = [
    await said('2026-03-01'),
    await said('2026-03-02'),
    await said('2026-03-03'),
  ];
  expect(before).toContain('seniority of this person from 2026-03-02');
  expect(before).not.toContain('The last day');
  expect(same).not.toMatch(/seniority of|The last day/);
  expect(after).toContain('The last day of this person at the company is 2026-03-02');
  expect(after).not.toContain('seniority of');
});

it('refuses once, with the reason, when the person could be read only once', async () => {
  const args = { action: 'clock_in', employee_id: 3 };
  const { answer } = await confirmed(args, () => (personStatus = 403));
  expect(writes).toEqual([]);
  expect(answer).toContain('could not be read');
  expect(answer).toContain('could be read only one of the two times');
});

it('says after the own entry of a past day that it is after the last day, and not when clocking in now', async () => {
  gone = { 1: { terminated_on: '2026-02-27' } };
  const client = await connect(registerAttendanceTool);
  const own = { action: 'clock_in', employee_id: 1 };
  const past = { ...own, date: '2026-03-02', time: '09:00' };
  const words = 'The last day of this person at the company is 2026-02-27';
  expect(await callAnswered(client, 'factorial_attendance', past)).toContain(words);
  expect(await callAnswered(client, 'factorial_attendance', own)).not.toContain(words);
  expect(writes).toHaveLength(2);
});

describe.each([
  [
    'log_days',
    { days: [{ date: '2026-03-03', segments: [{ clock_in: '09:00', clock_out: '13:00' }] }] },
  ],
  [
    'log_range',
    {
      start_on: '2026-03-03',
      end_on: '2026-03-03',
      segments: [{ clock_in: '09:00', clock_out: '13:00' }],
    },
  ],
])('%s: what is there changed after the preview', (action, more) => {
  const args = { action, employee_id: 3, ...more };
  const asked = (id: number) => ({
    ...leave,
    ...{ id: String(id), employee_id: '3', approved: null, half_day: null },
    ...{ start_on: '2026-03-03', finish_on: '2026-03-03' },
  });
  const day = { id: '1', employee_id: '3', date: '2026-03-03', tracked_minutes: 0 };
  beforeEach(() => {
    worked = [{ ...day, day_type: 'workday' }];
    const [plain, expected] = [globalThis.fetch, { ...day, expected_minutes: 480 }];
    vi.stubGlobal('fetch', (input: string, init?: RequestInit) =>
      String(input).includes('/estimated_times')
        ? Promise.resolve(Response.json({ data: [expected], meta: { has_next_page: false } }))
        : plain(input, init)
    );
  });

  it('refuses the token when a leave was asked for since', async () => {
    const { preview, answer } = await confirmed(args, () => (leaves = [asked(71)]));
    expect(preview).toMatch(TOKEN);
    expect(answer).toContain('The plan changed');
    expect(answer).toContain('could be read only one of the two times');
    expect(answer).toContain('(leave 71)');
    expect(writes).toEqual([]);
  });

  it('refuses it also when that leave is not among the first few', async () => {
    leaves = [1, 2, 3, 4, 5, 6].map(asked);
    const { preview, answer } = await confirmed(args, () => (leaves[5] = asked(7)));
    expect(preview).toContain('; and 1 more');
    expect(answer).toContain('The plan changed');
    expect(writes).toEqual([]);
  });

  it('refuses it when a day is of a kind that is not known by then', async () => {
    const { preview, answer } = await confirmed(args, () => (worked[0].day_type = 'other'));
    expect(preview).toMatch(TOKEN);
    expect(answer).toContain('The plan changed');
    expect(writes).toEqual([]);
  });

  it('does not mind the order in which Factorial gives the leaves', async () => {
    leaves = [asked(71), asked(72)];
    const { answer } = await confirmed(args, () => leaves.reverse());
    expect(answer).not.toContain('The plan changed');
    expect(writes.length).toBeGreaterThan(0);
  });
});

describe('an edit request for a shift', () => {
  it("warns when the shift is another person's", async () => {
    const client = await connect(registerAttendanceTool);
    const args = { ...shiftCalls[2][1], employee_id: 2 };
    const preview = await callAnswered(client, 'factorial_attendance', args);
    expect(preview).toContain('for Person 2 (2)');
    expect(preview).toContain('it belongs to Person 3 (3), NOT to the person');
    expect(writes).toEqual([]);
  });

  it('says nothing of the kind for their own shift', async () => {
    const client = await connect(registerAttendanceTool);
    const preview = await callAnswered(client, 'factorial_attendance', shiftCalls[2][1]);
    expect(preview).not.toContain('belongs to');
  });

  it('can be confirmed while the shift stays unreadable, whatever the reason', async () => {
    shiftStatus = 404;
    await confirmed(shiftCalls[2][1], () => (shiftStatus = 403));
    expect(writes).toHaveLength(1);
  });

  it('shows no detail that the shift does not hold', async () => {
    const client = await connect(registerAttendanceTool);
    for (const args of shiftCalls.map(([, call]) => call)) {
      const preview = await callAnswered(client, 'factorial_attendance', args);
      expect(preview).toContain('2026-03-02 09:00-17:00');
      expect(preview).not.toMatch(/17:00 \(|null|workable/);
    }
  });

  it('says that the shift could be read only one of the two times', async () => {
    const { answer } = await confirmed(shiftCalls[2][1], () => (shiftStatus = 403));
    expect(answer).toContain('could be read only one of the two times');
    expect(writes).toEqual([]);
  });

  it('still warns when the owner of the shift cannot be read', async () => {
    shift.employee_id = '99';
    const client = await connect(registerAttendanceTool);
    const preview = await callAnswered(client, 'factorial_attendance', shiftCalls[2][1]);
    expect(preview).toContain('it belongs to employee (99), NOT to the person');
    expect(preview).toMatch(TOKEN);
  });

  it('says that the owner was not checked when the shift cannot be read', async () => {
    shiftStatus = 404;
    const client = await connect(registerAttendanceTool);
    const preview = await callAnswered(client, 'factorial_attendance', shiftCalls[2][1]);
    expect(preview).toMatch(/whose it is was not checked: \S.*\n/);
    expect(preview).toMatch(TOKEN);
  });
});

describe('a leave decided for another approver', () => {
  const args = {
    action: 'approve',
    id: 301,
    override_approver: true,
    override_reason: 'Person 4 asked me',
  };

  const decided = async (between: () => void, more: Record<string, unknown> = {}) => {
    const client = await connect(registerTimeOffTool);
    const preview = await callAnswered(client, 'factorial_time_off', { ...args, ...more });
    between();
    const answer = await callAnswered(client, 'factorial_time_off', {
      ...args,
      ...more,
      confirmation_token: TOKEN.exec(preview)?.[1],
    });
    return { preview, answer };
  };

  it.each([
    ['the person', '3'],
    ['the approver', '4'],
  ])('refuses the token when %s has left since', async (_, id) => {
    const { preview, answer } = await decided(() => {
      gone = { [id]: { active: false, terminated_on: '2026-03-02' } };
    });
    expect(preview).toMatch(TOKEN);
    expect(answer).toContain('The plan changed');
    expect(answer).toContain('could be read only one of the two times');
    expect(answer).toContain(`(employee ${id}), who is not active`);
    expect(writes).toEqual([]);
  });

  it.each([
    ['day', { finish_on: '2026-04-20' }, '2026-04-01 to 2026-04-20'],
    ['half day', { half_day: null }, '("Holidays")'],
    ['leave type', { leave_type_id: '99', leave_type_name: null }, 'leave type 99'],
    ['start', { start_time: '10:00' }, 'from 10:00'],
    ['start in the other form', { start_time: '2000-01-01T10:00:00Z' }, ', from 10:00'],
    ['length', { hours_amount_in_cents: 450 }, '4.5 hours'],
    ['note', { description: 'Moved' }, 'note "Moved"'],
    ['state', { deleted_at: '2026-03-30T08:00:00Z' }, 'CANCELLED on 2026-03-30'],
  ])('another %s after the preview is shown before it is sent', async (_name, change, shown) => {
    const { preview, answer } = await decided(() => Object.assign(leave, change));
    expect(preview).toContain('("Holidays", half day (beggining_of_day))');
    expect(answer).toContain('The plan changed');
    expect(answer).toContain(shown);
    expect(writes).toEqual([]);
  });

  it('goes through when nothing changed', async () => {
    await decided(() => undefined);
    expect(writes).toHaveLength(1);
  });

  it.each(['approve', 'reject'])(
    '%s: the token of an override does not decide it once the caller is the approver',
    async action => {
      const { answer } = await decided(
        () => {
          approver = '1';
          leave.finish_on = '2026-04-20';
        },
        { action, confirm: true }
      );
      expect(answer).toContain('You are the approver of this leave');
      expect(writes).toEqual([]);
    }
  );

  it('a refusal does not tell the leave type to somebody who is not the approver', async () => {
    const client = await connect(registerTimeOffTool);
    const refusal = await callAnswered(client, 'factorial_time_off', {
      action: 'approve',
      id: 301,
    });
    expect(refusal).toContain('Refused');
    expect(refusal).not.toContain('Holidays');
  });
});

it('a live clock-in says which moment is recorded', async () => {
  const client = await connect(registerAttendanceTool);
  const preview = await callAnswered(client, 'factorial_attendance', {
    action: 'clock_in',
    employee_id: 3,
  });
  expect(preview).toContain('what is recorded is the moment of the confirming call');
  const declared = await callAnswered(client, 'factorial_attendance', {
    action: 'clock_in',
    employee_id: 3,
    date: '2026-03-02',
    time: '09:00',
  });
  expect(declared).toMatch(TOKEN);
  expect(declared).not.toContain('confirming call');
});
