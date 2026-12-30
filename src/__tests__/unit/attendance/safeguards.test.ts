/**
 * Writes of hours that a slip in the call would put on the wrong record, and
 * windows that a mistyped year makes endless.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { clearCache } from '../../../api.js';
import { daysOfWindow } from '../../../attendance/planner.js';
import { clearResolvedNames } from '../../../attendance/identity.js';
import { registerAttendanceTool } from '../../../tools/attendance.js';
import { callText, connect } from '../../helpers/stand-in.js';
import shifts from '../../fixtures/shifts.json' with { type: 'json' };

const DAY = '2026-03-02';
let client: Client;
let there: object[];
let sent: string[];
let read: string[];

const shift = { ...shifts.data[0], id: '9', employee_id: '3', date: DAY, reference_date: DAY };

beforeEach(async () => {
  clearCache();
  clearResolvedNames();
  vi.stubEnv('FACTORIAL_API_KEY', 'test-key');
  vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '3');
  there = [];
  sent = [];
  read = [];
  vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
    const { pathname } = new URL(String(input));
    const method = init?.method ?? 'GET';
    if (method !== 'GET') {
      sent.push(method);
      const body = JSON.parse(String(init?.body ?? '{}')) as object;
      return Response.json({ ...shift, ...body });
    }
    read.push(pathname.replace(/^.*\/resources/, ''));
    const person = /employees\/(\d+)$/.exec(pathname)?.[1];
    if (person) return Response.json({ id: person, full_name: `Person ${person}`, active: true });
    if (/shifts\/\d+$/.test(pathname)) return Response.json(shift);
    const data = pathname.endsWith('/attendance/shifts') ? there : [];
    return Response.json({ data, meta: { has_next_page: false } });
  });
  client = await connect(registerAttendanceTool);
});
afterEach(async () => {
  await client.close();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const ask = (args: Record<string, unknown>) => callText(client, 'factorial_attendance', args);
const tokenOf = (text: string) => /confirmation_token: (\S+)/.exec(text)?.[1];

describe('the owner of a shift', () => {
  const update = { action: 'update', id: 9, observations: 'A note' };

  it.each([update, { action: 'delete', id: 9 }, { action: 'delete', id: 9, confirm: true }])(
    'has to be the person whom the call names: %j',
    async args => {
      expect(await ask({ ...args, employee_id: 4 })).toBe(
        'Error: shift 9 belongs to Person 3 (3), not to employee 4. Nothing was written. ' +
          'Check the shift ID, or leave employee_id out if the shift is the right one.'
      );
      expect(sent).toEqual([]);
    }
  );

  it('may be named', async () => {
    expect(await ask({ ...update, employee_id: 3 })).toMatch(/^Shift updated/);
    const question = await ask({ action: 'delete', id: 9, employee_id: 3 });
    expect(question).toContain('confirm: true');
    expect(sent).toEqual(['PATCH']);
  });
});

describe('a second record of the same hours', () => {
  const calls = [
    { action: 'create', date: DAY, clock_in: '09:00', clock_out: '13:00' },
    { action: 'clock_in', date: DAY, time: '09:00' },
  ];

  it.each(calls)('asks first, also for the caller: %j', async args => {
    there = [{ ...shift, clock_in: '09:00', clock_out: '13:00' }];
    const preview = await ask(args);
    expect(preview).toContain('There is already a shift at that time: shift 9');
    expect(sent).toEqual([]);
    const done = await ask({ ...args, confirmation_token: tokenOf(preview) });
    expect(done).toContain('There is already a shift at that time: shift 9');
    expect(sent).toEqual(['POST']);
  });

  it.each(calls)('is not one beside other hours: %j', async args => {
    there = [{ ...shift, clock_in: '07:00', clock_out: '08:00' }];
    expect(tokenOf(await ask(args))).toBeUndefined();
    expect(sent).toEqual(['POST']);
  });
});

describe('a window', () => {
  const segments = [{ clock_in: '09:00', clock_out: '17:00' }];
  const window = { start_on: '0206-12-01', end_on: '2026-12-01' };

  it.each([
    { action: 'gaps', ...window },
    { action: 'audit', ...window },
    { action: 'audit', employee_ids: [3, 4], ...window },
    { action: 'log_range', segments, ...window },
    {
      action: 'log_days',
      days: ['0206-12-01', '2026-12-01'].map(date => ({ date, segments })),
    },
  ])('of more than five years is refused before its days are read: %j', async args => {
    const text = await ask(args);
    expect(text).toMatch(
      /^Error: .*0206-12-01 to 2026-12-01 is 664743 days, and one call takes at most 1830, which is five years\. Nothing was read or written/
    );
    expect(read.filter(path => path.startsWith('/attendance'))).toEqual([]);
  });

  it('can have five years, whichever these are', () => {
    expect(daysOfWindow('2024-01-01', '2028-12-31')).toHaveLength(1827);
    expect(daysOfWindow('2024-01-01', '2029-01-03')).toHaveLength(1830);
    expect(() => daysOfWindow('2024-01-01', '2029-01-04')).toThrow('is 1831 days');
    expect(() => daysOfWindow('2026-03-02', '2026-03-01')).toThrow('is after end_on');
    expect(() => daysOfWindow('2026-02-30', '2026-03-01')).toThrow();
  });
});
