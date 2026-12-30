import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import shiftsFixture from '../../fixtures/shifts.json' with { type: 'json' };
import estimatedFixture from '../../fixtures/estimated-times.json' with { type: 'json' };
import workedFixture from '../../fixtures/worked-times.json' with { type: 'json' };
import leavesFixture from '../../fixtures/leaves.json' with { type: 'json' };

vi.stubEnv('FACTORIAL_API_KEY', 'test-key');

const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

const { registerAttendanceTool } = await import('../../../tools/attendance.js');
const { installAttribution } = await import('../../../auth/attribution.js');
const { confirmationManager } = await import('../../../confirmation.js');
const { clearResolvedNames } = await import('../../../attendance/identity.js');
const { clearCache } = await import('../../../api.js');
const { enumerateDates } = await import('../../../attendance/planner.js');

type Handler = (args: Record<string, unknown>) => Promise<{ content: Array<{ text: string }> }>;

function captureHandler(): Handler {
  let handler: Handler | undefined;
  const fake = {
    registerTool: (_name: string, _config: unknown, fn: Handler) => {
      handler = fn;
    },
  } as unknown as McpServer;
  registerAttendanceTool(fake);
  if (!handler) throw new Error('tool not registered');
  const registered = handler;
  // A preview is an answer, not an error: a client drops the token of an error
  handler = async args => {
    const result = await registered(args);
    if (TOKEN.test(result.content[0].text)) expect(result.isError).toBeUndefined();
    return result;
  };
  return handler;
}

/** Sibling of captureHandler that keeps the registered config instead of discarding it */
function captureConfig(): {
  description: string;
  inputSchema: Record<string, { description?: string }>;
} {
  let config: { description: string; inputSchema: Record<string, unknown> } | undefined;
  const fake = {
    registerTool: (_name: string, cfg: typeof config, _fn: unknown) => {
      config = cfg;
    },
  } as unknown as McpServer;
  registerAttendanceTool(fake);
  if (!config) throw new Error('tool not registered');
  return config as never;
}

const TOKEN = /confirmation_token: ([0-9a-f]{32})/;
const EMPLOYEE = {
  id: '2',
  first_name: 'Placeholder',
  last_name: 'Person',
  full_name: 'Placeholder Person',
};

/** Route mocked fetches by URL so Promise.all ordering does not matter */
function routeFetch(routes: {
  shifts?: unknown[];
  openShifts?: unknown[];
  leaves?: unknown[];
  reviews?: unknown[];
  person?: Record<string, unknown>;
  onPost?: (body: Record<string, unknown>) => unknown;
}) {
  mockFetch.mockImplementation(async (input: string, init?: { method?: string; body?: string }) => {
    const url = new URL(input);
    const path = url.pathname;
    const ok = (json: unknown, status = 200) => ({
      ok: true,
      status,
      json: async () => json,
      text: async () => '',
    });
    if (init?.method === 'POST' && path.endsWith('/attendance/shifts')) {
      const body = JSON.parse(init.body ?? '{}') as Record<string, unknown>;
      if (routes.onPost) {
        const answer = routes.onPost(body);
        return answer instanceof Response ? answer : ok(answer, 201);
      }
      return ok({ ...shiftsFixture.data[0], ...body, id: '999', minutes: 240 }, 201);
    }
    if (path.endsWith('/employees/employees/2')) return ok({ ...EMPLOYEE, ...routes.person });
    if (path.endsWith('/employees/employees/3'))
      return ok({ ...EMPLOYEE, id: '3', full_name: 'Other Colleague' });
    if (path.endsWith('/attendance/worked_times')) return ok({ data: workedFixture.data });
    if (path.endsWith('/attendance/estimated_times')) return ok({ data: estimatedFixture.data });
    if (path.endsWith('/attendance/shifts')) return ok({ data: routes.shifts ?? [] });
    if (path.endsWith('/attendance/open_shifts')) return ok({ data: routes.openShifts ?? [] });
    if (path.endsWith('/timeoff/leaves')) return ok({ data: routes.leaves ?? [] });
    if (path.endsWith('/attendance/reviews')) return ok({ data: routes.reviews ?? [] });
    throw new Error(`unexpected fetch ${init?.method ?? 'GET'} ${path}`);
  });
}

function posts(): Array<Record<string, unknown>> {
  return mockFetch.mock.calls
    .filter(([, init]) => (init as { method?: string } | undefined)?.method === 'POST')
    .map(([, init]) => JSON.parse((init as { body: string }).body) as Record<string, unknown>);
}

describe('factorial_attendance tool', () => {
  let call: Handler;

  beforeEach(() => {
    mockFetch.mockReset();
    clearCache();
    clearResolvedNames();
    confirmationManager.clear();
    vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.stubEnv('TZ', 'UTC');
    vi.setSystemTime(new Date('2027-01-15T10:00:00Z'));
    call = captureHandler();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const range = {
    action: 'log_range',
    employee_id: 2,
    start_on: '2026-12-21',
    end_on: '2026-12-31',
    segments: [{ clock_in: '09:00', clock_out: '13:00' }],
    skip_leave: true,
  };

  it('refuses an unbounded list', async () => {
    routeFetch({});
    const result = await call({ action: 'list', employee_id: 2 });
    expect(result.content[0].text).toMatch(/Refusing to list shifts without bounds/);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('list defaults to the configured identity and says so; [] asks for the whole company', async () => {
    vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '2');
    routeFetch({ shifts: [{ ...shiftsFixture.data[0], date: '2026-12-01' }] });
    const mine = await call({ action: 'list', start_on: '2026-12-01', end_on: '2026-12-31' });
    expect(mine.content[0].text).toContain(
      'Found 1 shift for employee 2 with start_on 2026-12-01 and end_on 2026-12-31 ('
    );
    const listUrl = new URL(
      mockFetch.mock.calls.find(([u]) => /attendance\/shifts/.test(u as string))![0] as string
    );
    expect(listUrl.searchParams.getAll('employee_ids[]')).toEqual(['2']);

    mockFetch.mockClear();
    const everyone = await call({
      action: 'list',
      employee_ids: [],
      start_on: '2026-12-01',
      end_on: '2026-12-31',
    });
    expect(everyone.content[0].text).toContain('company-wide (employee_ids: [] was passed)');
    const allUrl = new URL(
      mockFetch.mock.calls.find(([u]) => /attendance\/shifts/.test(u as string))![0] as string
    );
    expect(allUrl.searchParams.getAll('employee_ids[]')).toEqual([]);
  });

  it('list says which day was not one, and checks the others', async () => {
    const [shift] = shiftsFixture.data;
    routeFetch({
      shifts: ['2026-12-01', '2027-02-01'].map((date, i) => ({
        ...{ ...shift, id: String(i + 1), date, reference_date: date },
        updated_at: `${date}T10:00:00Z`,
      })),
    });
    const list = async (args: object) =>
      (await call({ action: 'list', ...args })).content[0].text as string;
    for (const updated_at of ['2026-12-01T10:00:00Z', '2026-02-30', '1 December']) {
      const text = await list({ updated_at });
      expect(text).toMatch(
        /^Not a real day in the form YYYY-MM-DD: updated_at\. .* so shifts can be missing or outside it\.\n\nFound 2 shifts/
      );
      const sent = new URL(String(mockFetch.mock.calls.at(-1)?.[0]));
      expect(sent.searchParams.get('updated_at')).toBe(updated_at);
    }
    expect(await list({ updated_at: '2026-12-01' })).toMatch(/^Found 1 shift /);
    const { updated_at: _gone, ...unnamed } = { updated_at: '', ...shift };
    routeFetch({ shifts: [unnamed] });
    expect(await list({ updated_at: '2026-12-01' })).toContain('without updated_at');
    expect(await list({ updated_at: '1 December' })).toMatch(/Found 1 shift /);
    const half = await list({ start_on: '2026-02-30', end_on: '2026-12-31' });
    expect(half).toMatch(/^Not a real day in the form YYYY-MM-DD: start_on\. .*\n\nFound 1 shift /);
  });

  it('list says that a range is the wrong way round, and nothing about one day', async () => {
    routeFetch({ shifts: [] });
    const list = async (start_on: string, end_on: string) =>
      (await call({ action: 'list', start_on, end_on })).content[0].text as string;
    expect(await list('2026-12-31', '2026-12-01')).toMatch(
      /^start_on 2026-12-31 is after end_on 2026-12-01, so no day is between them: .*\n\nFound 0 shifts /
    );
    expect(await list('2026-12-01', '2026-12-01')).toMatch(/^Found 0 shifts /);
    expect(await list('2026-12-31', '2026-02-30')).toMatch(/^Not a real day .*\n\nFound 0 shifts /);
  });

  it('says which part of a clock time counts wherever the raw one is shown', async () => {
    const shift = { ...shiftsFixture.data[0], clock_in: '2000-01-01T09:00:00.000Z' };
    const note =
      "clock_in and clock_out are the clock time at the person's location: of 2000-01-01T09:00:00Z only 09:00 counts, not the date and not the Z.";
    for (const args of [{}, { fields: 'compact' }]) {
      routeFetch({ shifts: [shift] });
      const { text } = (await call({ action: 'list', ids: [Number(shift.id)], ...args }))
        .content[0];
      expect(text).toContain('T09:00:00.000Z"');
      expect(text).toContain(note);
      expect(text).not.toContain('HH:MM');
    }
    mockFetch.mockImplementation(async () => ({ ok: true, status: 200, json: async () => shift }));
    const { text } = (await call({ action: 'get', id: Number(shift.id) })).content[0];
    expect(text).toContain('T09:00:00.000Z"');
    expect(text).toContain(note);
  });

  it('list without a configured identity is company-wide and says so', async () => {
    routeFetch({ shifts: [shiftsFixture.data[0]] });
    const result = await call({ action: 'list', start_on: '2026-12-01', end_on: '2026-12-31' });
    expect(result.content[0].text).toContain(
      'company-wide (no employee filter, no login is used and FACTORIAL_EMPLOYEE_ID is not set)'
    );
  });

  it('returns a preview and writes nothing on a first bulk call, even with confirm: true', async () => {
    routeFetch({});
    const result = await call({ ...range, confirm: true });
    const text = result.content[0].text;
    expect(text).toContain('Plan for Placeholder Person (2)');
    expect(text).toContain('3 days to write, 3 shift records, 12h');
    expect(text).toMatch(/bank holiday/);
    expect(text).toMatch(/weekend/);
    expect(text).toMatch(TOKEN);
    expect(posts()).toEqual([]);
  });

  it('writes nothing with a token when a day got other shifts after its preview', async () => {
    const other = (clock_in: string, clock_out: string) => ({
      ...shiftsFixture.data[0],
      employee_id: '2',
      date: '2026-12-29',
      reference_date: '2026-12-29',
      clock_in,
      clock_out,
    });
    routeFetch({ shifts: [other('15:00', '16:00')] });
    const first = (await call(range)).content[0].text;
    expect(first).toContain('2026-12-29 has 15:00-16:00; 5h in all with the new records');

    routeFetch({ shifts: [other('15:00', '19:00')] });
    const second = await call({ ...range, confirmation_token: TOKEN.exec(first)?.[1] });
    expect(second.content[0].text).toMatch(/plan changed/);
    expect(second.content[0].text).toContain('15:00-19:00; 8h in all');
    expect(posts()).toEqual([]);
  });

  it('writes nothing with a token when a shift of the day before was opened since', async () => {
    const other = (date: string, more: object) => ({
      ...shiftsFixture.data[0],
      employee_id: '2',
      date,
      reference_date: date,
      clock_in: '22:00',
      clock_out: null,
      ...more,
    });
    routeFetch({ shifts: [] });
    let token = TOKEN.exec((await call(range)).content[0].text)?.[1];
    // Each of these differs from the one before only in its day or its time
    for (const shift of [
      other('2026-12-28', {}),
      other('2026-12-28', { clock_in: '22:30' }),
      other('2026-12-27', { clock_in: '22:30' }),
    ]) {
      routeFetch({ shifts: [shift] });
      const { text } = (await call({ ...range, confirmation_token: token })).content[0];
      expect(text).toMatch(/plan changed/);
      expect(text).toContain(`began on ${shift.date} at ${shift.clock_in} is still open`);
      token = TOKEN.exec(text)?.[1];
    }
    expect(posts()).toEqual([]);
  });

  describe('hours that have not come yet', () => {
    // The location cannot be read here, so it is the clock of the machine and a doubt
    const AHEAD = 'location is not known, and it is 2027-01-15 10:00 in ';
    const mine = { date: '2027-01-15', clock_in: '09:00', clock_out: '17:00' };
    const shift = { ...shiftsFixture.data[0], employee_id: '2', date: '2027-01-15' };

    it('are asked about before a write, also of the caller', async () => {
      vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '2');
      routeFetch({});
      const asked = (await call({ action: 'create', ...mine })).content[0].text;
      expect(asked).toMatch(/^Create shift for/);
      expect(asked).toContain(AHEAD);
      expect(posts()).toHaveLength(0);
      const confirmation_token = TOKEN.exec(asked)?.[1];
      const own = (await call({ action: 'create', ...mine, confirmation_token })).content[0].text;
      expect(own).toContain('Shift created for');
      expect(own).toContain(AHEAD);
      expect(posts()).toHaveLength(1);
      // Hours that are over are written at once
      const past = { ...mine, clock_out: '10:00' };
      expect((await call({ action: 'create', ...past })).content[0].text).toContain(
        'Shift created for'
      );

      const other = { action: 'create', employee_id: 3, ...mine };
      const preview = (await call(other)).content[0].text;
      expect(preview).toContain(AHEAD);
      // The token holds when the hours have come since
      vi.setSystemTime(new Date('2027-01-15T17:00:00Z'));
      const token = TOKEN.exec(preview)?.[1];
      routeFetch({ onPost: body => ({ ...shift, ...body }) });
      // More than the life of a token has passed, so a new one is asked for, without the remark
      const late = (await call({ ...other, confirmation_token: token })).content[0].text;
      expect(late).toMatch(TOKEN);
      expect(late).not.toMatch(/worked yet/);
    });

    it('do not make a token worth nothing when they come', async () => {
      const other = { action: 'create', employee_id: 3, ...mine, clock_out: '10:05' };
      routeFetch({});
      const preview = (await call(other)).content[0].text;
      expect(preview).toContain(AHEAD);
      vi.setSystemTime(new Date('2027-01-15T10:06:00Z'));
      const confirmation_token = TOKEN.exec(preview)?.[1];
      const done = (await call({ ...other, confirmation_token })).content[0].text;
      expect(done).toContain('Shift created for');
      expect(done).not.toMatch(/worked yet/);
    });

    it('are not named for hours that are over', async () => {
      routeFetch({});
      const text = (await call({ action: 'create', employee_id: 3, ...mine, clock_out: '10:00' }))
        .content[0].text;
      expect(text).toMatch(TOKEN);
      expect(text).not.toMatch(/worked yet/);
    });

    it('are named by an update of the times or the day, and by no other', async () => {
      const update = async (args: object) => {
        const record = { ...shift, id: '9', clock_in: '08:00', clock_out: '09:00' };
        mockFetch.mockImplementation(async (input: string, init?: { body?: string }) => ({
          ok: true,
          status: 200,
          json: async () =>
            new URL(input).pathname.endsWith('/employees/employees/2')
              ? EMPLOYEE
              : { ...record, ...JSON.parse(init?.body ?? '{}') },
          text: async () => '',
        }));
        return (await call({ action: 'update', id: 9, ...args })).content[0].text;
      };
      expect(await update({ clock_out: '17:00' })).toContain(AHEAD);
      expect(await update({ date: '2027-01-16' })).toContain(AHEAD);
      expect(await update({ clock_in: '09:30' })).toContain(AHEAD); // Now ends the next morning
      expect(await update({ clock_out: '09:30' })).not.toMatch(/worked yet/);
      expect(await update({ observations: 'a note' })).not.toMatch(/worked yet/);
      vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '2');
      const own = await update({ clock_out: '17:00' });
      expect(own).toMatch(/^Update shift 9 of/);
      expect(own).toContain(AHEAD);
      const confirmation_token = TOKEN.exec(own)?.[1];
      const done = await update({ clock_out: '17:00', confirmation_token });
      expect(done).toContain('Shift updated');
      expect(done).toContain(AHEAD);
      expect(await update({ observations: 'a note' })).toContain('Shift updated');
    });

    it('are not said to be updated when the answer shows none of what was asked', async () => {
      vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '2');
      const update = async (args: object, saved: object = {}) => {
        const record = { ...shift, id: '9', clock_in: '08:00', clock_out: '09:00' };
        mockFetch.mockImplementation(async (input: string, init?: { method?: string }) => ({
          ok: true,
          status: 200,
          json: async () =>
            new URL(input).pathname.endsWith('/employees/employees/2')
              ? EMPLOYEE
              : { ...record, ...(['PUT', 'PATCH'].includes(init?.method ?? '') ? saved : {}) },
          text: async () => '',
        }));
        return call({ action: 'update', id: 9, ...args });
      };
      const none = await update({ clock_in: '07:00', clock_out: '08:30' }, { clock_in: '08:15' });
      expect(none.isError).toBe(true);
      expect(none.content[0].text).toMatch(
        /^Error: The update of shift 9 is not confirmed: .* new value of clock_in, clock_out\. Read the record again .* Before: 2027-01-15 08:00-09:00.* The answer has: 2027-01-15 08:15-09:00/
      );
      const held = await update({ clock_in: '08:00', clock_out: '08:30' });
      expect(held.content[0].text).toMatch(/^Error: .* new value of clock_out\. /);
      const one = await update({ clock_in: '07:00', clock_out: '08:30' }, { clock_in: '07:00' });
      expect(one.isError).toBeFalsy();
      expect(one.content[0].text).toContain('does not show the value given for: clock_out.');
      const offset = '2026-08-31T07:00:00+02:00';
      const beside = await update({ clock_in: offset, observations: 'a note' });
      expect(beside.content[0].text).toMatch(/^Error: .* new value of observations\. /);
      // Alone, there is nothing to compare
      expect((await update({ clock_in: offset })).content[0].text).toMatch(/^Shift updated/);
      const all = await update({ clock_out: '09:00' });
      expect(all.content[0].text).toMatch(/^Shift updated/);
      expect(all.content[0].text).not.toContain('does not show');
    });

    it('are named for a moment with its offset, which leaves no doubt', async () => {
      routeFetch({});
      const at = (clock_out: string) =>
        call({ action: 'create', employee_id: 3, date: '2027-01-15', clock_out });
      const text = async (time: string) => (await at(time)).content[0].text;
      expect(await text('2027-01-15T11:01:00+01:00')).toContain('Not worked yet: it is 2027-01-15');
      expect(await text('2027-01-15T11:00:00+01:00')).not.toMatch(/worked yet/);
    });

    it('do not make the token of an update worth nothing when they come', async () => {
      const record = { ...shift, id: '9', employee_id: '3', clock_in: '08:00', clock_out: '09:00' };
      mockFetch.mockImplementation(async (input: string, init?: { body?: string }) => ({
        ok: true,
        status: 200,
        json: async () =>
          new URL(input).pathname.includes('/employees/employees')
            ? { ...EMPLOYEE, id: '3' }
            : { ...record, ...JSON.parse(init?.body ?? '{}') },
        text: async () => '',
      }));
      const args = { action: 'update', id: 9, clock_out: '10:05' };
      const preview = (await call(args)).content[0].text;
      expect(preview).toContain(AHEAD);
      vi.setSystemTime(new Date('2027-01-15T10:06:00Z'));
      const confirmation_token = TOKEN.exec(preview)?.[1];
      const done = (await call({ ...args, confirmation_token })).content[0].text;
      expect(done).toContain('Shift updated');
      expect(done).not.toMatch(/worked yet/);
    });

    it('are named by a request that somebody is asked to approve', async () => {
      const preview = async (args: object) => {
        routeFetch({});
        const ask = { action: 'create_edit_request', employee_id: 2, reason: 'Forgot' };
        return (await call({ ...ask, ...mine, ...args })).content[0].text;
      };
      expect(await preview({})).toContain(AHEAD);
      expect(await preview({ clock_out: '10:00' })).not.toMatch(/worked yet/);
      expect(await preview({ request_type: 'delete_shift', attendance_shift_id: 9 })).not.toMatch(
        /worked yet/
      );
    });

    it('are named by a request that gives no day, by the day of its shift', async () => {
      const held = { ...shift, id: '9', employee_id: '2', date: '2027-01-15' };
      const ask = { action: 'create_edit_request', employee_id: 2, reason: 'Forgot' };
      const update = { request_type: 'update_shift', attendance_shift_id: 9 };
      const mock = (posted: object) =>
        mockFetch.mockImplementation(async (input: string, init?: { method?: string }) => {
          const path = new URL(input).pathname;
          const list = { data: [], meta: { has_next_page: false } };
          const answer = path.endsWith('/shifts/9')
            ? held
            : path.includes('/employees/employees')
              ? EMPLOYEE
              : init?.method === 'POST'
                ? posted
                : list;
          return { ok: true, status: 200, json: async () => answer, text: async () => '' };
        });
      mock({ id: '50', employee_id: '2', request_type: 'update_shift' });
      const args = { ...ask, ...update, clock_out: '10:05' };
      const preview = (await call(args)).content[0].text;
      expect(preview).toContain(AHEAD);
      const again = async () => {
        const confirmation_token = TOKEN.exec((await call(args)).content[0].text)?.[1];
        return (await call({ ...args, confirmation_token })).content[0].text;
      };
      const moved = { ...ask, ...update, date: '2027-01-16' };
      expect((await call(moved)).content[0].text).toContain(AHEAD);
      // The start that is not asked for stays, so this one ends the next morning
      Object.assign(held, { clock_in: '22:00', clock_out: '23:00' });
      const longer = { ...ask, ...update, clock_out: '06:00' };
      expect((await call(longer)).content[0].text).toContain(AHEAD);
      // And so does the end
      Object.assign(held, { clock_in: '08:00', clock_out: '12:00' });
      const later = { ...ask, ...update, clock_in: '09:00' };
      expect((await call(later)).content[0].text).toContain(AHEAD);
      Object.assign(held, { clock_in: '08:00', clock_out: '09:30' });
      expect((await call(later)).content[0].text).not.toMatch(/worked yet/);
      const says = async (args: object) =>
        /worked yet/.test((await call({ ...ask, ...args })).content[0].text);
      // The times and the day that are asked for come before those of the shift
      Object.assign(held, { clock_in: '22:00', clock_out: '23:00' });
      expect(await says({ ...update, clock_in: '08:00', clock_out: '09:00' })).toBe(false);
      expect(await says({ ...update, date: '2027-01-14' })).toBe(false);
      // A new shift takes nothing from the one that is named beside it
      Object.assign(held, { clock_in: '08:00', clock_out: '18:00' });
      const made = { attendance_shift_id: 9, date: '2027-01-15', clock_in: '08:00' };
      expect(await says({ ...made, request_type: 'create_shift' })).toBe(false);
      expect(await says(made)).toBe(false);
      expect(await says({ ...made, request_type: 'update_shift' })).toBe(true);
      // A stored time with its own day does not hold the shift back on it
      Object.assign(held, {
        clock_in: '2027-01-15T08:00:00+01:00',
        clock_out: '2027-01-15T09:00:00+01:00',
      });
      expect(await says({ ...update, date: '2027-01-16' })).toBe(true);
      const change = { action: 'update', id: 9, employee_id: undefined, reason: undefined };
      expect(await says({ ...change, date: '2027-01-16' })).toBe(true);
      expect(await says({ ...change, date: '2027-01-14' })).toBe(false);
      // On its own day it counts as the moment that it is
      held.clock_out = '2027-01-15T18:00:00+01:00';
      expect(await says({ ...update, clock_in: '08:30' })).toBe(true);
      expect(await says({ ...change, clock_in: '08:30' })).toBe(true);
      // Also when the day is given again, though its own clock says another hour than that of here
      const sameDay = { date: '2027-01-15', clock_in: '07:00' };
      for (const [clock_out, ahead] of [
        ['2027-01-15T12:30:00+03:00', false],
        ['2027-01-15T09:00:00-02:00', true],
      ]) {
        Object.assign(held, { clock_out });
        for (const which of [update, change]) {
          expect(await says({ ...which, clock_in: '07:00' })).toBe(ahead);
          expect(await says({ ...which, ...sameDay })).toBe(ahead);
        }
      }
      // Moved to today, with seconds that say nothing
      Object.assign(held, { date: '2027-01-14', clock_in: '08:00:00', clock_out: '18:00:00' });
      expect(await says({ ...update, date: '2027-01-15' })).toBe(true);
      expect(await says({ ...change, date: '2027-01-15' })).toBe(true);
      held.date = '2027-01-15';
      // A placeholder day is no day
      held.clock_in = held.clock_out = '2000-01-01T09:00:00Z';
      expect(await says({ ...update, date: '2027-01-16' })).toBe(true);
      // One that cannot be read leaves the rest to tell
      Object.assign(held, { clock_in: '9:00', clock_out: '9:30' });
      expect(await says({ ...update, clock_in: '11:00' })).toBe(true);
      expect(await says({ ...change, clock_in: '11:00' })).toBe(true);
      expect(await says({ ...update, date: '2027-01-16' })).toBe(true);
      Object.assign(held, { clock_in: '08:00', clock_out: '18:00' });
      const noted = { ...ask, ...update, observations: 'x' };
      expect((await call(noted)).content[0].text).not.toMatch(/worked yet/);
      const early = await again();
      expect(early).toContain('Edit request 50 filed');
      expect(early).toContain(AHEAD);
      // The token still holds when the hours have come
      vi.setSystemTime(new Date('2027-01-15T10:00:00Z'));
      const confirmation_token = TOKEN.exec((await call(args)).content[0].text)?.[1];
      vi.setSystemTime(new Date('2027-01-15T10:06:00Z'));
      const late = (await call({ ...args, confirmation_token })).content[0].text;
      expect(late).toContain('Edit request 50 filed');
      expect(late).not.toMatch(/worked yet/);
    });

    it('are why gaps and audit say that today is not over, and only for a window with today', async () => {
      routeFetch({});
      const said = 'Today, 2027-01-15, is not over: it is 10:00 in ';
      for (const action of ['gaps', 'audit']) {
        const text = async (start_on: string, end_on: string) =>
          (await call({ action, employee_id: 2, start_on, end_on })).content[0].text;
        expect(await text('2027-01-15', '2027-01-15')).toContain(said);
        expect(await text('2027-01-01', '2027-01-31')).toContain(said);
        expect(await text('2027-01-01', '2027-01-14')).not.toContain('is not over');
        expect(await text('2027-01-16', '2027-01-31')).not.toContain('is not over');
      }
    });
  });

  it('leaves a shift that does not count as work out of the total of a day', async () => {
    const times = { clock_in: '15:00', clock_out: '16:00', workable: false };
    const date = { date: '2026-12-29', reference_date: '2026-12-29' };
    routeFetch({ shifts: [{ ...shiftsFixture.data[0], employee_id: '2', ...date, ...times }] });
    expect((await call(range)).content[0].text.split('\n')).toContain(
      '    2026-12-29 has 15:00-16:00 (not counted as work); 4h in all with the new records'
    );
  });

  it('writes the plan when called again with the token, sending source api', async () => {
    routeFetch({});
    const first = await call({ ...range, observations: 'migrated' });
    expect(first.content[0].text).toContain('Note on every record: "migrated"');
    const token = TOKEN.exec(first.content[0].text)?.[1];
    expect(token).toBeDefined();

    // A note that was not previewed changes the fingerprint and is refused.
    const sneaky = await call({ ...range, confirmation_token: token, observations: 'other' });
    expect(sneaky.content[0].text).toMatch(/plan changed/);
    expect(posts()).toEqual([]);

    const again = await call({ ...range, observations: 'migrated' });
    const token2 = TOKEN.exec(again.content[0].text)?.[1];
    const second = await call({ ...range, confirmation_token: token2, observations: 'migrated' });
    expect(second.content[0].text).toContain(
      'Wrote 3 of 3 shift records for Placeholder Person (2), 12h'
    );
    expect(posts()).toEqual([
      {
        employee_id: '2',
        date: '2026-12-28',
        clock_in: '09:00',
        clock_out: '13:00',
        observations: 'migrated',
        source: 'api',
      },
      {
        employee_id: '2',
        date: '2026-12-29',
        clock_in: '09:00',
        clock_out: '13:00',
        observations: 'migrated',
        source: 'api',
      },
      {
        employee_id: '2',
        date: '2026-12-30',
        clock_in: '09:00',
        clock_out: '13:00',
        observations: 'migrated',
        source: 'api',
      },
    ]);
  });

  it('refuses a token when the plan changed underneath it and writes nothing', async () => {
    routeFetch({});
    const first = await call(range);
    const token = TOKEN.exec(first.content[0].text)?.[1];
    // Someone clocked a live shift on one of the planned days in the meantime.
    routeFetch({
      shifts: [
        { ...shiftsFixture.data[0], date: '2026-12-29', clock_in: '09:15', clock_out: '13:15' },
      ],
    });
    const second = await call({ ...range, confirmation_token: token });
    const text = second.content[0].text;
    expect(text).toMatch(/plan changed/);
    // The overlap list now collapses to a per-day count instead of a
    // per-segment line; this pins what the collapsed line actually renders.
    // Singular counts get singular nouns: "1 segment on 1 day", not
    // "1 segments on 1 days".
    expect(text).toContain('1 segment on 1 day overlap existing shifts and are skipped:');
    expect(text).toContain('2026-12-29  1 segment skipped: overlaps existing ');
    expect(text).toMatch(TOKEN);
    expect(posts()).toEqual([]);
  });

  it('reports a partial write honestly, attempting every record instead of stopping', async () => {
    let count = 0;
    mockFetch.mockImplementation(
      async (input: string, init?: { method?: string; body?: string }) => {
        const url = new URL(input);
        if (init?.method === 'POST') {
          count++;
          if (count === 2) {
            return { ok: false, status: 500, text: async () => 'boom', json: async () => ({}) };
          }
          const body = JSON.parse(init.body ?? '{}') as Record<string, unknown>;
          return {
            ok: true,
            status: 201,
            json: async () => ({ ...shiftsFixture.data[0], ...body, id: String(count) }),
          };
        }
        const ok = (json: unknown) => ({
          ok: true,
          status: 200,
          json: async () => json,
          text: async () => '',
        });
        if (url.pathname.endsWith('/employees/employees/2')) return ok(EMPLOYEE);
        if (url.pathname.endsWith('/attendance/worked_times'))
          return ok({ data: workedFixture.data });
        if (url.pathname.endsWith('/attendance/estimated_times'))
          return ok({ data: estimatedFixture.data });
        if (url.pathname.endsWith('/attendance/shifts')) return ok({ data: [] });
        if (url.pathname.endsWith('/timeoff/leaves')) return ok({ data: [] });
        if (url.pathname.endsWith('/attendance/reviews')) return ok({ data: [] });
        throw new Error(`unexpected ${url.pathname}`);
      }
    );
    const first = await call(range);
    const token = TOKEN.exec(first.content[0].text)?.[1];
    const second = await call({ ...range, confirmation_token: token });
    const text = second.content[0].text;
    expect(second.isError).toBeUndefined();
    expect(text).toContain('Wrote 2 of 3 shift records');
    expect(text).toContain(
      '1 record without a usable answer. Factorial may have saved it, so the count above may be too low:'
    );
    expect(text).toContain('Wait a minute before running this again');
    expect(text).not.toContain('failed:');
    // Not what a single write says, which the note on repeating the call would contradict
    expect(text).not.toContain('Do not repeat it');
    // Nor to try again, which by hand could save the shift twice
    expect(text).not.toMatch(/try again/i);
    expect(text).toMatch(/2026-12-29 09:00-13:00: Server error \(500\)\. Factorial said: boom\./);
    expect(text).not.toMatch(/Stopped at/);
    expect(text).not.toMatch(/not attempted/);
    expect(text).toMatch(/Re-running the identical call is safe/);
    expect(text).toMatch(/does not protect against another writer/);
    // The whole point of attempting every record: a write after an earlier
    // failure still lands, and shows up as written.
    expect(text).toMatch(/2026-12-30 09:00-13:00/);
  });

  it('gates a single-record write for another person when no identity is configured', async () => {
    routeFetch({});
    const result = await call({
      action: 'create',
      employee_id: 2,
      date: '2026-12-29',
      clock_in: '09:00',
      clock_out: '13:00',
    });
    expect(result.content[0].text).toContain(
      'Create shift for Placeholder Person (2) on 2026-12-29 09:00-13:00'
    );
    expect(result.content[0].text).toMatch(TOKEN);
    expect(posts()).toEqual([]);
  });

  it('lets the configured identity clock in without a token but gates a colleague', async () => {
    vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '2');
    mockFetch.mockImplementation(
      async (input: string, init?: { method?: string; body?: string }) => {
        const url = new URL(input);
        const ok = (json: unknown, status = 200) => ({
          ok: true,
          status,
          json: async () => json,
          text: async () => '',
        });
        if (init?.method === 'POST' && url.pathname.endsWith('/attendance/shifts/clock_in')) {
          return ok({ ...shiftsFixture.data[0], clock_out: null, minutes: null }, 201);
        }
        if (url.pathname.endsWith('/employees/employees/2')) return ok(EMPLOYEE);
        if (url.pathname.endsWith('/employees/employees/3'))
          return ok({ ...EMPLOYEE, id: '3', full_name: 'Other Colleague' });
        throw new Error(`unexpected ${init?.method ?? 'GET'} ${url.pathname}`);
      }
    );

    const self = await call({ action: 'clock_in' });
    expect(self.content[0].text).toMatch(
      /Clock in recorded for Placeholder Person \(2\) at 2027-01-15 /
    );
    const sent = posts();
    expect(sent).toHaveLength(1);
    expect(sent[0].employee_id).toBe('2');
    expect(String(sent[0].now)).toMatch(/^2027-01-15T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/);

    const colleague = await call({ action: 'clock_in', employee_id: 3 });
    expect(colleague.content[0].text).toContain('Clock in Other Colleague (3) now');
    expect(colleague.content[0].text).toMatch(TOKEN);
    expect(posts()).toHaveLength(1);
  });

  it('delete of a foreign shift needs confirm: true and then a token; update needs a token', async () => {
    vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '3');
    const foreign = { ...shiftsFixture.data[0], id: '77', employee_id: '2' };
    mockFetch.mockImplementation(async (input: string, init?: { method?: string }) => {
      const url = new URL(input);
      const ok = (json: unknown) => ({
        ok: true,
        status: 200,
        json: async () => json,
        text: async () => '',
      });
      if (init?.method === 'DELETE' || init?.method === 'PATCH')
        throw new Error('write reached the API');
      if (url.pathname.endsWith('/attendance/shifts/77')) return ok(foreign);
      if (url.pathname.endsWith('/employees/employees/2')) return ok(EMPLOYEE);
      throw new Error(`unexpected ${url.pathname}`);
    });

    const noConfirm = await call({ action: 'delete', id: 77 });
    expect(noConfirm.content[0].text).toMatch(/confirm: true/);

    const confirmed = await call({ action: 'delete', id: 77, confirm: true });
    expect(confirmed.content[0].text).toContain('Delete shift 77 of Placeholder Person (2)');
    expect(confirmed.content[0].text).toMatch(TOKEN);

    const update = await call({ action: 'update', id: 77, clock_out: '14:00' });
    expect(update.content[0].text).toContain('Update shift 77 of Placeholder Person (2)');
    expect(update.content[0].text).toMatch(TOKEN);
  });

  it('errors clearly on a malformed FACTORIAL_EMPLOYEE_ID', async () => {
    vi.stubEnv('FACTORIAL_EMPLOYEE_ID', 'me');
    routeFetch({});
    const result = await call({ action: 'status' });
    expect(result.content[0].text).toMatch(/FACTORIAL_EMPLOYEE_ID must be a positive integer/);
  });

  it('status names the configured identity and reports the open shift', async () => {
    vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '2');
    routeFetch({
      openShifts: [
        {
          id: '201',
          employee_id: '2',
          date: '2027-01-15',
          reference_date: '2027-01-15',
          clock_in: '2000-01-01T08:30:00.000Z',
          clock_out: null,
          status: 'opened',
          workable: true,
          automatic_clock_in: false,
          location_type: null,
          workplace_id: null,
          time_settings_break_configuration_id: null,
        },
      ],
    });
    const result = await call({ action: 'status' });
    const text = result.content[0].text;
    expect(text).toContain('Configured identity: Placeholder Person (2)');
    expect(text).toContain('clocked in since 08:30 on 2027-01-15');
  });

  describe('days on which the person did not work there', () => {
    const window = { start_on: '2026-12-28', end_on: '2026-12-31' };
    const segments = [{ clock_in: '09:00', clock_out: '13:00' }];
    const calls = [
      { action: 'gaps', ...window },
      { action: 'audit', ...window },
      { action: 'log_range', ...window, segments },
      { action: 'log_days', days: ['28', '31'].map(d => ({ date: `2026-12-${d}`, segments })) },
    ];
    const textOf = async (args: Record<string, unknown>, person: Record<string, unknown>) => {
      clearCache();
      routeFetch({ person });
      return (await call({ employee_id: 2, ...args })).content[0].text;
    };
    const LAST = 'The last day of this person at the company is';
    const FIRST = 'Factorial counts the seniority of this person from';

    it.each(calls)('are named by $action', async args => {
      const left = { active: false, terminated_on: '2026-12-30' };
      const gone = await textOf(args, left);
      expect(gone).toContain(`${LAST} 2026-12-30: ask whether hours on a day after it are right.`);
      expect(gone).not.toContain('not active');
      expect(await textOf(args, { seniority_calculation_date: '2026-12-29' })).toContain(
        `${FIRST} 2026-12-29: they may not have worked there on the days before it.`
      );
      expect(await textOf(args, { active: false, terminated_on: null })).toContain(
        'This person is not active in Factorial: ask whether'
      );
      const both = await textOf(args, {
        active: null,
        seniority_calculation_date: '2026-12-29T00:00:00Z',
        terminated_on: '2026-12-30T00:00:00Z',
      });
      expect(both).toContain(`${FIRST} 2026-12-29`);
      expect(both).toContain(`${LAST} 2026-12-30`);
      expect(await textOf(args, { active: null })).not.toContain('not active');
      expect(await textOf(args, { terminated_on: '01/12/2026' })).not.toContain(LAST);
      expect(await textOf(args, { seniority_calculation_date: '29/12/2026' })).not.toContain(FIRST);
      const within = {
        active: true,
        seniority_calculation_date: '2026-12-28',
        terminated_on: '2026-12-31',
      };
      const text = await textOf(args, within);
      expect(text).toContain('Data read:');
      for (const remark of [LAST, FIRST, 'not active', 'could not be read'])
        expect(text).not.toContain(remark);
    });

    it('are named by create, before and after the write', async () => {
      const shift = { action: 'create', date: '2026-12-31', clock_in: '09:00', clock_out: '13:00' };
      const person = { active: false, terminated_on: '2026-12-30' };
      const preview = await textOf(shift, person);
      expect(preview).toContain(`${LAST} 2026-12-30`);
      const confirmation_token = TOKEN.exec(preview)?.[1];
      const text = await textOf({ ...shift, confirmation_token }, person);
      expect(text).toContain('Shift created');
      expect(text).toContain(`${LAST} 2026-12-30`);
      expect(await textOf({ ...shift, date: '2026-12-30' }, person)).not.toContain(LAST);
      // A token confirms what the preview said of the person, and nothing else
      const token = TOKEN.exec(await textOf(shift, {}))?.[1];
      const later = await textOf({ ...shift, confirmation_token: token }, person);
      expect(later).toContain('The plan changed');
      expect(later).toContain(`${LAST} 2026-12-30`);
    });

    it('are named by an update that moves a shift there', async () => {
      const routed = { person: { terminated_on: '2026-12-30' } };
      routeFetch(routed);
      const others = mockFetch.getMockImplementation();
      mockFetch.mockImplementation((url: string, init?: RequestInit) =>
        new URL(url).pathname.endsWith('/attendance/shifts/101')
          ? Promise.resolve(Response.json(shiftsFixture.data[0]))
          : others?.(url, init)
      );
      const change = { action: 'update', id: 101 };
      const moved = (await call({ ...change, date: '2026-12-31' })).content[0].text;
      expect(moved).toContain(`${LAST} 2026-12-30`);
      const written = () => mockFetch.mock.calls.some(([, init]) => init?.method === 'PATCH');
      const again = async (answer: string) => {
        clearCache();
        const confirmation_token = TOKEN.exec(answer)?.[1];
        const next = { ...change, date: '2026-12-31', confirmation_token };
        return (await call(next)).content[0].text;
      };
      routed.person.terminated_on = '2026-12-29';
      const changed = await again(moved);
      expect(changed).toContain('The plan changed');
      expect(changed).toContain(`${LAST} 2026-12-29`);
      expect(written()).toBe(false);
      await again(changed);
      expect(written()).toBe(true);
      const later = (await call({ ...change, clock_out: '18:00' })).content[0].text;
      expect(later).toMatch(TOKEN);
      expect(later).not.toContain(LAST);
    });

    it('do not hold up an answer when the person is slow to read', async () => {
      const { employmentNote } = await import('../../../attendance/employment.js');
      clearCache();
      vi.useFakeTimers();
      mockFetch.mockImplementation(() => new Promise(() => undefined));
      const note = employmentNote(2, '2026-12-28', '2026-12-31');
      await vi.advanceTimersByTimeAsync(5_001);
      expect(await note).toContain('could not be read');
    });

    it('do not stop an answer when the person cannot be read', async () => {
      await textOf(calls[0], {});
      clearCache();
      const routed = mockFetch.getMockImplementation();
      mockFetch.mockImplementation((url: string, init?: RequestInit) =>
        url.includes('/employees/employees')
          ? Promise.resolve(Response.json({ errors: ['No'] }, { status: 403 }))
          : routed?.(url, init)
      );
      const { text } = (await call({ employee_id: 2, ...calls[0] })).content[0];
      expect(text).toContain('Data read:');
      expect(text).toContain(
        'Whether this person worked at the company on these days could not be read.'
      );
    });
  });

  it('gaps names the tolerance it was given', async () => {
    routeFetch({});
    const window = { start_on: '2026-12-21', end_on: '2026-12-31' };
    const asked = { action: 'gaps', employee_id: 2, ...window, tolerance_minutes: 600 };
    expect((await call(asked)).content[0].text).toContain('or is at most 600 minutes short');
  });

  it('gaps lists only workdays with missing hours', async () => {
    routeFetch({});
    const result = await call({
      action: 'gaps',
      employee_id: 2,
      start_on: '2026-12-21',
      end_on: '2026-12-31',
    });
    const text = result.content[0].text;
    expect(text).toContain('3 days with missing hours for Placeholder Person (2), 12h in total');
    expect(text).toContain('2026-12-28');
    expect(text).not.toContain('2026-12-25');
    expect(text).not.toContain('2026-12-26');
  });

  const auditShifts = [
    {
      ...shiftsFixture.data[0],
      date: '2026-12-28',
      clock_in: '09:00',
      clock_out: '13:00',
      minutes: 240,
    },
  ];
  const audit = { action: 'audit', employee_id: 2, start_on: '2026-12-24', end_on: '2026-12-31' };

  it.each(['audit', 'gaps'])('%s trusts the read of days still to come', async action => {
    routeFetch({});
    const days = { start_on: '2099-01-05', end_on: '2099-01-07' };
    const { text } = (await call({ action, employee_id: 2, ...days })).content[0];
    expect(text).toContain('3 without it are still to come');
    expect(text).not.toContain('must not be trusted');
  });

  it('audit defaults to a summary: the header, what was read, and only the days needing attention', async () => {
    routeFetch({ shifts: auditShifts });
    const text = (await call(audit)).content[0].text;
    expect(text).toContain('Attendance audit for Placeholder Person (2), 2026-12-24 to 2026-12-31');
    expect(text).toContain(
      'Data read: contract data for 8 of 8 days, 0 leave records, 1 shift record, 0 signed-off days.'
    );
    expect(text).toMatch(/2026-12-28\s+workday\s+missing.*09:00-13:00/);
    // Weekends, complete days, and bank holidays are counted in the summary
    // line, not listed
    expect(text).not.toMatch(/2026-12-26\s+saturday/);
    expect(text).not.toMatch(/2026-12-25\s+bank_holiday\s+bank_holiday/);
    expect(text).toMatch(/2 weekend/);
    expect(text).toMatch(/3 bank_holiday/);
    expect(text).not.toContain('Machine-readable ledger');
    expect(text).toContain('format: "table"');
  });

  it('audit format table lists every day and format json returns the full ledger', async () => {
    routeFetch({ shifts: auditShifts });
    const table = (await call({ ...audit, format: 'table' })).content[0].text;
    expect(table).toMatch(/2026-12-26\s+saturday\s+weekend/);
    expect(table).toMatch(/2026-12-28\s+workday\s+missing.*09:00-13:00/);
    expect(table).not.toContain('Machine-readable ledger');

    const jsonText = (await call({ ...audit, format: 'json' })).content[0].text;
    const json = JSON.parse(
      jsonText.slice(
        jsonText.indexOf('Machine-readable ledger:') + 'Machine-readable ledger:'.length
      )
    );
    expect(json).toHaveLength(8);
    expect(json.find((d: { date: string }) => d.date === '2026-12-28').shifts[0].minutes).toBe(240);
  });

  // Regression for the 10.1.0 bug: estimated_times and worked_times page at 100
  // days, the client read one page, and every day from the 101st on was
  // reported as not workable. This serves a 249-day window in three pages the
  // way the live API does and expects every day to be classified.
  it('audit over a 249-day window reads every page of the per-day endpoints', async () => {
    const dates = enumerateDates('2026-01-01', '2026-09-06');
    expect(dates).toHaveLength(249);
    const dayType = (date: string) => {
      const dow = new Date(`${date}T00:00:00Z`).getUTCDay();
      return dow === 0 ? 'sunday' : dow === 6 ? 'saturday' : 'workday';
    };
    const paged = (url: URL, rows: unknown[]) => {
      const page = Number(url.searchParams.get('page') ?? '1');
      const slice = rows.slice((page - 1) * 100, page * 100);
      return {
        data: slice,
        meta: { has_next_page: page * 100 < rows.length, total: rows.length, limit: 100 },
      };
    };
    const worked = dates.map(date => ({
      ...workedFixture.data[0],
      id: `2_${date}`,
      date,
      day_type: dayType(date),
      tracked_minutes: 0,
    }));
    const estimated = dates.map(date => ({
      ...estimatedFixture.data[0],
      id: `2_${date}`,
      date,
      expected_minutes: dayType(date) === 'workday' ? 480 : 0,
    }));
    mockFetch.mockImplementation(async (input: string) => {
      const url = new URL(input);
      const ok = (json: unknown) => ({ ok: true, status: 200, json: async () => json });
      if (url.pathname.endsWith('/employees/employees/2')) return ok(EMPLOYEE);
      if (url.pathname.endsWith('/attendance/worked_times')) return ok(paged(url, worked));
      if (url.pathname.endsWith('/attendance/estimated_times')) return ok(paged(url, estimated));
      if (url.pathname.endsWith('/attendance/shifts'))
        return ok({ data: [], meta: { has_next_page: false, paginateable: false } });
      if (url.pathname.endsWith('/timeoff/leaves'))
        return ok({ data: [], meta: { has_next_page: false, total: 0, limit: 100 } });
      if (url.pathname.endsWith('/attendance/reviews')) return ok({ data: [] });
      throw new Error(`unexpected ${url.pathname}`);
    });
    const text = (
      await call({ action: 'audit', employee_id: 2, start_on: '2026-01-01', end_on: '2026-09-06' })
    ).content[0].text;
    expect(text).toContain('Data read: contract data for 249 of 249 days');
    expect(text).not.toContain('no_contract_data');
    expect(text).not.toContain('unknown');
    const workdays = dates.filter(d => dayType(d) === 'workday').length;
    expect(text).toContain(`${workdays} missing`);
    expect(text).toContain(`Expected ${workdays * 8}h`);
    const perDayCalls = mockFetch.mock.calls.filter(([url]) =>
      /worked_times|estimated_times/.test(url as string)
    );
    // Each list: once without a page number, then its three pages.
    expect(perDayCalls).toHaveLength(8);
  });

  it('audit names the days the API returned nothing for instead of calling them not workable', async () => {
    mockFetch.mockImplementation(async (input: string) => {
      const url = new URL(input);
      const ok = (json: unknown) => ({ ok: true, status: 200, json: async () => json });
      if (url.pathname.endsWith('/employees/employees/2')) return ok(EMPLOYEE);
      // Contract data starts on the 28th, as for someone hired that day
      if (url.pathname.endsWith('/attendance/worked_times'))
        return ok({ data: workedFixture.data.filter(d => d.date >= '2026-12-28') });
      if (url.pathname.endsWith('/attendance/estimated_times'))
        return ok({ data: estimatedFixture.data.filter(d => d.date >= '2026-12-28') });
      if (url.pathname.endsWith('/attendance/shifts')) return ok({ data: [] });
      if (url.pathname.endsWith('/timeoff/leaves')) return ok({ data: [] });
      if (url.pathname.endsWith('/attendance/reviews')) return ok({ data: [] });
      throw new Error(`unexpected ${url.pathname}`);
    });
    const text = (await call(audit)).content[0].text;
    expect(text).toContain('Data read: contract data for 4 of 8 days');
    expect(text).toContain('Days without contract data (2026-12-24 to 2026-12-27)');
    expect(text).toMatch(/2026-12-24\s+-\s+no_contract_data/);
    expect(text).not.toContain('not_workable');

    const preview = (await call(range)).content[0].text;
    expect(preview).toContain('Data read: contract data for 4 of 11 days');
    expect(preview).toMatch(/7 without contract data in Factorial/);
    expect(preview).not.toMatch(/not workable under the contract/);
  });

  describe('what can still change the days', () => {
    const day = { start_on: '2026-12-28', finish_on: '2026-12-28', deleted_at: null };
    const leave = { id: '61', employee_id: '2', leave_type_id: '3', half_day: null, ...day };
    const pending = { ...leave, approved: null, description: null };
    const shift = { ...shiftsFixture.data[0], employee_id: '2', clock_in: '09:00' };
    const window = { employee_id: 2, start_on: '2026-12-28', end_on: '2026-12-28' };
    const ways = [
      { action: 'gaps' },
      { action: 'audit' },
      { action: 'log_range', segments: [{ clock_in: '09:00', clock_out: '13:00' }] },
    ];

    it.each(ways)('$action names leave not decided yet, and an open shift', async way => {
      routeFetch({
        leaves: [pending],
        shifts: [
          { ...shift, id: '71', date: '2026-12-28', clock_out: null },
          { ...shift, id: '72', date: '2026-12-27', clock_out: null },
        ],
      });
      const text = (await call({ ...way, ...window })).content[0].text;
      expect(text).toContain(
        'Leave asked for and not decided yet: 2026-12-28 (leave 61). Here it does not count as leave.'
      );
      expect(text).toContain('Shifts without a clock-out: 2026-12-28 from 09:00. Their hours');
    });

    it.each(ways)('$action says nothing of what is decided, deleted or closed', async way => {
      routeFetch({
        leaves: [
          { ...pending, approved: false },
          { ...pending, id: '62', deleted_at: '2026-12-20T10:00:00Z' },
        ],
        shifts: [{ ...shift, id: '71', date: '2026-12-28', clock_out: '10:00' }],
      });
      const text = (await call({ ...way, ...window })).content[0].text;
      expect(text).toContain('Data read: ');
      expect(text).not.toMatch(/not decided yet|without a clock-out/);
    });
  });

  it('gaps and audit take off only the hours of a leave for some hours', async () => {
    const leave = {
      id: '1',
      employee_id: '2',
      leave_type_id: '3',
      half_day: null,
      approved: true,
      description: null,
    };
    const day = { start_on: '2026-12-28', finish_on: '2026-12-28', deleted_at: null };
    routeFetch({ leaves: [{ ...leave, ...day, start_time: '09:00', hours_amount_in_cents: 100 }] });
    const window = { employee_id: 2, start_on: '2026-12-28', end_on: '2026-12-28' };
    const gaps = (await call({ action: 'gaps', ...window })).content[0].text;
    expect(gaps).toContain('expected 4h  tracked 0h  missing 3h  (1h on leave, so 3h is expected)');
    expect(gaps).toContain('with log_days: log_range leaves it out');
    const audit = (await call({ action: 'audit', ...window })).content[0].text;
    expect(audit).toContain('workday expected 3h');
    expect(audit).toMatch(/missing .*\(-180 min\) {2}leave:60min/);
  });

  it('gaps does not clear somebody for whom Factorial has no expected hours', async () => {
    const asked: string[] = [];
    mockFetch.mockImplementation(async (input: string) => {
      const url = new URL(input);
      const ok = (json: unknown) => ({ ok: true, status: 200, json: async () => json });
      if (url.pathname.endsWith('/employees/employees/2')) return ok(EMPLOYEE);
      if (url.pathname.endsWith('/attendance/worked_times'))
        return ok({ data: workedFixture.data });
      if (url.pathname.endsWith('/attendance/shifts'))
        asked.push(url.searchParams.get('start_on') ?? '');
      return ok({ data: [] });
    });
    const text = (await call({ ...audit, action: 'gaps' })).content[0].text;
    expect(text).toContain('Missing hours cannot be told');
    expect(text).toContain('Data read: contract data for 0 of 8 days (5 without it are days off)');
    expect(text).not.toContain('No gaps');
    // From the day before the window, for a shift that ends on its first day
    expect(asked).toEqual(['2026-12-23']);
    const ledger = (await call(audit)).content[0].text;
    expect(ledger).toContain('no_contract_data');
    expect(ledger).not.toContain('not_workable');
    expect(ledger).toContain('expected ?');
    expect(ledger).toContain('the expected hours leave out');
  });

  it.each([
    ['gaps', 'start_on'],
    ['audit', 'start_on'],
    ['gaps', 'end_on'],
  ])('%s names a date that it cannot read in %s', async (action, field) => {
    mockFetch.mockImplementation(async (input: string) => ({
      ok: true,
      status: 200,
      json: async () => (input.includes('/employees/2') ? EMPLOYEE : { data: [] }),
    }));
    const text = (await call({ ...audit, action, [field]: '01/12/2026' })).content[0].text;
    expect(text).toContain('Date "01/12/2026" must be YYYY-MM-DD');
  });

  it('log_range reads every page of leaves before deciding what is on leave', async () => {
    const filler = Array.from({ length: 100 }, (_, i) => ({
      ...leavesFixture.data[0],
      id: String(1000 + i),
      employee_id: '2',
      start_on: '2026-12-28',
      finish_on: '2026-12-28',
      half_day: null,
      approved: false,
      deleted_at: null,
    }));
    const december = {
      ...leavesFixture.data[0],
      id: '2000',
      employee_id: '2',
      start_on: '2026-12-29',
      finish_on: '2026-12-29',
      half_day: null,
      approved: true,
      deleted_at: null,
    };
    mockFetch.mockImplementation(async (input: string) => {
      const url = new URL(input);
      const ok = (json: unknown) => ({ ok: true, status: 200, json: async () => json });
      if (url.pathname.endsWith('/employees/employees/2')) return ok(EMPLOYEE);
      if (url.pathname.endsWith('/attendance/worked_times'))
        return ok({ data: workedFixture.data });
      if (url.pathname.endsWith('/attendance/estimated_times'))
        return ok({ data: estimatedFixture.data });
      if (url.pathname.endsWith('/attendance/shifts')) return ok({ data: [] });
      if (url.pathname.endsWith('/timeoff/leaves')) {
        const page = Number(url.searchParams.get('page') ?? '1');
        return ok(
          page === 1
            ? { data: filler, meta: { has_next_page: true, total: 101, limit: 100 } }
            : { data: [december], meta: { has_next_page: false, total: 101, limit: 100 } }
        );
      }
      if (url.pathname.endsWith('/attendance/reviews')) return ok({ data: [] });
      throw new Error(`unexpected ${url.pathname}`);
    });
    const text = (await call(range)).content[0].text;
    expect(text).toContain('2 days to write, 2 shift records, 8h');
    expect(text).toMatch(/1 approved leave \(2026-12-29\)/);
    expect(text).toContain('101 leave records');
  });

  it('log_range with jitter previews the exact varied times and writes those same times', async () => {
    routeFetch({});
    const args = { ...range, jitter_minutes: 6 };
    const first = await call(args);
    const text = first.content[0].text;
    expect(text).toContain('varies by up to 6 minutes');
    const listed = [...text.matchAll(/^\s{4}(2026-12-\d{2}) (\d{2}:\d{2})-(\d{2}:\d{2})$/gm)].map(
      m => `${m[1]} ${m[2]}-${m[3]}`
    );
    expect(listed).toHaveLength(3);
    expect(listed.some(l => !l.endsWith('09:00-13:00'))).toBe(true);
    const token = TOKEN.exec(text)?.[1];
    await call({ ...args, confirmation_token: token });
    expect(posts().map(p => `${p.date} ${p.clock_in}-${p.clock_out}`)).toEqual(listed);
  });

  it('log_days writes a bank holiday someone worked but refuses a future date', async () => {
    routeFetch({});
    const args = {
      action: 'log_days',
      employee_id: 2,
      days: [
        { date: '2026-12-25', segments: [{ clock_in: '09:00', clock_out: '13:00' }] },
        { date: '2027-02-01', segments: [{ clock_in: '09:00', clock_out: '13:00' }] },
      ],
    };
    const first = await call(args);
    const text = first.content[0].text;
    expect(text).toContain('1 day to write, 1 shift record, 4h');
    expect(text).toMatch(/1 in the future \(2027-02-01\)/);
    const token = TOKEN.exec(text)?.[1];
    await call({ ...args, confirmation_token: token });
    expect(posts().map(p => p.date)).toEqual(['2026-12-25']);
  });

  it('log_days shows when a leave for some hours starts, and asks again when that moved', async () => {
    const leaveFrom = (start_time: string) => ({
      ...leavesFixture.data[0],
      employee_id: '2',
      start_on: '2026-12-28',
      finish_on: '2026-12-28',
      half_day: null,
      approved: true,
      deleted_at: null,
      start_time,
      hours_amount_in_cents: 100,
    });
    const segments = [{ clock_in: '10:00', clock_out: '17:00' }];
    const args = { action: 'log_days', employee_id: 2, days: [{ date: '2026-12-28', segments }] };
    routeFetch({ shifts: [], leaves: [leaveFrom('09:00')] });
    const preview = (await call(args)).content[0].text;
    expect(preview).toContain('2026-12-28 has 1h of leave (1h from 09:00)');

    clearCache();
    routeFetch({ shifts: [], leaves: [leaveFrom('12:00')] });
    const confirmation_token = TOKEN.exec(preview)?.[1];
    const answer = (await call({ ...args, confirmation_token })).content[0].text;
    expect(answer).toContain('The plan changed');
    expect(answer).toContain('1h from 12:00');
    expect(posts()).toHaveLength(0);
  });

  it('counts a refused record and one without an answer apart, and lists each kind', async () => {
    const days = Array.from({ length: 25 }, (_, i) => ({
      date: `2026-12-${String(i + 1).padStart(2, '0')}`,
      segments: [{ clock_in: '09:00', clock_out: '17:00' }],
    }));
    let count = 0;
    routeFetch({
      shifts: [],
      // Two refused, one saved and one lost in turn, so that ten in a row never fail
      onPost: body => {
        count += 1;
        if (count % 4 === 3) return Response.json({ ...shiftsFixture.data[0], ...body, id: '9' });
        return Response.json({ errors: ['No'] }, { status: count % 4 === 0 ? 502 : 403 });
      },
    });
    const args = { action: 'log_days', employee_id: 2, days };
    const token = TOKEN.exec((await call(args)).content[0].text)?.[1];
    const { text } = (await call({ ...args, confirmation_token: token })).content[0];

    expect(text).toContain('Wrote 6 of 25 shift records');
    expect(text).toContain('13 records failed:\n  2026-12-01 09:00-17:00: ');
    expect(text).toContain(
      '6 records without a usable answer. Factorial may have saved some or all of them, so the count above may be too low:\n  2026-12-04 09:00-17:00: '
    );
    expect(text).toContain('Wait a minute before running this again');
  });

  it('names an unread sign-off as a possible reason only for a refused record', async () => {
    const args = {
      action: 'log_days',
      employee_id: 2,
      days: [{ date: '2026-12-01', segments: [{ clock_in: '09:00', clock_out: '17:00' }] }],
    };
    const reason = 'Which days are signed off could not be read. Factorial refuses a write';
    const written = async (unread: boolean, status: number) => {
      clearCache();
      routeFetch({
        shifts: [],
        ...(status !== 201 && { onPost: () => Response.json({ errors: ['No'] }, { status }) }),
      });
      const stand = mockFetch.getMockImplementation() as typeof fetch;
      mockFetch.mockImplementation(async (input: string, init?: RequestInit) =>
        unread && input.includes('/attendance/reviews')
          ? Response.json({ errors: ['No'] }, { status: 403 })
          : await stand(input, init)
      );
      const token = TOKEN.exec((await call(args)).content[0].text)?.[1];
      return (await call({ ...args, confirmation_token: token })).content[0].text;
    };
    expect(await written(true, 403)).toContain(reason);
    expect(await written(false, 403)).not.toContain(reason);
    // Written, or perhaps written: neither was refused
    expect(await written(true, 201)).toMatch(/^Wrote 1 of 1/);
    expect(await written(true, 201)).not.toContain(reason);
    expect(await written(true, 502)).not.toContain(reason);
    // Refused for a reason that a signed-off day does not have
    expect(await written(true, 422)).toContain('1 record failed');
    expect(await written(true, 422)).not.toContain(reason);
  });

  it('says to wait a minute also when a run without answers stops early', async () => {
    const days = Array.from({ length: 15 }, (_, i) => ({
      date: `2026-12-${String(i + 1).padStart(2, '0')}`,
      segments: [{ clock_in: '09:00', clock_out: '17:00' }],
    }));
    routeFetch({ shifts: [], onPost: () => Response.json({}, { status: 502 }) });
    const args = { action: 'log_days', employee_id: 2, days };
    const token = TOKEN.exec((await call(args)).content[0].text)?.[1];
    const { text } = (await call({ ...args, confirmation_token: token })).content[0];
    expect(text).toContain('Stopped after 10 failures in a row');
    expect(text).toContain('Wait a minute before running this again');
  });

  it.each([1, 2])('says why a run stops when its call ends after %i records', async saved => {
    const days = Array.from({ length: 15 }, (_, i) => ({
      date: `2026-12-${String(i + 1).padStart(2, '0')}`,
      segments: [{ clock_in: '09:00', clock_out: '17:00' }],
    }));
    const stop = new AbortController();
    routeFetch({
      onPost: body => {
        if (posts().length === saved) stop.abort();
        return { ...shiftsFixture.data[0], ...body, id: '999', minutes: 480 };
      },
    });
    let ending: (args: unknown, extra: unknown) => ReturnType<Handler>;
    const server = {
      registerTool: (_name: string, _config: unknown, fn: typeof ending) => {
        ending = fn;
      },
    };
    installAttribution(server);
    registerAttendanceTool(server as unknown as McpServer);
    const args = { action: 'log_days', employee_id: 2, days };
    const token = TOKEN.exec((await call(args)).content[0].text)?.[1];
    const result = await ending!({ ...args, confirmation_token: token }, { signal: stop.signal });
    const { text } = result.content[0];
    expect(posts()).toHaveLength(saved);
    expect(text).toContain(`Wrote ${saved} of 15 shift records`);
    expect(text).toContain(
      'Stopped there, because the client had ended the call or this server was told to stop: ' +
        `${15 - saved} records not attempted.\n\nRe-running the identical call is safe`
    );
    expect(text).not.toMatch(/failed|in a row/);
    expect((result as { isError?: boolean }).isError).toBeUndefined();
  });

  it('surfaces abortedEarly and notAttempted when failures abort the run', async () => {
    // log_days bypasses the weekend/holiday skip rules, so every one of these
    // 15 explicit days is planned; all fail, tripping the consecutive-failure
    // abort at 10 and leaving the last 5 unattempted.
    const days = Array.from({ length: 15 }, (_, i) => ({
      date: `2026-12-${String(i + 1).padStart(2, '0')}`,
      segments: [{ clock_in: '09:00', clock_out: '17:00' }],
    }));
    routeFetch({
      shifts: [],
      onPost: () => Response.json({ errors: ['No permission'] }, { status: 403 }),
    });
    const args = { action: 'log_days', employee_id: 2, days };
    const preview = (await call(args)).content[0].text;
    const token = TOKEN.exec(preview)?.[1];
    expect(token).toBeDefined();

    const result = await call({ ...args, confirmation_token: token });
    const text = result.content[0].text;

    expect(result.isError).toBe(true);
    expect(text).toContain('Wrote 0 of 15 shift records');
    expect(text).toContain('10 records failed:');
    expect(text).not.toContain('may have saved');
    expect(text).toContain(
      'Stopped after 10 failures in a row, which points at the request or the connection rather than the records. ' +
        '5 records not attempted.'
    );
    expect(text).toMatch(/Re-running the identical call is safe/);
  });

  it('summarizes a bulk write by month once it exceeds 62 records, singular nouns for a 1-day month', async () => {
    // 63 records spread across four months, two of which land exactly one
    // day, to exercise both the plural and singular branches of the summary.
    const days = [
      { date: '2026-10-31', segments: [{ clock_in: '09:00', clock_out: '17:00' }] },
      ...Array.from({ length: 30 }, (_, i) => ({
        date: `2026-11-${String(i + 1).padStart(2, '0')}`,
        segments: [{ clock_in: '09:00', clock_out: '17:00' }],
      })),
      ...Array.from({ length: 31 }, (_, i) => ({
        date: `2026-12-${String(i + 1).padStart(2, '0')}`,
        segments: [{ clock_in: '09:00', clock_out: '17:00' }],
      })),
      { date: '2027-01-01', segments: [{ clock_in: '09:00', clock_out: '17:00' }] },
    ];
    expect(days).toHaveLength(63);
    routeFetch({ shifts: [] });
    const args = { action: 'log_days', employee_id: 2, days };
    const preview = (await call(args)).content[0].text;
    const token = TOKEN.exec(preview)?.[1];
    expect(token).toBeDefined();

    const result = await call({ ...args, confirmation_token: token });
    const text = result.content[0].text;

    expect(result.isError).toBeUndefined();
    expect(text).toContain('Wrote 63 of 63 shift records');
    expect(text).toContain('2026-10  1 day, 1 record, 8h');
    expect(text).toContain('2026-11  30 days, 30 records, 240h');
    expect(text).toContain('2026-12  31 days, 31 records, 248h');
    expect(text).toContain('2027-01  1 day, 1 record, 8h');
    // Per-record lines are the other branch of describeWrites; this run must
    // not fall back to them.
    expect(text).not.toContain('2026-11-01 09:00-17:00');
  });
});

describe('create_edit_request and list_edit_requests', () => {
  let call: Handler;

  beforeEach(() => {
    mockFetch.mockReset();
    clearCache();
    clearResolvedNames();
    confirmationManager.clear();
    vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.stubEnv('TZ', 'UTC');
    vi.setSystemTime(new Date('2027-01-15T10:00:00Z'));
    call = captureHandler();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function jsonResponse(json: unknown) {
    return { ok: true, status: 200, json: async () => json, text: async () => '' };
  }

  it('previews an edit request before filing it, and files it on the second call', async () => {
    mockFetch.mockImplementation(async (input: string, init?: { method?: string }) => {
      const path = new URL(input).pathname;
      if (path.endsWith('/employees/employees/2')) return jsonResponse(EMPLOYEE);
      if (init?.method === 'POST' && path.endsWith('/attendance/edit_timesheet_requests')) {
        return jsonResponse({ id: '6', request_type: 'create_shift', employee_id: '2' });
      }
      throw new Error(`unexpected fetch ${path}`);
    });

    const args = {
      action: 'create_edit_request',
      employee_id: 2,
      date: '2025-02-03',
      clock_in: '09:00',
      clock_out: '17:00',
      reason: 'Hours worked but never clocked',
    };

    const first = (await call(args)).content[0].text;
    expect(first).toContain('Nothing has been written');
    expect(first).toContain('2025-02-03');
    expect(first).toContain('Hours worked but never clocked');

    const token = TOKEN.exec(first)?.[1];
    const second = (await call({ ...args, confirmation_token: token })).content[0].text;
    expect(second).toContain('Edit request 6 filed');
  });

  it('refuses to file an edit request with no reason', async () => {
    const text = (await call({ action: 'create_edit_request', employee_id: 2, date: '2025-02-03' }))
      .content[0].text;
    expect(text).toContain('reason is required');
  });

  it('refuses to file a create_shift edit request with no date, before any token is issued', async () => {
    const text = (
      await call({ action: 'create_edit_request', employee_id: 2, reason: 'Forgot to clock in' })
    ).content[0].text;
    expect(text).toContain('date (YYYY-MM-DD) is required');
    expect(text).not.toMatch(TOKEN);
  });

  it.each([
    [{ clock_in: '2025-02-03T09:00:00+01:00' }, 'Error: clock_in: Time must be HH:MM'],
    [{ observations: 'a'.repeat(501) }, 'Error: observations: '],
  ])('refuses an edit request Factorial cannot be sent, before any token', async (part, error) => {
    const result = await call({
      action: 'create_edit_request',
      employee_id: 2,
      date: '2025-02-03',
      reason: 'Forgot to clock in',
      ...part,
    });
    expect(result.content[0].text).toContain(error);
    expect(result.content[0].text).not.toMatch(TOKEN);
  });

  it.each([{ reason: 'Another reason' }, { clock_out: '20:00' }, { observations: 'Other' }])(
    'files nothing with the token of another request: %o',
    async other => {
      routeFetch({});
      const args = {
        action: 'create_edit_request',
        employee_id: 2,
        date: '2027-01-12',
        clock_in: '09:00',
        clock_out: '17:00',
        reason: 'Forgot to clock in',
      };
      const stand = mockFetch.getMockImplementation() as typeof fetch;
      mockFetch.mockImplementation(async (input: string, init?: RequestInit) =>
        input.includes('/attendance/edit_timesheet_requests')
          ? jsonResponse(init?.method === 'POST' ? { id: '7', employee_id: '2' } : { data: [] })
          : await stand(input, init)
      );
      const token = TOKEN.exec((await call(args)).content[0].text)?.[1];
      expect(token).toBeDefined();
      await call({ ...args, ...other, confirmation_token: token });
      expect(posts()).toHaveLength(0);
      await call(args).then(async ({ content }) =>
        call({ ...args, confirmation_token: TOKEN.exec(content[0].text)?.[1] })
      );
      expect(posts()).toHaveLength(1);
    }
  );

  it('refuses to file an update_shift edit request with no attendance_shift_id', async () => {
    const text = (
      await call({
        action: 'create_edit_request',
        employee_id: 2,
        request_type: 'update_shift',
        reason: 'Wrong clock out time',
      })
    ).content[0].text;
    expect(text).toContain('attendance_shift_id is required');
    expect(text).not.toMatch(TOKEN);
  });

  it('refuses to file a delete_shift edit request with no attendance_shift_id', async () => {
    const text = (
      await call({
        action: 'create_edit_request',
        employee_id: 2,
        request_type: 'delete_shift',
        reason: 'Duplicate record',
      })
    ).content[0].text;
    expect(text).toContain('attendance_shift_id is required');
    expect(text).not.toMatch(TOKEN);
  });

  it('passes attendance_shift_id through to the created request for update_shift', async () => {
    let postedBody: Record<string, unknown> | undefined;
    mockFetch.mockImplementation(
      async (input: string, init?: { method?: string; body?: string }) => {
        const path = new URL(input).pathname;
        if (path.endsWith('/employees/employees/2')) return jsonResponse(EMPLOYEE);
        if (init?.method === 'POST' && path.endsWith('/attendance/edit_timesheet_requests')) {
          postedBody = JSON.parse(init.body ?? '{}') as Record<string, unknown>;
          return jsonResponse({ id: '7', request_type: 'update_shift', employee_id: '2' });
        }
        throw new Error(`unexpected fetch ${path}`);
      }
    );

    const args = {
      action: 'create_edit_request',
      employee_id: 2,
      request_type: 'update_shift',
      attendance_shift_id: 42,
      clock_out: '18:00',
      reason: 'Left later than recorded',
    };
    const preview = (await call(args)).content[0].text;
    expect(preview).toContain('for shift 42');
    const token = TOKEN.exec(preview)?.[1];
    await call({ ...args, confirmation_token: token });
    // Identifier-shaped fields are stringified before the request body is
    // serialized (http-client.ts stringifyIdentifiers), matching how Factorial
    // returns ids, so the number the caller passed arrives on the wire as a string.
    expect(postedBody?.attendance_shift_id).toBe('42');
  });

  it('lists edit timesheet requests', async () => {
    mockFetch.mockImplementation(async (input: string) => {
      const path = new URL(input).pathname;
      if (path.endsWith('/attendance/edit_timesheet_requests')) {
        return jsonResponse({
          data: [
            {
              id: '6',
              request_type: 'create_shift',
              employee_id: '2',
              date: '2025-02-03',
              clock_in: '09:00',
              clock_out: '17:00',
              approved: null,
              reason: 'Hours worked but never clocked',
            },
          ],
        });
      }
      throw new Error(`unexpected fetch ${path}`);
    });
    const text = (await call({ action: 'list_edit_requests', employee_id: 2 })).content[0].text;
    expect(text).toContain('1 edit timesheet request for employee 2 (');
    expect(text).not.toContain('1 edit timesheet requests');
    expect(text).toContain('2025-02-03');
    expect(text).toContain('pending');
  });

  it('says which shift each request is about', async () => {
    const request = (id: string, request_type: string, more = {}) => ({
      id,
      request_type,
      employee_id: '2',
      date: null,
      clock_in: null,
      clock_out: null,
      approved: null,
      workable: null,
      reason: 'Wrong',
      ...more,
    });
    mockFetch.mockImplementation(async () =>
      jsonResponse({
        data: [
          request('6', 'delete_shift', { attendance_shift_id: '501' }),
          request('7', 'delete_shift', { attendance_shift_id: '502' }),
          request('8', 'update_shift'),
          request('9', 'create_shift'),
        ],
      })
    );
    const text = (await call({ action: 'list_edit_requests', employee_id: 2 })).content[0].text;
    expect(text).toContain('(request, employee, day, what, shift, state, hours, reason)');
    expect(text).toMatch(/ 6 {2}employee 2 .*delete_shift shift 501 pending/);
    expect(text).toMatch(/ 7 {2}employee 2 .*delete_shift shift 502 pending/);
    expect(text).toMatch(/ 8 {2}employee 2 .*update_shift shift not said pending/);
    expect(text).toMatch(/ 9 {2}employee 2 .*create_shift - pending/);
  });

  it('uses the plural for more than one edit timesheet request', async () => {
    mockFetch.mockImplementation(async (input: string) => {
      const path = new URL(input).pathname;
      if (path.endsWith('/attendance/edit_timesheet_requests')) {
        return jsonResponse({
          data: [
            {
              id: '6',
              request_type: 'create_shift',
              employee_id: '2',
              date: '2025-02-03',
              clock_in: '09:00',
              clock_out: '17:00',
              approved: null,
              reason: 'Hours worked but never clocked',
            },
            {
              id: '7',
              request_type: 'update_shift',
              employee_id: '2',
              date: '2025-02-04',
              clock_in: '2000-01-01T09:00:00Z',
              clock_out: '17:00',
              approved: true,
              reason: 'Wrong clock out',
            },
          ],
        });
      }
      throw new Error(`unexpected fetch ${path}`);
    });
    const text = (await call({ action: 'list_edit_requests', employee_id: 2 })).content[0].text;
    expect(text).toContain('2 edit timesheet requests for employee 2 (');
    expect(text).toContain('  09:00-17:00  Wrong clock out');
  });

  it('says of a requested break that it is not work, and of nothing else', async () => {
    const ask = { employee_id: '2', request_type: 'create_shift', clock_in: '09:00' };
    const asked = [false, true, null, undefined].map((workable, i) => ({
      ...ask,
      ...{ id: `${i + 1}`, clock_out: `09:3${i}`, workable },
    }));
    mockFetch.mockImplementation(async () => jsonResponse({ data: asked }));
    const text = (await call({ action: 'list_edit_requests', employee_id: 2 })).content[0].text;
    expect(text).toContain('09:00-09:30 (not counted as work)');
    expect(text.match(/not counted as work/g)).toHaveLength(1);
  });

  it('reports no edit timesheet requests on record when there are none', async () => {
    mockFetch.mockImplementation(async (input: string) => {
      const path = new URL(input).pathname;
      if (path.endsWith('/attendance/edit_timesheet_requests')) return jsonResponse({ data: [] });
      throw new Error(`unexpected fetch ${path}`);
    });
    const text = (await call({ action: 'list_edit_requests', employee_id: 2 })).content[0].text;
    expect(text).toBe('No edit timesheet requests on record for employee 2.');
  });
});

describe('tool descriptions', () => {
  it('describes the confirmation flow and the time zone contract', () => {
    const { description } = captureConfig();
    expect(description).toContain('confirmation_token');
    expect(description).toContain('15 minutes');
    expect(description).toContain('server never converts');
    expect(description).toContain('no_contract_data');
  });

  // A model has only this text to decide by, so a shorter one has to keep each of these
  it.each([
    'who you are to this server',
    'log_range and log_days enter many days',
    'for days whose timesheet is already signed off',
    'Refused before anything is written: a declared moment in the future',
    'if nothing is open or if it would close a shift before it started or a day or more after',
    'Bulk writes, writes for another employee and edit requests preview first',
    'nothing is written until the identical call is repeated',
    'how much of the window was read',
    'a workday up to today, not on full-day leave, without expected hours in Factorial, and any day up to today that Factorial says nothing of',
    'log_range never writes such a day, log_days (explicit dates) can',
    'A record entered later for a past day correctly shows both dates',
  ])('says "%s"', fact => {
    expect(captureConfig().description).toContain(fact);
  });

  it('names every action that takes a range or a clock time', () => {
    const { description, inputSchema } = captureConfig();
    for (const field of ['start_on', 'end_on'] as const) {
      expect(inputSchema[field].description).toContain(
        '(gaps, audit, log_range; list, unless ids or updated_at is given)'
      );
    }
    for (const field of ['clock_in', 'clock_out'] as const) {
      expect(inputSchema[field].description).toContain('create_edit_request');
      expect(inputSchema[field].description).toContain('create and update also take ISO 8601');
      expect(inputSchema[field].description).toContain('clocking: see time');
    }
    expect(description).toContain("the clock at the person's location");
    expect(description).not.toMatch(/company.local/i);
  });

  it('says jitter preserves each segment length, and points at variation_minutes', () => {
    const { inputSchema } = captureConfig();
    const jitter = inputSchema.jitter_minutes.description ?? '';
    expect(jitter).toContain('keeping its length');
    expect(jitter).toContain('variation_minutes');
  });

  it("warns that beggining_of_day is Factorial's own spelling", () => {
    const { inputSchema } = captureConfig();
    expect(inputSchema.half_day.description ?? '').toContain('do not correct it');
  });

  it('carries the declared time versus entry time passage', () => {
    const { description } = captureConfig();
    expect(description).toContain('Declared time versus entry time');
    expect(description).toContain(
      'created_at, updated_at, in_source and out_source say when and how the record was entered: ' +
        'Factorial sets them, and no action here can set or change them.'
    );
  });

  it('says fields returns eight fixed fields, not every field of the record', () => {
    const { inputSchema } = captureConfig();
    const fields = inputSchema.fields.description ?? '';
    expect(fields).toContain(
      '"full" (default) returns id, employee_id, date, clock_in, clock_out, minutes, ' +
        'in_source and observations'
    );
    expect(fields).toContain('The complete record: action "get"');
    expect(fields).not.toContain('every field of the record');
  });

  it('uses no em-dash in any description', () => {
    const { description, inputSchema } = captureConfig();
    const all = [description, ...Object.values(inputSchema).map(f => f.description ?? '')];
    for (const text of all) expect(text).not.toContain('—');
  });
});
