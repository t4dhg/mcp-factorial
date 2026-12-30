import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearCache } from '../../../api.js';
import { clearResolvedNames } from '../../../attendance/identity.js';
import { registerTimeOffTool } from '../../../tools/time-off.js';
import { callText, connect, inventEmployees, standInFetch } from '../../helpers/stand-in.js';

const LEAVES = '/timeoff/leaves';
const leave = (id: number, employee: number, start: string, finish: string, extra = {}) => ({
  id: String(id),
  employee_id: String(employee),
  employee_full_name: `Person ${employee}`,
  start_on: start,
  finish_on: finish,
  half_day: null,
  description: null,
  leave_type_id: '1',
  leave_type_name: null,
  approved: null as boolean | null,
  deleted_at: null as string | null,
  ...extra,
});

let leaves: Array<ReturnType<typeof leave>>;
let writes: Array<{ method: string; body: Record<string, unknown> }>;
/** What cannot be read */
let broken: RegExp | undefined;

beforeEach(() => {
  clearCache();
  clearResolvedNames();
  writes = [];
  broken = undefined;
  leaves = [leave(1, 1, '2026-03-02', '2026-03-04'), leave(2, 2, '2026-04-06', '2026-04-08')];
  vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
  // The caller is employee 1
  vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '1');
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    if (method === 'GET') {
      if (broken?.test(input)) return Response.json({ errors: ['No'] }, { status: 403 });
      const records = {
        '/employees/employees': inventEmployees(3),
        '/timeoff/leave_types': [{ id: '1', name: 'Holidays' }],
        '/timeoff/leave-types': [{ id: '1', name: 'Holidays' }],
        [LEAVES]: leaves,
      };
      return standInFetch(records, [])(input, init);
    }
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    writes.push({ method, body });
    const id = /leaves\/(\d+)/.exec(input)?.[1];
    const old = leaves.find(one => one.id === id) ?? leave(90, 1, '', '');
    return Response.json({ ...old, ...body });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const TOKEN = /confirmation_token: (\S+)/;
const call = async (args: Record<string, unknown>) =>
  callText(await connect(registerTimeOffTool), 'factorial_time_off', args);
const create = (employee_id: number, more = {}) => ({
  action: 'create',
  employee_id,
  leave_type_id: 1,
  start_on: '2026-06-01',
  finish_on: '2026-06-02',
  ...more,
});
const update = (id: number, more: Record<string, unknown>) => ({ action: 'update', id, ...more });

/** The preview of a call, which has to write nothing, and its token */
async function previewOf(args: Record<string, unknown>) {
  const text = await call(args);
  expect(writes).toEqual([]);
  const [, confirmation_token] = TOKEN.exec(text) ?? [];
  expect(confirmation_token, text).toBeDefined();
  return { text, confirmation_token };
}

describe('a new leave', () => {
  it('of another person is shown first, with who, what and when', async () => {
    const args = create(2, { half_day: 'start', finish_on: '2026-06-01', description: 'A\nnote' });
    const { text, confirmation_token } = await previewOf(args);
    expect(text).toContain('Create a leave for "Person 2" (employee 2): "Holidays", 2026-06-01');
    expect(text).toContain('half a day (start), note "A note".');
    expect(await call({ ...args, confirmation_token })).toMatch(/^Leave created for /);
    expect(writes).toHaveLength(1);
  });

  it('of yours is written at once', async () => {
    expect(await call(create(1))).toMatch(/^Leave created for "Person 1"/);
    expect(writes).toHaveLength(1);
  });

  it('is shown first when nobody knows who you are', async () => {
    vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '');
    await previewOf(create(1));
  });

  it('of yours is shown first on days that have a leave already', async () => {
    const args = create(1, { start_on: '2026-03-04', finish_on: '2026-03-05' });
    const { text, confirmation_token } = await previewOf(args);
    expect(text).toContain('There is already a leave at that time: leave 1,');
    expect(await call({ ...args, confirmation_token })).toMatch(/^Leave created for /);
  });

  it('of yours is shown first when nobody can see whether there is a leave', async () => {
    broken = /leaves\?/;
    expect((await previewOf(create(1))).text).toContain('could not be read');
  });

  it.each([
    ['employee_id', 3],
    ['leave_type_id', 2],
    ['start_on', '2026-05-31'],
    ['finish_on', '2026-06-03'],
    ['half_day', 'start'],
    ['description', 'Other'],
  ])('is not written with another %s than its preview had', async (name, value) => {
    const { confirmation_token } = await previewOf(create(2));
    const text = await call(create(2, { [name]: value, confirmation_token }));
    expect(text).toMatch(TOKEN);
    expect(writes).toEqual([]);
  });

  it('takes no token twice, and no `confirm: true` for one', async () => {
    const { confirmation_token } = await previewOf(create(2));
    expect(await call(create(2, { confirm: true }))).not.toContain('Leave created');
    await call(create(2, { confirmation_token }));
    await call(create(2, { confirmation_token }));
    expect(writes).toHaveLength(1);
  });
});

describe('a changed leave', () => {
  it('of another person is shown first, with what it is and what it becomes', async () => {
    const args = update(2, { finish_on: '2026-04-09', description: 'New' });
    const { text, confirmation_token } = await previewOf(args);
    expect(text).toContain(
      'Change leave 2 of "Person 2" (employee 2), "Holidays", 2026-04-06 to 2026-04-08: '
    );
    expect(text).toContain('finish_on from "2026-04-08" to "2026-04-09"');
    expect(text).toContain('description from null to "New"');
    expect(await call({ ...args, confirmation_token })).toMatch(/^Leave 2 of .* updated/);
    expect(writes).toHaveLength(1);
  });

  it('of yours is changed at once while nobody approved it', async () => {
    expect(await call(update(1, { finish_on: '2026-03-05' }))).toContain('updated');
    expect(writes).toHaveLength(1);
  });

  it.each([{ start_on: '2026-03-01' }, { finish_on: '2026-03-05' }, { half_day: 'start' }])(
    'of yours that is approved is shown first with %j',
    async days => {
      leaves[0].approved = true;
      const { text, confirmation_token } = await previewOf(update(1, days));
      expect(text).toContain('That was for the days it has now');
      expect(await call({ ...update(1, days), confirmation_token })).toContain('updated');
      expect(writes).toHaveLength(1);
    }
  );

  it.each([{ description: 'New' }, { start_on: '2026-03-02', half_day: 'all_day' }])(
    'of yours that is approved is changed at once with %j, which moves no day',
    async change => {
      leaves[0].approved = true;
      await call(update(1, change));
      expect(writes).toHaveLength(1);
    }
  );

  it.each([
    { approved: true },
    { finish_on: '2026-04-10' },
    { description: 'Changed since' },
    { start_time: '14:00' },
    { hours_amount_in_cents: 800 },
    { deleted_at: '2026-03-30T08:00:00Z' },
  ])('is shown again when the leave is another by then: %j', async other => {
    const args = update(2, { start_on: '2026-04-07' });
    const { confirmation_token } = await previewOf(args);
    Object.assign(leaves[1], other);
    expect(await call({ ...args, confirmation_token })).toMatch(TOKEN);
    expect(writes).toEqual([]);
  });

  it('is shown with its hours', async () => {
    Object.assign(leaves[1], { start_time: '09:00', hours_amount_in_cents: 200 });
    const { text } = await previewOf(update(2, { description: 'New' }));
    expect(text).toContain('2026-04-06 to 2026-04-08, 2 hours from 09:00: description');
  });

  it.each([1, 2])('is shown with the leave that its new days have already: %i', async person => {
    leaves.push(leave(3, person, '2026-06-10', '2026-06-10'));
    const args = update(person, { start_on: '2026-06-10', finish_on: '2026-06-10' });
    const { text, confirmation_token } = await previewOf(args);
    expect(text).toContain('There is already a leave at that time: leave 3,');
    expect(await call({ ...args, confirmation_token })).toContain('updated');
    expect(writes).toHaveLength(1);
  });

  it('of yours is shown first when nobody can see what its new days have', async () => {
    broken = /leaves\?/;
    const { text } = await previewOf(update(1, { finish_on: '2026-03-05' }));
    expect(text).toContain('could not be read');
    await call(update(1, { description: 'New' }));
    expect(writes).toHaveLength(1);
  });

  it('is left as it is when it cannot be read in time', async () => {
    vi.useFakeTimers();
    const read = globalThis.fetch;
    let asked = 0;
    vi.stubGlobal('fetch', (input: string, init?: RequestInit) => {
      if (!/leaves\/1$/.test(input)) return read(input, init);
      asked += 1;
      return new Promise((_, reject) =>
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason as Error))
      );
    });
    try {
      const answer = call(update(1, { description: 'New' }));
      await vi.advanceTimersByTimeAsync(10_001);
      expect(await answer).toMatch(/^Error: Leave 1 could not be read, so nothing was changed\. /);
      expect(asked).toBe(1);
      expect(writes).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('is refused when it would end before it starts, by what it has already', async () => {
    const said = 'Nothing was written.';
    for (const days of [{ start_on: '2026-03-05' }, { finish_on: '2026-03-01' }]) {
      expect(await call(update(1, days))).toMatch(/^Error: finish_on .* is before start_on /);
      expect(await call(update(1, days))).toContain(said);
    }
    expect(writes).toEqual([]);
  });

  it('can have a new first day when it has no end', async () => {
    Object.assign(leaves[0], { finish_on: null });
    await call(update(1, { start_on: '2026-03-20' }));
    expect(writes).toHaveLength(1);
  });
});
