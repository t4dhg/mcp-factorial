import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { clearCache } from '../../../api/index.js';
import { inTurn, waitsItsTurn } from '../../../attendance/turns.js';
import { installAttribution } from '../../../auth/attribution.js';
import { registerAttendanceTool } from '../../../tools/attendance.js';
import {
  callText,
  connect,
  inventEmployees,
  standInFetch,
  type StandInRequest,
} from '../../helpers/stand-in.js';

const SHIFTS = '/attendance/shifts';
const REQUESTS = '/attendance/edit_timesheet_requests';
const DAY = '2026-03-02';

let client: Client;
let records: Parameters<typeof standInFetch>[0];
let sent: StandInRequest[];

beforeEach(async () => {
  vi.stubEnv('FACTORIAL_API_KEY', 'test-key');
  vi.stubEnv('FACTORIAL_MAX_RETRIES', '1');
  clearCache();
  sent = [];
  const day = { id: '1', employee_id: '2', date: DAY };
  records = {
    '/employees/employees': inventEmployees(3),
    '/attendance/worked_times': [
      { ...day, day_type: 'workday', tracked_minutes: 0, worked_minutes: 0 },
    ],
    '/attendance/estimated_times': [{ ...day, expected_minutes: 480 }],
    '/attendance/reviews': [],
    '/timeoff/leaves': [],
    [SHIFTS]: [],
    [REQUESTS]: [],
  };
  const read = standInFetch(records);
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    // Every answer takes a moment, so that calls sent together overlap
    await new Promise(resolve => setTimeout(resolve, 2));
    if (init?.method !== 'POST') return read(input, init);
    const { pathname } = new URL(String(input));
    const path = pathname.includes(SHIFTS) ? SHIFTS : REQUESTS;
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    sent.push({ method: 'POST', path, query: new URLSearchParams(), body });
    const empty = { clock_in: null, clock_out: null, minutes: 60, workable: true };
    const more = { ...empty, reference_date: DAY, in_source: 'api', out_source: 'api' };
    const none = { observations: null, location_type: null, half_day: null, workplace_id: null };
    const record = {
      ...more,
      ...none,
      time_settings_break_configuration_id: null,
      ...(path === REQUESTS && { approved: null, attendance_shift_id: null }),
      ...body,
      id: String(90 + records[path].length),
      employee_id: String(body.employee_id),
    };
    records[path].push(record);
    return Response.json(record, { status: 201 });
  });
  client = await connect(registerAttendanceTool);
});

afterEach(async () => {
  await client.close();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const ask = (args: Record<string, unknown>) =>
  callText(client, 'factorial_attendance', { employee_id: 2, ...args });
const request = { action: 'create_edit_request', date: DAY, clock_in: '09:00', reason: 'Late' };
const inventShift = async (employee_id: string) => {
  await fetch('https://example.com/attendance/shifts', {
    method: 'POST',
    body: JSON.stringify({ employee_id, date: DAY, clock_in: '09:00', clock_out: '13:00' }),
  });
  const [{ id }] = records[SHIFTS] as Array<{ id: string }>;
  return { id: Number(id) };
};
const tokenOf = (text: string) => /confirmation_token: (\S+)/.exec(text)?.[1];

describe('calls that write', () => {
  const plan = {
    action: 'log_range',
    start_on: DAY,
    end_on: DAY,
    segments: [{ clock_in: '09:00', clock_out: '17:00' }],
  };

  it('write a plan once when two previews of it are confirmed at the same time', async () => {
    const tokens = [tokenOf(await ask(plan)), tokenOf(await ask(plan))];
    expect(new Set(tokens).size).toBe(2);
    const answers = await Promise.all(
      tokens.map(confirmation_token => ask({ ...plan, confirmation_token }))
    );
    expect(answers[0]).toContain('Wrote 1 of 1 shift record');
    expect(answers[1]).toContain('Nothing to write');
    expect(sent).toHaveLength(1);
  });

  it('see the shift that a call sent at the same time has made', async () => {
    vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '2');
    const create = { action: 'create', date: DAY, clock_in: '09:00', clock_out: '13:00' };
    const [first, second] = await Promise.all([ask(create), ask(create)]);
    expect(first).not.toContain('already');
    expect(second).toContain('There is already a shift at that time: shift 90');
  });

  it('go on after one that failed', async () => {
    const failed = inTurn(2, () => Promise.reject(new Error('no')));
    const next = inTurn(2, () => Promise.resolve('done'));
    await expect(failed).rejects.toThrow('no');
    await expect(next).resolves.toBe('done');
  });

  it('wait for those about the same person, and for those whose person is not known', async () => {
    const done: string[] = [];
    const open: Record<string, () => void> = {};
    const hold = (name: string, person?: number) =>
      inTurn(person, async () => {
        await new Promise<void>(resolve => (open[name] = resolve));
        done.push(name);
      });
    const settled = () => new Promise(resolve => setTimeout(resolve, 5));
    const calls = [hold('a', 2), hold('b', 2), hold('c', 3)];
    await settled();
    expect(Object.keys(open)).toEqual(['a', 'c']);
    calls.push(hold('all'), hold('d', 4));
    open.a();
    await settled();
    expect(Object.keys(open)).toEqual(['a', 'c', 'b']);
    open.b();
    open.c();
    await settled();
    expect(Object.keys(open)).toEqual(['a', 'c', 'b', 'all']);
    open.all();
    await settled();
    open.d();
    await Promise.all(calls);
    expect(done).toEqual(['a', 'b', 'c', 'all', 'd']);
  });

  it('wait for the one just before, also when the one before that has ended', async () => {
    const open: Array<() => void> = [];
    const hold = () => inTurn(2, () => new Promise<void>(resolve => open.push(resolve)));
    const settled = () => new Promise(resolve => setTimeout(resolve, 5));
    const calls = [hold(), hold()];
    await settled();
    open[0]();
    await settled();
    calls.push(hold());
    await settled();
    expect(open).toHaveLength(2);
    open[1]();
    await settled();
    open[2]();
    await Promise.all(calls);
  });

  it.each(['update', 'delete'])('%s of a shift waits only for its person', async action => {
    const { id } = await inventShift('3');
    const change = { action, id, employee_id: 3, clock_out: '14:00', confirm: true };
    const releases: Array<() => void> = [];
    const held = [2, 3].map(person =>
      inTurn(person, () => new Promise<void>(resolve => releases.push(resolve)))
    );
    let answered = false;
    const waiting = ask(change).finally(() => (answered = true));
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(answered).toBe(false);
    if (action === 'delete') {
      expect(await ask({ ...change, confirm: undefined })).toContain('confirm');
    }
    releases[1]();
    await waiting;
    releases[0]();
    await Promise.all(held);
  });

  it('let a read, a preview of a plan and a clock-in of now go first', async () => {
    let release = () => {};
    const held = inTurn(undefined, () => new Promise<void>(resolve => (release = resolve)));
    const window = { start_on: DAY, end_on: DAY };
    expect(await ask({ action: 'list', ...window })).toContain('Found 0 shifts');
    expect(await ask(plan)).toContain('confirmation_token');
    expect(await ask({ action: 'clock_in' })).toContain('confirmation_token');
    expect(await ask(request)).toContain('confirmation_token');
    let answered = false;
    const waiting = ask({ action: 'delete', id: 90, confirm: true }).finally(
      () => (answered = true)
    );
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(answered).toBe(false);
    release();
    await Promise.all([held, waiting]);
  });

  it('read nothing when the client ended the call while it waited', async () => {
    const client = await connect(installAttribution, registerAttendanceTool);
    let release = () => {};
    const held = inTurn(undefined, () => new Promise<void>(resolve => (release = resolve)));
    const reads = vi.spyOn(globalThis, 'fetch');
    const controller = new AbortController();
    const args = { action: 'create', employee_id: 2, date: DAY, clock_in: '09:00' };
    const call = client.callTool({ name: 'factorial_attendance', arguments: args }, undefined, {
      signal: controller.signal,
    });
    await new Promise(resolve => setTimeout(resolve, 5));
    controller.abort();
    await expect(call).rejects.toThrow();
    release();
    await held;
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(reads).not.toHaveBeenCalled();
    await client.close();
  });

  it('are the only ones that wait', () => {
    const waits = (action: string, more = {}) => waitsItsTurn({ action, ...more });
    for (const action of ['create', 'update']) expect(waits(action)).toBe(true);
    expect(waits('delete')).toBe(false);
    expect(waits('delete', { confirm: true })).toBe(true);
    for (const action of ['log_range', 'log_days', 'create_edit_request']) {
      expect(waits(action)).toBe(false);
      expect(waits(action, { confirmation_token: 'x' })).toBe(true);
    }
    for (const action of ['clock_in', 'clock_out']) {
      expect(waits(action)).toBe(false);
      // The moment of the call is what is recorded, so waiting would change it
      expect(waits(action, { confirmation_token: 'x' })).toBe(false);
      expect(waits(action, { date: DAY, time: '09:00' })).toBe(true);
    }
    for (const action of ['list', 'audit', 'gaps', 'status']) expect(waits(action)).toBe(false);
  });
});

describe('a record that is already there', () => {
  const clockIn = { action: 'clock_in', date: DAY, time: '09:00' };

  it('is named by a declared clock_in, before and after it is written', async () => {
    const preview = await ask(clockIn);
    expect(preview).not.toContain('already');
    await ask({ ...clockIn, confirmation_token: tokenOf(preview) });
    expect(sent).toHaveLength(1);

    const said = `There is already a shift at that time: shift 90, ${DAY} 09:00-open.`;
    const again = await ask(clockIn);
    expect(again).toContain(said);
    expect(await ask({ ...clockIn, confirmation_token: tokenOf(again) })).toContain(said);

    vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '2');
    expect(await ask(clockIn)).toContain('There are already 2 shifts at that time');
  });

  it('makes a token for a declared clock_in worth nothing when it came after the preview', async () => {
    const tokens = [tokenOf(await ask(clockIn)), tokenOf(await ask(clockIn))];
    const answers = await Promise.all(
      tokens.map(confirmation_token => ask({ ...clockIn, confirmation_token }))
    );
    expect(answers[1]).toContain('The plan changed between the preview and this call');
    expect(sent).toHaveLength(1);
  });

  it('is named by a second edit request about the same day', async () => {
    const preview = await ask(request);
    expect(preview).not.toContain('already');
    const token = tokenOf(await ask(request));
    const filed = await ask({ ...request, confirmation_token: tokenOf(preview) });
    expect(filed).toContain('Edit request 90 filed');
    expect(filed).not.toContain('already');

    const said =
      `There is already a request about this, not decided yet: request 90, create_shift on ${DAY} 09:00-?. ` +
      'A new one does not replace it.';
    const old = await ask({ ...request, confirmation_token: token });
    expect(old).toContain('The plan changed');
    expect(old).toContain(said);
    expect(old).toContain('could be read only one of the two times');
    expect(sent).toHaveLength(1);
    expect(await ask({ ...request, confirmation_token: tokenOf(old) })).toContain(said);
  });

  it('is not one that was decided, or about another day, person or shift', async () => {
    const there = { id: '1', employee_id: '2', request_type: 'update_shift', approved: null };
    const about = { date: DAY, attendance_shift_id: '7' };
    const said = async (more: object, asked = {}) => {
      records[REQUESTS] = [{ ...there, ...about, ...more }];
      const text = await ask({ ...request, ...asked });
      return text.includes('already a request');
    };
    expect(await said({})).toBe(true);
    expect(await said({ approved: true })).toBe(false);
    expect(await said({ approved: false })).toBe(false);
    expect(await said({ date: '2026-03-03' })).toBe(false);
    expect(await said({ employee_id: '3' })).toBe(false);
    const update = { request_type: 'update_shift', attendance_shift_id: 7 };
    expect(await said({ date: '2026-03-03' }, update)).toBe(true);
    expect(await said({ attendance_shift_id: '8' }, update)).toBe(false);
  });

  it('is each request, with the times of the clock, whatever its type', async () => {
    const there = {
      employee_id: '2',
      approved: null,
      date: DAY,
      attendance_shift_id: null,
    };
    records[REQUESTS] = [
      {
        id: '1',
        ...there,
        request_type: 'new\u202ekind',
        location_type: 'boat',
        clock_in: '2000-01-01T08:00:00Z',
      },
      { id: '2', ...there, request_type: 'create_shift', clock_out: '2000-01-01T18:30:00Z' },
      { id: '3', ...there, date: null, request_type: 'create_shift' },
    ];
    expect(await ask(request)).toContain(
      'There are already 2 requests about this, not decided yet: ' +
        `request 1, new kind on ${DAY} 08:00-?; request 2, create_shift on ${DAY} ?-18:30. ` +
        'A new one does not replace them.'
    );
    expect(await ask({ action: 'list_edit_requests' })).toContain('new kind');
    const update = { request_type: 'update_shift', attendance_shift_id: 7 };
    expect(await ask({ ...request, ...update, date: undefined })).not.toContain('already');
  });

  it('is perhaps a later shift when the new one has no end', async () => {
    const later = { id: '5', employee_id: '2', date: DAY, clock_in: '14:00', clock_out: '18:00' };
    const nulls = ['in_source', 'out_source', 'observations', 'location_type', 'half_day'];
    const more = ['workable', 'workplace_id', 'time_settings_break_configuration_id'];
    const none = Object.fromEntries([...nulls, ...more, 'reference_date'].map(k => [k, null]));
    records[SHIFTS] = [{ ...none, ...later, minutes: 240 }];
    const text = await ask(clockIn);
    expect(text).toContain(
      `There may already be a shift at that time, the times do not tell: shift 5, ${DAY} 14:00-18:00.`
    );
    expect(text).not.toContain('There is already');
    // A clock-out makes no shift, so it says nothing of the others
    records['/attendance/open_shifts'] = [];
    expect(await ask({ ...clockIn, action: 'clock_out' })).not.toContain('at that time');
  });

  it('may be why a clock-in of now was refused, because its preview reads the person', async () => {
    const token = tokenOf(await ask({ action: 'clock_in' }));
    const text = await ask({ action: 'clock_in', observations: 'A', confirmation_token: token });
    expect(text).toContain('The plan changed');
    expect(text).toContain('could be read only one of the two times');
  });

  it('is asked for once, and not for long', async () => {
    const requests = vi.spyOn(globalThis, 'setTimeout');
    vi.stubEnv('FACTORIAL_MAX_RETRIES', '3');
    const read = globalThis.fetch;
    let asked = 0;
    vi.stubGlobal('fetch', (input: string, init?: RequestInit) => {
      if (!String(input).includes(REQUESTS)) return read(input, init);
      asked += 1;
      return Promise.resolve(Response.json({}, { status: 503 }));
    });
    expect(await ask(request)).toContain('could not be read');
    expect(asked).toBe(1);
    expect(requests.mock.calls.some(([, ms]) => ms === 5000)).toBe(true);
    requests.mockRestore();
  });

  it('is said to be unknown when the requests cannot be read', async () => {
    delete records[REQUESTS];
    expect(await ask(request)).toContain(
      'Whether there is already a request about this could not be read: look at list_edit_requests.'
    );
  });
});
