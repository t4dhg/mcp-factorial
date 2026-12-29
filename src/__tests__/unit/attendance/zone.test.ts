import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { clockOf } from '../../../attendance/zone.js';
import { clearResolvedNames } from '../../../attendance/identity.js';
import { clearCache, formatLocalIso, updateLocation } from '../../../api.js';
import { registerAttendanceTool } from '../../../tools/attendance.js';
import { callText, connect } from '../../helpers/stand-in.js';
import shiftsFixture from '../../fixtures/shifts.json' with { type: 'json' };

const NOON = new Date('2026-12-28T12:00:00Z');
const MACHINE = `the zone of the machine running the server (UTC${formatLocalIso(NOON).slice(19)})`;

describe('the clock at the location of the employee', () => {
  let timezone: unknown;
  let locationId: string | null;
  let writes: Array<{ path: string; body: unknown }>;
  let locationStatus: number;
  let locationReads: number;

  beforeEach(() => {
    clearCache();
    clearResolvedNames();
    timezone = 'Europe/Madrid';
    locationId = '1';
    locationStatus = 200;
    writes = [];
    locationReads = 0;
    vi.stubEnv('FACTORIAL_API_KEY', 'test-key');
    vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '2');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOON);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        const { pathname } = new URL(input);
        const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
        if (init?.method && init.method !== 'GET') {
          const body = JSON.parse(String(init.body)) as Record<string, unknown>;
          writes.push({ path: pathname, body });
          if (pathname.endsWith('/locations/locations/1')) return ok({ id: '1', ...body });
          return ok({ ...shiftsFixture.data[0], clock_out: null, minutes: null, ...body });
        }
        if (pathname.endsWith('/employees/employees/2')) {
          return ok({ id: '2', full_name: 'Placeholder Person', location_id: locationId });
        }
        if (pathname.endsWith('/employees/employees/3')) {
          return ok({ id: '3', full_name: 'Other Person', location_id: '2' });
        }
        if (pathname.endsWith('/locations/locations/2')) {
          return ok({ id: '2', name: 'Far office', timezone: 'Pacific/Kiritimati' });
        }
        if (pathname.endsWith('/locations/locations/1')) {
          locationReads += 1;
          return new Response(JSON.stringify({ id: '1', name: 'Office', timezone }), {
            status: locationStatus,
          });
        }
        return ok({ data: [] });
      })
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it.each([
    ['Europe/Madrid', '2026-12-28', '13:00'],
    ['Pacific/Kiritimati', '2026-12-29', '02:00'],
    ['Pacific/Pago_Pago', '2026-12-28', '01:00'],
  ])('is read in %s', async (zone, today, time) => {
    timezone = zone;
    expect(await clockOf(2, NOON)).toEqual({
      today,
      time,
      zone: `${zone}, the zone of the person's location`,
      fallback: false,
    });
  });

  it('writes midnight as 00:00 of the new day', async () => {
    expect(await clockOf(2, new Date('2026-12-28T23:00:00Z'))).toMatchObject({
      today: '2026-12-29',
      time: '00:00',
    });
  });

  it.each([
    ['there is no location', () => (locationId = null)],
    ['the location has no zone', () => (timezone = null)],
    ['the zone is not one', () => (timezone = 'Somewhere/Else')],
    ['the location cannot be read', () => (locationStatus = 403)],
  ])('is the clock of this computer, and says so, when %s', async (_, arrange) => {
    arrange();
    const pad = (n: number) => String(n).padStart(2, '0');
    expect(await clockOf(2, NOON)).toEqual({
      today: `${NOON.getFullYear()}-${pad(NOON.getMonth() + 1)}-${pad(NOON.getDate())}`,
      time: `${pad(NOON.getHours())}:${pad(NOON.getMinutes())}`,
      zone: MACHINE,
      fallback: true,
    });
  });

  it.each(['employees/employees/2', 'locations/locations/1'])(
    'is the clock of this computer when %s takes more than five seconds',
    async slow => {
      const answer = fetch;
      vi.stubGlobal('fetch', (input: string, init?: RequestInit) =>
        input.endsWith(slow) ? new Promise(() => {}) : answer(input, init)
      );
      vi.useFakeTimers();
      const clock = clockOf(2, NOON);
      const settled = vi.fn();
      void clock.then(settled);
      await vi.advanceTimersByTimeAsync(4999);
      expect(settled).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(settled).toHaveBeenCalledWith(expect.objectContaining({ fallback: true }));
    }
  );

  // The two zones are 25 hours apart, so no computer is in both
  const clockIn = async (date: string, time: string) => {
    const client = await connect(registerAttendanceTool);
    return callText(client, 'factorial_attendance', { action: 'clock_in', date, time });
  };

  it('shows a live moment on that clock and sends the same instant', async () => {
    timezone = 'Pacific/Pago_Pago';
    const client = await connect(registerAttendanceTool);
    const live = { action: 'clock_in', employee_id: 3 };
    const there = "2026-12-29 02:00 in Pacific/Kiritimati, the zone of the person's location";
    const preview = await callText(client, 'factorial_attendance', live);
    expect(preview).toContain(`Clock in Other Person (3) now (${there})`);
    expect(writes).toEqual([]);
    const confirmation_token = /confirmation_token: ([0-9a-f]{32})/.exec(preview)?.[1];
    // The lookup of the zone takes time, and the moment is the one before it
    clearCache();
    const answer = fetch;
    vi.stubGlobal('fetch', (input: string, init?: RequestInit) => {
      vi.setSystemTime(Date.now() + 60_000);
      return answer(input, init);
    });
    const done = await callText(client, 'factorial_attendance', { ...live, confirmation_token });
    expect(done).toContain(`Clock in recorded for Other Person (3) at ${there}:`);
    expect(writes).toHaveLength(1);
    const { now } = writes[0].body as { now: string };
    expect(new Date(now)).toEqual(NOON);
  });

  it('takes a declared moment that has passed there', async () => {
    timezone = 'Pacific/Kiritimati';
    expect(await clockIn('2026-12-29', '02:00')).not.toMatch(/^Error/);
    expect(writes.map(w => w.body)).toEqual([
      expect.objectContaining({ date: '2026-12-29', clock_in: '02:00' }),
    ]);
  });

  it('refuses a declared moment that has not come there', async () => {
    timezone = 'Pacific/Pago_Pago';
    expect(await clockIn('2026-12-28', '01:01')).toBe(
      "Error: 2026-12-28 01:01 is in the future: it is 2026-12-28 01:00 in Pacific/Pago_Pago, the zone of the person's location. " +
        'A shift records work that has already happened, so the declared moment must not be later than now.'
    );
    expect(writes).toEqual([]);
  });

  it('goes by the location of the person written about, not of the caller', async () => {
    timezone = 'Pacific/Pago_Pago';
    const client = await connect(registerAttendanceTool);
    const declare = { action: 'clock_in', employee_id: 3, date: '2026-12-29' };
    const at = (time: string) => callText(client, 'factorial_attendance', { ...declare, time });
    expect(await at('02:01')).toContain('it is 2026-12-29 02:00 in Pacific/Kiritimati');
    expect(await at('02:00')).toContain('confirmation_token');
    const plan = await callText(client, 'factorial_attendance', {
      action: 'log_days',
      employee_id: 3,
      days: [{ date: '2026-12-30', segments: [{ clock_in: '09:00', clock_out: '10:00' }] }],
    });
    expect(plan).toContain('today is 2026-12-29 in Pacific/Kiritimati');
  });

  // 02:30 on 14 March does not exist in Los Angeles, and does in Madrid
  describe('on a computer whose zone skips the hour', () => {
    const before = process.env.TZ;
    beforeEach(() => {
      process.env.TZ = 'America/Los_Angeles';
    });
    afterEach(() => {
      if (before === undefined) delete process.env.TZ;
      else process.env.TZ = before;
    });

    it('refuses the future and takes the past', async () => {
      expect(new Date(2027, 2, 14, 2, 30).getHours()).toBe(3);
      vi.setSystemTime(new Date('2027-03-14T01:30:00Z'));
      expect(await clockIn('2027-03-14', '03:00')).toContain('is in the future');
      expect(writes).toEqual([]);
      vi.setSystemTime(new Date('2027-03-14T02:00:00Z'));
      expect(await clockIn('2027-03-14', '02:30')).not.toMatch(/^Error/);
      expect(writes).toHaveLength(1);
    });
  });

  it.each([500, 403])('asks once for a location that answers %i, and says so', async status => {
    locationStatus = status;
    const client = await connect(registerAttendanceTool);
    const window = { start_on: '2026-12-01', end_on: '2026-12-28' };
    for (const args of [
      { action: 'audit', format: 'table' },
      { action: 'audit', format: 'json' },
      { action: 'gaps' },
    ]) {
      expect(await callText(client, 'factorial_attendance', { ...args, ...window })).toContain(
        "The time zone of the person's location is not known, so today is taken as"
      );
    }
    expect(locationReads).toBe(1);
  });

  it('reads the zone again after a location is changed', async () => {
    await clockOf(2, NOON);
    timezone = 'Pacific/Kiritimati';
    await updateLocation(1, { name: 'Moved' });
    expect((await clockOf(2, NOON)).today).toBe('2026-12-29');
    expect(locationReads).toBe(2);
  });

  it('does not mention the clock when the zone is known', async () => {
    const client = await connect(registerAttendanceTool);
    const args = { action: 'audit', start_on: '2026-12-01', end_on: '2026-12-28' };
    expect(await callText(client, 'factorial_attendance', args)).not.toContain('time zone');
  });

  it.each([
    ['Pacific/Kiritimati', '2026-12-29', '2026-12-30'],
    ['Pacific/Pago_Pago', '2026-12-28', '2026-12-29'],
  ])('leaves out of a plan the days that are future in %s', async (zone, today, tomorrow) => {
    timezone = zone;
    const client = await connect(registerAttendanceTool);
    const text = await callText(client, 'factorial_attendance', {
      action: 'log_days',
      days: [{ date: tomorrow, segments: [{ clock_in: '09:00', clock_out: '10:00' }] }],
    });
    expect(text).toContain(`today is ${today} in ${zone}, the zone of the person's location`);
    expect(writes).toEqual([]);
  });
});
