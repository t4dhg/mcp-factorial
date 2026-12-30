/** The dates of a list of leaves, whether Factorial applies them or not */
import { beforeEach, expect, it, vi } from 'vitest';

import { clearCache, listLeavesInRange } from '../../../api.js';
import { registerTimeOffTool } from '../../../tools/time-off.js';
import {
  callText,
  connect,
  inventEmployees,
  listedIds,
  standInFetch,
  type StandInRequest,
} from '../../helpers/stand-in.js';

const leave = (id: number, start_on: string, finish_on: string, more = {}) => ({
  ...{ id: String(id), employee_id: '2', leave_type_id: '1', start_on, finish_on },
  ...{ half_day: null, approved: null, description: null, deleted_at: null, ...more },
});
const LEAVES = [
  leave(1, '2026-02-01', '2026-02-28'),
  leave(2, '2026-02-27', '2026-03-01'),
  leave(3, '2026-03-10', '2026-03-10'),
  leave(4, '2026-03-31', '2026-04-02'),
  leave(5, '2026-04-01', '2026-04-01'),
  leave(6, '2026-02-01', '2026-04-30'),
];
const MARCH = { start_on: '2026-03-01', finish_on: '2026-03-31' };

let requests: StandInRequest[];
let records: Parameters<typeof standInFetch>[0];
beforeEach(() => {
  clearCache();
  requests = [];
  const employees = inventEmployees(3).map(one => ({ ...one, timeoff_manager_id: '1' }));
  records = { '/employees/employees': employees, '/timeoff/leaves': LEAVES };
  records['/timeoff/leave_types'] = records['/timeoff/leave-types'] = [];
  vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
  vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '1');
  vi.stubGlobal('fetch', standInFetch(records, requests));
});
const list = async (args: Record<string, unknown>) =>
  callText(await connect(registerTimeOffTool), 'factorial_time_off', {
    action: 'list_leaves',
    ...args,
  });
const reads = () => requests.filter(({ path }) => path === '/timeoff/leaves');

it.each([
  {},
  { employee_id: 2 },
  { leave_type_id: 1 },
  { pending: true },
  { pending_for_me: true },
])('holds only leaves with a day in the window, with %j', async args => {
  expect(listedIds(await list({ ...args, ...MARCH }))).toEqual(['2', '3', '4', '6']);
  // And Factorial is asked for them, or it would send every leave there is
  for (const { query } of reads()) {
    expect([query.get('from'), query.get('to')]).toEqual([MARCH.start_on, MARCH.finish_on]);
  }
  expect(reads().length).toBeGreaterThan(0);
});

it('takes a window with one end', async () => {
  expect(listedIds(await list({ start_on: '2026-04-01' }))).toEqual(['4', '5', '6']);
  expect(listedIds(await list({ finish_on: '2026-02-27' }))).toEqual(['1', '2', '6']);
  expect(await listLeavesInRange([2], '2026-04-01')).toHaveLength(3);
});

it('counts and pages what is left', async () => {
  const many = Array.from({ length: 150 }, (_, i) => leave(i + 10, '2026-01-05', '2026-01-05'));
  // The first pages hold nothing that shows whether the window was applied
  records['/timeoff/leaves'] = [...LEAVES, ...many];
  const pages = [];
  for (const page of [1, 2, 3]) pages.push(await list({ ...MARCH, page, limit: 3 }));
  expect(pages.map(listedIds)).toEqual([['2', '3', '4'], ['6'], []]);
  for (const text of pages) expect(text).toMatch(/\(Page \d of 2 \(4 total items\)/);
});

it('reads the day of a date that comes with a time', async () => {
  records['/timeoff/leaves'] = [
    leave(8, '2026-03-31T00:00:00Z', '2026-03-31T00:00:00Z'),
    leave(9, '2026-04-01T00:00:00Z', '2026-04-01T00:00:00Z'),
  ];
  expect(listedIds(await list(MARCH))).toEqual(['8']);
});

it.each([{}, { employee_id: 2 }, { pending: true }, { pending_for_me: true }])(
  'hides nothing for a date that is not one, and says it, with %j',
  async args => {
    for (const start_on of ['2026-3-1', '01/04/2026', ' 2026-04-01', '2026-02-30', '9']) {
      const text = await list({ ...args, start_on });
      expect(listedIds(text)).toHaveLength(6);
      expect(text).toMatch(/^Not a real day in the form YYYY-MM-DD: start_on\. .* was not checked/);
      expect(reads().at(-1)?.query.get('from')).toBe(start_on);
    }
    const last = await list({ ...args, finish_on: '1' });
    expect(listedIds(last)).toHaveLength(6);
    expect(last).toMatch(/^Not a real day in the form YYYY-MM-DD: finish_on\. /);
    // The other end still counts
    const text = await list({ ...args, start_on: '2026-3-1', finish_on: '2026-02-27' });
    expect(listedIds(text)).toEqual(['1', '2', '6']);
    expect(await list({ ...args, ...MARCH })).toMatch(/^Found/);
  }
);

it('says that a range ends before it starts, and not that of one day', async () => {
  const text = await list({ start_on: '2026-04-01', finish_on: '2026-03-01' });
  expect(text).toMatch(/^start_on 2026-04-01 is after finish_on 2026-03-01:/);
  expect(listedIds(text)).toEqual(['6']);
  expect(await list({ start_on: '2026-04-01', finish_on: '2026-04-01' })).toMatch(/^Found 3 /);
});

it('leaves a cancelled request out of what is pending for me', async () => {
  const cancelled = { deleted_at: '2026-03-02T10:00:00Z' };
  records['/timeoff/leaves'] = [LEAVES[2], leave(7, '2026-03-11', '2026-03-11', cancelled)];
  expect(listedIds(await list({ pending_for_me: true }))).toEqual(['3']);
});

describe('what is pending for anybody', () => {
  const day = '2026-03-11';
  beforeEach(() => {
    records['/timeoff/leaves'] = [
      leave(1, day, day),
      leave(2, day, day, { approved: true }),
      leave(3, day, day, { approved: false }),
      leave(4, day, day, { deleted_at: '2026-03-02T10:00:00Z' }),
      leave(5, day, day, { employee_id: '3' }),
    ];
  });

  it('is asked for and checked again, with nobody named and without a login', async () => {
    vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '');
    const text = await list({ pending: true });
    expect(listedIds(text)).toEqual(['1', '5']);
    expect(text).toMatch(/^Found 2 leaves with pending true \(/);
    const asked = reads().map(({ query }) => query.get('include_pending'));
    expect(asked).toEqual(['true']);
  });

  it('is narrowed by the other filters, and paged', async () => {
    expect(listedIds(await list({ pending: true, employee_id: 3 }))).toEqual(['5']);
    const several = await list({ pending: true, employee_ids: [1, 3] });
    expect(several).toContain('No pending leave here of 1.');
    const second = await list({ pending: true, page: 2, limit: 1 });
    expect(listedIds(second)).toEqual(['5']);
    expect(second).toContain('2 total items');
  });

  it('is not asked for otherwise', async () => {
    for (const args of [{}, { pending: false }, { ...MARCH, pending: false }]) {
      const text = await list(args);
      expect(listedIds(text)).toHaveLength(5);
      expect(text).not.toContain('with pending');
    }
    expect(reads().every(({ query }) => !query.has('include_pending'))).toBe(true);
  });
});

it.each([undefined, 'compact'])(
  'says when no leave has its number of days, in the form %s',
  async fields => {
    const NOTE = 'No record of this list has: days_taken.';
    const given = (days: number | null | undefined) => {
      records['/timeoff/leaves'] = LEAVES.map(one => ({ ...one, days_taken: days }));
      clearCache();
      return list({ ...(fields && { fields }) });
    };
    expect(await given(undefined)).toContain(NOTE);
    // Sent without a value, or sent: nothing is missing
    for (const days of [null, 0, 2]) expect(await given(days)).not.toContain('No record of this');
    if (fields === undefined) expect(await given(null)).toContain('"days_taken":null');
    expect(await given(0)).toContain('"days_taken":0');
  }
);
