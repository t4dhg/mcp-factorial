/**
 * What is read for some employees holds nobody else's records
 *
 * The stand-in ignores the filter, as Factorial does with one it does not know.
 * The planner, gaps and audit take these days as those of one person.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { standInFetch, type StandInRequest } from '../helpers/stand-in.js';
import shiftsFixture from '../fixtures/shifts.json' with { type: 'json' };
import {
  listEditTimesheetRequests,
  listEstimatedTimes,
  listReviews,
  listShifts,
  listShiftsInRange,
  listWorkedTimes,
} from '../../api/attendance.js';
import { listLeaves, listLeavesInRange, listPendingLeaves } from '../../api/time-off.js';
import { clearCache } from '../../api.js';

const [from, to] = ['2026-03-01', '2026-03-31'];
const range = (employee_ids: number[]) => ({ employee_ids, start_on: from, end_on: to });
const leave = {
  leave_type_id: '5',
  start_on: from,
  finish_on: from,
  half_day: null,
  approved: null,
  description: null,
  deleted_at: null,
};
const day = {
  date: from,
  expected_minutes: 480,
  minutes: 480,
  tracked_minutes: 480,
  day_type: 'workday',
};

type Read = (ids: number[]) => Promise<Array<{ employee_id: string }>>;
const reads: Array<[string, string, object, Read]> = [
  [
    'listShifts',
    '/attendance/shifts',
    { ...shiftsFixture.data[0], date: from },
    async ids => (await listShifts(range(ids))).data,
  ],
  [
    'listShiftsInRange',
    '/attendance/shifts',
    shiftsFixture.data[0],
    ids => listShiftsInRange(ids, from, to),
  ],
  ['listEstimatedTimes', '/attendance/estimated_times', day, ids => listEstimatedTimes(range(ids))],
  ['listWorkedTimes', '/attendance/worked_times', day, ids => listWorkedTimes(range(ids))],
  ['listReviews', '/attendance/reviews', day, ids => listReviews(range(ids))],
  [
    'listEditTimesheetRequests',
    '/attendance/edit_timesheet_requests',
    { request_type: 'create_shift' },
    ids => listEditTimesheetRequests(ids),
  ],
  [
    'listLeaves',
    '/timeoff/leaves',
    leave,
    async ids => (await listLeaves({ employee_ids: ids })).data,
  ],
  ['listLeavesInRange', '/timeoff/leaves', leave, ids => listLeavesInRange(ids, from, to)],
  ['listPendingLeaves', '/timeoff/leaves', leave, ids => listPendingLeaves(ids.map(String))],
];

beforeEach(() => {
  clearCache();
  vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it.each(reads)('%s', async (_name, path, record, read) => {
  const requests: StandInRequest[] = [];
  const owners = ['3', '22', '2', '32', '3'];
  const records = owners.map((employee_id, i) => ({ ...record, id: String(i + 1), employee_id }));
  vi.stubGlobal('fetch', standInFetch({ [path]: records }, requests));
  const whose = async (ids: number[]) => (await read(ids)).map(r => r.employee_id);

  expect(await whose([2])).toEqual(['2']);
  expect(await whose([2, 3])).toEqual(['3', '2', '3']);
  expect(requests[0].query.getAll('employee_ids[]')).toEqual(['2']);
});

it('counts the pages of a list of leaves after the filter', async () => {
  const records = Array.from({ length: 250 }, (_, i) => ({
    ...leave,
    id: String(i + 1),
    employee_id: i % 2 ? '2' : '3',
  }));
  vi.stubGlobal('fetch', standInFetch({ '/timeoff/leaves': records }));
  const result = await listLeaves({ employee_ids: [2], page: 2, limit: 100 });
  expect(result.data).toHaveLength(25);
  expect(result.meta.total).toBe(125);
});
